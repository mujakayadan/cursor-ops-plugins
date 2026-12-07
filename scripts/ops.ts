#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveBinary } from "../packages/core/cli.ts";
import { loadConfig } from "../packages/core/config.ts";
import { makeContext } from "../packages/core/mcp-server.ts";
import control from "../plugins/ops-control/provider.ts";
import { inhouseStatus, resolveInhouseToken } from "../plugins/ops-inhouse/client.ts";
import { formatDuration } from "../plugins/ops-inhouse/login.ts";
import { fsCmd } from "./fs.ts";
import { REPO_ROOT } from "./lib.ts";
import {
  ensureServer,
  hubListenerPid,
  serveCommandArgs,
  serveLogPath,
  stopServer,
} from "./serve-client.ts";
import { worktree } from "./worktree.ts";

const USAGE = `ops — manage the tickit plugin suite from the terminal

  ops status              suite checkout, host harness, shared read hub, plugins, review settings
  ops setup [options]     install the CLIs the enabled plugins need (ops setup --help)
  ops doctor [--dir <d>] [--json]
                          check runtime, litemcp, read hub, config, and sign-in per tier
  ops serve [--background|--stop|--restart]
                          the shared read-tier MCP hub via litemcp serve (foreground by default)
  ops worktree add|list|remove …
                          linked checkouts for concurrent agents (ops worktree --help)
  ops fs status|refresh [options]
                          maintain the local SQLite + FTS5 filesystem index (ops fs --help)
  ops inhouse login [options]
                          sign in to Inhouse and store token in ~/.ops/inhouse.token (ops inhouse login --help)
  ops inhouse status [--json]
                          check Inhouse token readiness, source, host, and expiration metadata
  ops install [--to <harness>] [--out <dir>] [--no-user-env]
                          set up ~/.ops/, the ops command, read hub token, and compile harness bundles
  ops uninstall           remove the ops command and read hub token`;

const INHOUSE_USAGE = `ops inhouse — manage ops-inhouse authentication

  ops inhouse login [options]   capture accessToken2 into ~/.ops/inhouse.token (ops inhouse login --help)
  ops inhouse status [--json]   show live Inhouse token readiness, source, host, and expiration metadata`;

const SCRIPTS = {
  setup: "setup.ts",
  doctor: "doctor.ts",
  install: "install.ts",
  uninstall: "install.ts",
} as const;

type Command = keyof typeof SCRIPTS | "status" | "serve" | "worktree" | "inhouse" | "fs";
const COMMANDS: readonly string[] = [
  ...Object.keys(SCRIPTS),
  "status",
  "serve",
  "worktree",
  "inhouse",
  "fs",
];

function script(file: string, args: string[]): number {
  const result = spawnSync(process.execPath, [join(REPO_ROOT, "scripts", file), ...args], {
    stdio: "inherit",
  });
  return result.status ?? 1;
}

interface Status {
  suite: { root: string; branch: string | null; head: string | null };
  harness: { active: string | null; compiled: { target: string; dir: string }[] };
  readServer: {
    url: string;
    running: boolean;
    pid?: number;
    servers?: string[];
    fix?: string;
  };
  plugins: { name: string; version: string; enabled: boolean; privileged?: boolean }[];
  review: { enabled: boolean; lenses: Record<string, boolean> };
}

async function status(): Promise<number> {
  await ensureServer();
  const tool = control.tools.find((t) => t.name === "control_status");
  if (!tool) return 1;
  const s = (await tool.run({}, makeContext(control, tool, loadConfig()))) as Status;
  const server = s.readServer;
  console.log(`suite   ${s.suite.root} (${s.suite.branch ?? "detached"} @ ${s.suite.head ?? "?"})`);
  const compiled = s.harness.compiled.map((c) => `${c.target} (${c.dir})`).join(", ");
  console.log(
    `harness ${s.harness.active ?? "terminal"}${compiled ? `; compiled: ${compiled}` : ""}`,
  );
  const listener = server.running ? { listening: true } : await hubListenerPid(300);
  const serverDetail = server.running
    ? `${server.url} pid ${server.pid} (${server.servers?.length ?? 0} servers)`
    : listener.listening
      ? `occupied on ${server.url}${listener.pid ? ` (pid ${listener.pid})` : ""}; run \`ops serve --restart\``
      : `down. ${server.fix}`;
  console.log(`server  ${serverDetail}`);
  const lenses = Object.entries(s.review.lenses)
    .map(([id, on]) => `${id}${on ? "" : " (off)"}`)
    .join(", ");
  console.log(`review  ${s.review.enabled ? lenses : "off"}\n`);
  for (const p of s.plugins) {
    const flags = [p.enabled ? "" : "disabled", p.privileged ? "PRIVILEGED" : ""].filter(Boolean);
    console.log(`  ${p.name.padEnd(18)} ${p.version.padEnd(8)} ${flags.join(", ")}`);
  }
  return 0;
}

