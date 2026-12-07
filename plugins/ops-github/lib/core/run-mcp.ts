// GENERATED from packages/core/run-mcp.ts by scripts/sync-core.ts. Edit the source, then run `pnpm run sync`.
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { type Dirent, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

type WorkerProcess = ChildProcessByStdio<Writable, Readable, null>;

const flag = process.argv.indexOf("--tier");
const tier = flag >= 0 ? process.argv[flag + 1] : undefined;
if (tier !== "read" && tier !== "write") {
  process.stderr.write("Usage: run-mcp.ts --tier <read|write>\n");
  process.exit(64);
}

if (process.argv.includes("--worker")) {
  const [{ default: provider }, { startServer }] = await Promise.all([
    import("../../provider.ts"),
    import("./mcp-server.ts"),
  ]);
  startServer(provider, tier);
} else {
  const selfPath = fileURLToPath(import.meta.url);
  const pluginRoot = resolve(dirname(selfPath), "..", "..");
  runSupervisor(selfPath, pluginRoot, tier);
}

/** Return the newest `.ts` / `.json` mtime inside a plugin directory so edits trigger a clean worker reload. */
function latestPluginMtimeMs(pluginRoot: string): number {
  let newest = 0;
  const visit = (dir: string, depth: number): void => {
    if (depth > 3) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === "evals" || entry.name === ".git") {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full, depth + 1);
      } else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".json"))) {
        try {
          const mtime = statSync(full).mtimeMs;
          if (mtime > newest) newest = mtime;
        } catch {
          // Ignore transient unlink during pull/save.
        }
      }
    }
  };
  visit(pluginRoot, 0);
  return newest;
}

function runSupervisor(selfPath: string, pluginRoot: string, tierName: "read" | "write"): void {
  let worker: WorkerProcess | undefined;
  let hadWorker = false;
  let workerBootMtime = 0;
  let closingWorker = false;
  let stdinClosed = false;
  let suppressHandshakeId: string | number | null | undefined;
  let handshakeResolve: (() => void) | undefined;
  let initializeLine: string | undefined;
  let initializedLine: string | undefined;
  let queue: Promise<void> = Promise.resolve();

  const stopWorker = (proc: WorkerProcess | undefined): void => {
    if (!proc) return;
    try {
      proc.stdin.end();
      proc.kill();
    } catch {
      // Worker already exited.
    }
  };

  const spawnWorker = (): WorkerProcess => {
    hadWorker = true;
    workerBootMtime = latestPluginMtimeMs(pluginRoot);
    closingWorker = false;
    const child = spawn(process.execPath, [selfPath, "--tier", tierName, "--worker"], {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    });
    const rl = createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      if (suppressHandshakeId !== undefined && handshakeResolve) {
        try {
          const parsed = JSON.parse(line) as { id?: string | number | null };
          if (parsed.id === suppressHandshakeId) {
            suppressHandshakeId = undefined;
            const resolveNow = handshakeResolve;
            handshakeResolve = undefined;
            resolveNow();
            return;
          }
        } catch {
          // Forward unparseable output verbatim.
        }
      }
      process.stdout.write(`${line}\n`);
    });
    child.on("exit", (code) => {
      if (worker === child) worker = undefined;
      if (handshakeResolve) {
        suppressHandshakeId = undefined;
        const resolveNow = handshakeResolve;
        handshakeResolve = undefined;
        resolveNow();
      }
      if (!closingWorker && stdinClosed) {
        process.exit(code ?? 0);
      }
    });
    worker = child;
    return child;
  };

  const replayHandshake = async (child: WorkerProcess): Promise<void> => {
    if (!initializeLine) return;
    try {
      const initMsg = JSON.parse(initializeLine) as { id?: string | number | null };
      if (initMsg.id !== undefined) {
        suppressHandshakeId = initMsg.id;
        await new Promise<void>((resolveInit) => {
          const timer = setTimeout(() => {
            if (handshakeResolve === resolveInit) {
              suppressHandshakeId = undefined;
              handshakeResolve = undefined;
              resolveInit();
            }
          }, 5000);
          handshakeResolve = () => {
            clearTimeout(timer);
            resolveInit();
          };
          child.stdin.write(`${initializeLine}\n`);
        });
      } else {
        child.stdin.write(`${initializeLine}\n`);
      }
    } catch {
      child.stdin.write(`${initializeLine}\n`);
    }
    if (initializedLine) {
      child.stdin.write(`${initializedLine}\n`);
    }
  };

  const ensureCurrentWorker = async (checkReload: boolean): Promise<WorkerProcess> => {
    if (!worker || worker.killed || worker.exitCode !== null) {
      const wasPreviouslyBooted = hadWorker;
      const fresh = spawnWorker();
      if (wasPreviouslyBooted && initializeLine) await replayHandshake(fresh);
      return fresh;
    }
    if (checkReload && latestPluginMtimeMs(pluginRoot) > workerBootMtime) {
      closingWorker = true;
      stopWorker(worker);
      worker = undefined;
      const fresh = spawnWorker();
      await replayHandshake(fresh);
      return fresh;
    }
    return worker;
  };

  const inputRl = createInterface({ input: process.stdin });
  inputRl.on("line", (line) => {
    if (!line.trim()) return;
    let method: string | undefined;
    try {
      const msg = JSON.parse(line) as { method?: unknown };
      if (typeof msg.method === "string") method = msg.method;
    } catch {
      // Forward raw line to let worker emit standard -32700 JSON-RPC Parse error.
    }

    if (method === "initialize") initializeLine = line;
    else if (method === "notifications/initialized") initializedLine = line;

    const shouldCheckReload = method === "tools/call";
    queue = queue.then(async () => {
      const active = await ensureCurrentWorker(shouldCheckReload);
      active.stdin.write(`${line}\n`);
    });
  });

  inputRl.on("close", () => {
    stdinClosed = true;
    queue = queue.then(() => {
      if (!worker) process.exit(0);
      worker.stdin.end();
    });
  });
}
