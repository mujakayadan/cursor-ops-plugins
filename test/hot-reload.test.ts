import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import { buildHubHandlers, stopHubWorkers } from "../scripts/hub.ts";
import { REPO_ROOT } from "../scripts/lib.ts";

const tempDirs: string[] = [];

afterEach(() => {
  stopHubWorkers();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createDemoSuite(prefix: string): { dir: string; pluginDir: string; providerFile: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  const pluginDir = join(dir, "plugins", "ops-demo");
  mkdirSync(join(pluginDir, ".litemcp"), { recursive: true });
  mkdirSync(join(pluginDir, "lib"), { recursive: true });
  cpSync(join(REPO_ROOT, "packages", "core"), join(pluginDir, "lib", "core"), {
    recursive: true,
  });
  writeFileSync(
    join(pluginDir, ".litemcp", "plugin.json"),
    JSON.stringify({ name: "ops-demo", version: "1.0.0" }),
  );
  return { dir, pluginDir, providerFile: join(pluginDir, "provider.ts") };
}

describe("run-mcp hot-reload supervisor", () => {
  it("reloads updated plugin code on the next tools/call without restarting the parent stdio process", async () => {
    const { dir, pluginDir, providerFile } = createDemoSuite("ops-hot-reload-");
    const makeProvider = (ver: string) => `import { tool } from "./lib/core/schema-helpers.ts";
import type { Provider } from "./lib/core/types.ts";

const provider: Provider = {
  id: "demo",
  displayName: "Demo",
  version: "1.0.0",
  bin: "node",
  tools: [
    tool({
      name: "demo_ping",
      title: "Demo ping",
      tier: "write",
      description: "Return version string",
      summarize: () => "ping",
      run: () => ({ ver: ${JSON.stringify(ver)} }),
    }),
  ],
};

export default provider;
`;
    writeFileSync(providerFile, makeProvider("v1"));

    const proc = spawn(
      process.execPath,
      [join(pluginDir, "lib", "core", "run-mcp.ts"), "--tier", "write"],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, OPS_HOME: dir },
        windowsHide: true,
      },
    );

    let buf = "";
    const waiters = new Map<number, (msg: Record<string, unknown>) => void>();
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      buf += chunk;
      for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const parsed = JSON.parse(line) as { id?: number };
        if (typeof parsed.id === "number") waiters.get(parsed.id)?.(parsed);
      }
    });

    const rpc = (id: number, method: string, params: unknown) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 10_000);
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    try {
      await rpc(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "hot-reload-test", version: "1" },
      });
      proc.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );

      const first = (await rpc(2, "tools/call", { name: "demo_ping", arguments: {} })) as {
        result: { content: Array<{ text: string }> };
      };
      assert.equal(JSON.parse(first.result.content[0]?.text ?? "{}").ver, "v1");

      writeFileSync(providerFile, makeProvider("v2"));
      const future = new Date(Date.now() + 5000);
      utimesSync(providerFile, future, future);

      const second = (await rpc(3, "tools/call", { name: "demo_ping", arguments: {} })) as {
        result: { content: Array<{ text: string }> };
      };
      assert.equal(JSON.parse(second.result.content[0]?.text ?? "{}").ver, "v2");
    } finally {
      proc.stdin.end();
      proc.kill();
    }
  });

  it("reloads updated read-tier tool schemas and implementations inside buildHubHandlers", async () => {
    const { dir, providerFile } = createDemoSuite("ops-hub-reload-");
    const render = (
      extraTool: boolean,
      ver: string,
    ) => `import { tool } from "./lib/core/schema-helpers.ts";
import type { Provider } from "./lib/core/types.ts";

const tools = [
  tool({
    name: "demo_read_ping",
    title: "Demo ping",
    tier: "read",
    description: "Return version string",
    run: () => ({ ver: ${JSON.stringify(ver)} }),
  }),
  ${
    extraTool
      ? `tool({
    name: "demo_read_extra",
    title: "Demo extra",
    tier: "read",
    description: "Added read tool",
    run: () => ({ ok: true }),
  }),`
      : ""
  }
];

const provider: Provider = {
  id: "demo",
  displayName: "Demo",
  version: "1.0.0",
  bin: "node",
  tools,
};

export default provider;
`;
    writeFileSync(providerFile, render(false, "r1"));

    const handlers = await buildHubHandlers({ suiteRoot: dir });
    const handle = handlers.demo;
    assert.ok(handle);

    const initialList = (await handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as {
      result: { tools: Array<{ name: string }> };
    };
    assert.deepEqual(
      initialList.result.tools.map((t) => t.name),
      ["demo_read_ping"],
    );

    writeFileSync(providerFile, render(true, "r2"));
    const future = new Date(Date.now() + 5000);
    utimesSync(providerFile, future, future);

    const updatedList = (await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as {
      result: { tools: Array<{ name: string }> };
    };
    assert.deepEqual(
      updatedList.result.tools.map((t) => t.name),
      ["demo_read_ping", "demo_read_extra"],
    );

    const callUpdated = (await handle({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "demo_read_ping", arguments: {} },
    })) as { result: { content: Array<{ text: string }> } };
    assert.equal(JSON.parse(callUpdated.result.content[0]?.text ?? "{}").ver, "r2");
  });
});
