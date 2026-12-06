import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import { loadConfig } from "../packages/core/config.ts";
import type { Provider } from "../packages/core/types.ts";
import { signInFix } from "../scripts/doctor.ts";

const tempDirs: string[] = [];
const prevOpsConfig = process.env.OPS_CONFIG;

const fakeProvider: Provider = {
  id: "demo",
  displayName: "Demo",
  version: "1.0.0",
  bin: "demo",
  onboarding: {
    signIn: { command: "demo login", note: "run in terminal" },
    skill: "demo-setup",
  },
  tools: [],
};

function configFromJson(json: unknown): ReturnType<typeof loadConfig> {
  const dir = mkdtempSync(join(tmpdir(), "ops-doctor-test-"));
  tempDirs.push(dir);
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify(json));
  process.env.OPS_CONFIG = file;
  return loadConfig({ reload: true });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (prevOpsConfig === undefined) delete process.env.OPS_CONFIG;
  else process.env.OPS_CONFIG = prevOpsConfig;
  loadConfig({ reload: true });
});

describe("doctor signInFix", () => {
  it("handles partial credentials missing args or env without throwing", () => {
    const envOnly = signInFix(
      fakeProvider,
      "read",
      configFromJson({ providers: { demo: { credentials: { read: { env: { DEMO: "1" } } } } } }),
    );
    assert.match(envOnly, /providers\.demo\.credentials\.read/);

    const argsOnly = signInFix(
      fakeProvider,
      "read",
      configFromJson({ providers: { demo: { credentials: { read: { args: ["--p"] } } } } }),
    );
    assert.match(argsOnly, /providers\.demo\.credentials\.read/);

    const empty = signInFix(
      fakeProvider,
      "read",
      configFromJson({ providers: { demo: { credentials: { read: {} } } } }),
    );
    assert.match(empty, /in your terminal: demo login — run in terminal; see the demo-setup skill/);

    const noCfg = signInFix(fakeProvider, "read", undefined);
    assert.match(noCfg, /in your terminal: demo login/);
  });
});
