import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import { loadConfig } from "../packages/core/config.ts";
import { makeContext } from "../packages/core/mcp-server.ts";
import { ALWAYS_ON, suitePlugins } from "../packages/core/suite.ts";
import control from "../plugins/ops-control/provider.ts";
import { compileArgsFor, defaultHarnessOutDir } from "../scripts/install.ts";
import { REPO_ROOT } from "../scripts/lib.ts";

const ENV = [
  "OPS_HOME",
  "OPS_CONFIG",
  "OPS_AUDIT_DIR",
  "OPS_REVIEW_DIR",
  "OPS_PLUGINS_DIR",
  "OPS_MCP_TOKEN",
  "LITEMCP_HARNESS",
] as const;
let dir: string;
let pluginsDir: string;

function writeCanonicalPlugin(name: string, version: string, hasProvider = false): void {
  const root = join(pluginsDir, name);
  mkdirSync(join(root, ".litemcp"), { recursive: true });
  writeFileSync(join(root, ".litemcp", "plugin.json"), JSON.stringify({ name, version }));
  if (hasProvider) {
    writeFileSync(join(root, "provider.ts"), "export default {};\n");
  }
}

function call(name: string, args: Record<string, unknown> = {}): Record<string, unknown> {
  const t = control.tools.find((x) => x.name === name);
  assert.ok(t, name);
  const cfg = loadConfig({ reload: true });
  return t.run(args, makeContext(control, t, cfg)) as Record<string, unknown>;
}

const config = () => JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
const node = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, [join(REPO_ROOT, "scripts", script), ...args], {
    env: { ...process.env },
    encoding: "utf8",
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ops-control-"));
  pluginsDir = join(dir, "plugins");
  mkdirSync(pluginsDir, { recursive: true });
  writeCanonicalPlugin("ops-core", "1.0.0");
  writeCanonicalPlugin("ops-control", "1.0.0", true);
  writeCanonicalPlugin("ops-github", "1.0.0", true);
  writeCanonicalPlugin("ops-latex", "1.0.0", true);

  process.env.OPS_HOME = dir;
  process.env.OPS_CONFIG = join(dir, "config.json");
  process.env.OPS_AUDIT_DIR = join(dir, "audit");
  process.env.OPS_REVIEW_DIR = join(dir, "review");
  process.env.OPS_PLUGINS_DIR = pluginsDir;
  // A token no running server accepts, so uninstall can't stop a real read hub.
  process.env.OPS_MCP_TOKEN = "test-token";
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ providers: { github: { allowPrivileged: false } }, review: { maxRounds: 1 } }),
  );
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const key of ENV) delete process.env[key];
  loadConfig({ reload: true });
});

describe("config errors", () => {
  it("don't quote the config source, which can hold credentials", () => {
    writeFileSync(join(dir, "config.json"), '{ "env": { "GH_TOKEN": ghp_secret } }');
    assert.throws(
      () => loadConfig({ reload: true }),
      (err: Error) => err.message.endsWith(": not valid JSON") && !err.message.includes("ghp_"),
    );
  });
});

describe("suite install and canonical discovery", () => {
  it("ops install sets up ~/.ops/ bin and token without Cursor hooks and uninstall removes them", () => {
    node("install.ts", "--no-user-env");
    node("install.ts", "--no-user-env");
    assert.ok(existsSync(join(dir, "serve.token")));
    assert.ok(existsSync(join(dir, "bin", "ops.cmd")));
    assert.ok(existsSync(join(dir, "bin", "ops")));
    assert.ok(!existsSync(join(dir, "cursor", "hooks.json")));

    node("install.ts", "--uninstall", "--no-user-env");
    assert.ok(!existsSync(join(dir, "bin", "ops.cmd")));
    assert.ok(!existsSync(join(dir, "bin", "ops")));
    assert.ok(!existsSync(join(dir, "serve.token")));
  });

  it("builds litemcp compile flags per harness target", () => {
    const tokenFile = join(dir, "serve.token");
    assert.deepEqual(compileArgsFor("antigravity", "/suite", "/out/ag", tokenFile), [
      "compile",
      "/suite",
      "--to",
      "antigravity",
      "--out",
      "/out/ag",
      "--bridge-self",
      "--multiplex",
      "--stdio-env-proxy",
      "--token-file",
      tokenFile,
      "--autostart-hub",
    ]);
    assert.deepEqual(compileArgsFor("cursor", "/suite", "/out/cur", tokenFile), [
      "compile",
      "/suite",
      "--to",
      "cursor",
      "--out",
      "/out/cur",
      "--bridge-self",
      "--multiplex",
    ]);
    assert.deepEqual(compileArgsFor("claude-code", "/suite", "/out/cc", tokenFile), [
      "compile",
      "/suite",
      "--to",
      "claude-code",
      "--out",
      "/out/cc",
      "--multiplex",
    ]);
    assert.ok(defaultHarnessOutDir("codex", "/home/u").endsWith(join(".codex", "tickit")));
  });

  it("suitePlugins reads .litemcp/plugin.json and keeps always-on plugins enabled", () => {
    mkdirSync(join(pluginsDir, "not-a-plugin"), { recursive: true });
    const plugins = suitePlugins(pluginsDir, ["ops-latex", ...ALWAYS_ON]);
    assert.deepEqual(
      plugins.map((p) => ({ name: p.name, enabled: p.enabled, provider: p.provider })),
      [
        { name: "ops-control", enabled: true, provider: true },
        { name: "ops-core", enabled: true, provider: false },
        { name: "ops-github", enabled: true, provider: true },
        { name: "ops-latex", enabled: false, provider: true },
      ],
    );
  });
});

