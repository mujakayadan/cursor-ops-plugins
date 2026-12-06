import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import {
  resolveLitemcpCommand,
  scanCompiledOutput,
  splitCommandLine,
  validateDoctorReport,
} from "../scripts/smoke-compile.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("smoke-compile helpers", () => {
  it("parses LITEMCP_BIN with script paths or quoted arguments", () => {
    assert.deepEqual(splitCommandLine('node "C:/My Tools/cli.js" --flag'), [
      "node",
      "C:/My Tools/cli.js",
      "--flag",
    ]);
    const fromScript = resolveLitemcpCommand({ LITEMCP_BIN: "d:/Codes/litemcp/dist/cli.js" });
    assert.equal(fromScript.command, process.execPath);
    assert.deepEqual(fromScript.baseArgs, ["d:/Codes/litemcp/dist/cli.js"]);

    const fromNodeCmd = resolveLitemcpCommand({ LITEMCP_BIN: "node d:/Codes/litemcp/dist/cli.js" });
    assert.equal(fromNodeCmd.command, process.execPath);
    assert.deepEqual(fromNodeCmd.baseArgs, ["d:/Codes/litemcp/dist/cli.js"]);
  });

  it("detects leaked CURSOR_PLUGIN_ROOT, .cursor-plugin, unresolved tokens, and secrets", () => {
    const out = makeTempDir("smoke-scan-");
    mkdirSync(join(out, "ops-demo", ".cursor-plugin"), { recursive: true });
    writeFileSync(join(out, "ops-demo", ".cursor-plugin", "plugin.json"), '{"name":"ops-demo"}');
    writeFileSync(join(out, "ops-demo", "mcp.json"), "{}");

    assert.deepEqual(scanCompiledOutput("cursor", out, []).errors, []);
    assert.ok(
      scanCompiledOutput("antigravity", out, []).errors.some((e) => e.includes(".cursor-plugin")),
    );

    writeFileSync(join(out, "ops-demo", "mcp.json"), '{"root":"${PLUGIN_ROOT}"}');
    assert.ok(scanCompiledOutput("cursor", out, []).errors.some((e) => e.includes("PLUGIN_ROOT")));

    writeFileSync(join(out, "ops-demo", "mcp.json"), '{"root":"${CURSOR_PLUGIN_ROOT}"}');
    assert.ok(
      scanCompiledOutput("cursor", out, []).errors.some((e) => e.includes("CURSOR_PLUGIN_ROOT")),
    );

    writeFileSync(join(out, "ops-demo", "mcp.json"), '{"token":"my-super-secret-serve-token"}');
    assert.ok(
      scanCompiledOutput("cursor", out, ["my-super-secret-serve-token"]).errors.some((e) =>
        e.includes("literal token"),
      ),
    );
  });

  it("allows offline warn probes in doctor reports but rejects fail statuses", () => {
    assert.deepEqual(
      validateDoctorReport("antigravity", {
        ok: true,
        counts: { pass: 5, warn: 2, fail: 0 },
        checks: [
          { id: "bundles:plugins", status: "pass", message: "ok" },
          { id: "antigravity:variables", status: "pass", message: "ok" },
          { id: "dispatch:targets", status: "pass", message: "ok" },
          { id: "auth:OPS_MCP_TOKEN", status: "warn", message: "no token" },
          { id: "probe:http://127.0.0.1:47821/health", status: "warn", message: "unreachable" },
        ],
      }),
      [],
    );

    const failed = validateDoctorReport("cursor", {
      ok: false,
      counts: { pass: 1, warn: 0, fail: 1 },
      checks: [{ id: "dispatch:targets", status: "fail", message: "missing" }],
    });
    assert.ok(failed.some((e) => e.includes("doctor reported failures")));
  });
});
