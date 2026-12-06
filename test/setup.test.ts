import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import type { Install } from "../packages/core/types.ts";
import { methodFor, plan } from "../scripts/setup.ts";

const latex: Install = {
  bin: "pdflatex",
  winget: "MiKTeX.MiKTeX",
  brew: "--cask basictex",
  docs: "https://miktex.org",
};
const vercel: Install = { bin: "vercel", pnpm: "vercel", winget: "x", docs: "https://vercel.com" };
const all = () => true;

const tempDirs: string[] = [];

afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("ops setup methods", () => {
  it("prefers pnpm into the suite tools dir", () => {
    const m = methodFor(vercel, "win32", all);
    assert.equal(m?.kind, "pnpm");
    assert.deepEqual(m?.argv.slice(0, 3), ["pnpm", "add", "--dir"]);
    assert.equal(m?.argv.at(-1), "vercel");
  });

  it("uses winget on Windows and Homebrew elsewhere, splitting casks", () => {
    assert.equal(methodFor(latex, "win32", all)?.argv[3], "MiKTeX.MiKTeX");
    assert.deepEqual(methodFor(latex, "darwin", all)?.argv, [
      "brew",
      "install",
      "--cask",
      "basictex",
    ]);
  });

  it("falls back to manual when the package manager is missing", () => {
    assert.equal(
      methodFor(latex, "win32", (b) => b !== "winget"),
      undefined,
    );
    assert.equal(
      methodFor(vercel, "linux", (b) => b !== "pnpm"),
      undefined,
    );
  });

  it("plans missing CLIs from .litemcp/plugin.json suite plugins", async () => {
    const root = mkdtempSync(join(tmpdir(), "ops-setup-"));
    tempDirs.push(root);
    const pluginDir = join(root, "ops-demo");
    mkdirSync(join(pluginDir, ".litemcp"), { recursive: true });
    writeFileSync(
      join(pluginDir, ".litemcp", "plugin.json"),
      JSON.stringify({ name: "ops-demo", version: "1.0.0" }),
    );
    writeFileSync(
      join(pluginDir, "provider.ts"),
      `export default {
        id: "demo",
        displayName: "Demo",
        version: "1.0.0",
        bin: "definitely-missing-ops-demo-cli",
        setup: [{ bin: "definitely-missing-ops-demo-cli", docs: "https://example.com" }],
        tools: []
      };`,
    );

    const steps = await plan(["ops-demo"], false, root);
    assert.equal(steps.length, 1);
    assert.equal(steps[0]?.plugin, "ops-demo");
    assert.equal(steps[0]?.install.bin, "definitely-missing-ops-demo-cli");
  });
});