describe("ops-control tools", () => {
  it("status lists every plugin, host harness awareness, and read hub state", async () => {
    process.env.LITEMCP_HARNESS = "antigravity";
    const status = (await call("control_status")) as {
      harness: { active: string | null; compiled: { target: string; dir: string }[] };
      loader?: unknown;
      readServer: { url: string; running: boolean };
      plugins: { name: string; enabled: boolean; privileged?: boolean }[];
    };
    assert.equal(status.loader, undefined);
    assert.equal(status.harness.active, "antigravity");
    assert.ok(Array.isArray(status.harness.compiled));
    assert.equal(typeof status.readServer.running, "boolean");

    const github = status.plugins.find((p) => p.name === "ops-github");
    assert.deepEqual(github && { enabled: github.enabled, privileged: github.privileged }, {
      enabled: true,
      privileged: false,
    });
    assert.ok(status.plugins.some((p) => p.name === "ops-control"));
  });

  it("plugin_set edits only suite.disabledPlugins and refuses the always-on plugins", () => {
    const res = call("control_plugin_set", { plugin: "ops-latex", enabled: false }) as {
      disabledPlugins: string[];
      next: string;
    };
    assert.deepEqual(res.disabledPlugins, ["ops-latex"]);
    assert.match(res.next, /litemcp compile/);
    assert.deepEqual(config().suite.disabledPlugins, ["ops-latex"]);
    assert.equal(config().providers.github.allowPrivileged, false);
    call("control_plugin_set", { plugin: "ops-latex", enabled: true });
    assert.deepEqual(config().suite.disabledPlugins, []);
    assert.throws(() => call("control_plugin_set", { plugin: "ops-core", enabled: false }));
    assert.throws(() => call("control_plugin_set", { plugin: "ops-nope", enabled: false }));
  });

  it("review_set changes only the review keys passed", () => {
    call("control_review_set", { lens: "docs", lensEnabled: false, minChangedLines: 5 });
    assert.deepEqual(config().review, {
      maxRounds: 1,
      lenses: { docs: false },
      minChangedLines: 5,
    });
    assert.throws(() => call("control_review_set", { lens: "docs" }));
  });

  it("audit returns newest-first records matching the filters", () => {
    mkdirSync(join(dir, "audit"));
    const today = new Date().toISOString().slice(0, 10);
    writeFileSync(
      join(dir, "audit", `${today}.jsonl`),
      [
        { source: "hook", decision: "deny", command: "git push --force" },
        { source: "hook", decision: "allow", command: "git status" },
        { source: "mcp", tool: "github_whoami" },
        { source: "hook", decision: "deny", command: "rm -rf /" },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    const { records } = call("control_audit", { days: 1, decision: "deny", limit: 10 }) as {
      records: { command: string }[];
    };
    assert.deepEqual(
      records.map((r) => r.command),
      ["rm -rf /", "git push --force"],
    );
  });

  it("reviews summarizes each conversation's lenses and requests", () => {
    mkdirSync(join(dir, "review"));
    writeFileSync(
      join(dir, "review", "c1.jsonl"),
      [
        { t: "edit", lens: "docs", file: "README.md", hints: [{}, {}] },
        { t: "edit", lens: "docs", file: "README.md", hints: [] },
        { t: "edit", lens: "security", file: "src/a.ts", hints: [] },
        { t: "request", message: "[ops-review] check this" },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    const { conversations } = call("control_reviews", { limit: 5 }) as {
      conversations: Record<string, unknown>[];
    };
    assert.deepEqual(conversations[0]?.lenses, {
      docs: { files: 1, hints: 2 },
      security: { files: 1, hints: 0 },
    });
    assert.equal(conversations[0]?.requests, 1);
  });
});