export function formatInhouseStatusReport(
  env: NodeJS.ProcessEnv = process.env,
  nowMs = Date.now(),
): {
  json: Record<string, unknown>;
  lines: string[];
} {
  const st = inhouseStatus(env, nowMs);
  const res = resolveInhouseToken(env, nowMs);
  const json = {
    ...st,
    tokenPath: res.tokenPath,
    malformed: res.malformed,
    reason: res.reason,
  };

  const state = st.ready
    ? "ready"
    : res.malformed
      ? `malformed${res.reason ? ` (${res.reason})` : ""}`
      : st.expired
        ? "expired"
        : "not signed in";
  const sourceDesc =
    st.source === "file"
      ? `file (${res.tokenPath})`
      : st.source === "env"
        ? "env (INHOUSE_ACCESS_TOKEN)"
        : `none (checked INHOUSE_ACCESS_TOKEN and ${res.tokenPath})`;

  const lines = [`status  ${state}`, `source  ${sourceDesc}`];
  if (st.host) lines.push(`host    ${st.host}`);
  if (st.expiresAt) {
    const ttl =
      st.expiresInSeconds === null
        ? ""
        : st.expired
          ? ` (${formatDuration(st.expiresInSeconds)} ago)`
          : ` (in ${formatDuration(st.expiresInSeconds)})`;
    lines.push(`expires ${st.expiresAt}${ttl}`);
  }
  if (st.staleEnvIgnored) {
    lines.push(`env     ignored stale INHOUSE_ACCESS_TOKEN in favor of ${res.tokenPath}`);
  }
  if (!st.ready) {
    lines.push("fix     run `ops inhouse login`");
  }
  return { json, lines };
}

function inhouseCmd(args: string[]): number {
  const [sub, ...rest] = args;
  switch (sub) {
    case "login": {
      const result = spawnSync(
        process.execPath,
        [join(REPO_ROOT, "plugins", "ops-inhouse", "login.ts"), ...rest],
        { stdio: "inherit" },
      );
      return result.status ?? 1;
    }
    case "status": {
      let jsonFlag = false;
      for (const arg of rest) {
        if (arg === "--json") {
          jsonFlag = true;
        } else if (arg === "--help" || arg === "-h") {
          console.log(INHOUSE_USAGE);
          return 0;
        } else {
          console.error(`Unknown option "${arg}"\n\n${INHOUSE_USAGE}`);
          return 64;
        }
      }
      const report = formatInhouseStatusReport();
      if (jsonFlag) {
        console.log(JSON.stringify(report.json, null, 2));
      } else {
        console.log(report.lines.join("\n"));
      }
      return 0;
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(INHOUSE_USAGE);
      return 0;
    default:
      console.error(`Unknown inhouse subcommand "${sub}"\n\n${INHOUSE_USAGE}`);
      return 64;
  }
}

async function stopOrReport(): Promise<boolean> {
  const stopped = await stopServer();
  if (!stopped) console.error(`the read server did not stop; see ${serveLogPath()}`);
  return stopped;
}

async function serve(args: string[]): Promise<number> {
  const [mode] = args;
  switch (mode) {
    case undefined: {
      let bin: ReturnType<typeof resolveBinary>;
      try {
        bin = resolveBinary("litemcp");
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        return 1;
      }
      const result = spawnSync(bin.command, [...bin.prefixArgs, ...serveCommandArgs()], {
        cwd: REPO_ROOT,
        stdio: "inherit",
      });
      return result.status ?? 1;
    }
    case "--stop":
      return (await stopOrReport()) ? 0 : 1;
    case "--restart":
    case "--background": {
      if (mode === "--restart" && !(await stopOrReport())) return 1;
      const health = await ensureServer();
      console.log(
        health
          ? `read hub pid ${health.pid} (${health.servers.length} servers)`
          : `did not start; see ${serveLogPath()}`,
      );
      return health ? 0 : 1;
    }
    default:
      console.error(USAGE);
      return 64;
  }
}

async function main(command: Command, args: string[]): Promise<number> {
  switch (command) {
    case "status":
      return status();
    case "serve":
      return serve(args);
    case "worktree":
      return worktree(args);
    case "inhouse":
      return inhouseCmd(args);
    case "fs":
      return fsCmd(args);
    case "uninstall":
      return script(SCRIPTS.uninstall, ["--uninstall", ...args]);
    case "setup":
    case "doctor":
    case "install":
      return script(SCRIPTS[command], args);
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== undefined && COMMANDS.includes(command)) {
    process.exitCode = await main(command as Command, rest);
  } else {
    console.log(USAGE);
    process.exitCode = command === undefined || command === "help" || command === "--help" ? 0 : 64;
  }
}
