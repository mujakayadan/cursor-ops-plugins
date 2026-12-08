import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import {
  type CliRunner,
  type EnrichItem,
  enrichBatch,
  parseBatchResponse,
  selectEnrichBackend,
} from "../packages/core/enrich.ts";

const SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    summary: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["summary", "tags"],
  additionalProperties: false,
};

let tempDir: string;
let cacheDir: string;
const origBackend = process.env.OPS_ENRICH_BACKEND;
const origModel = process.env.OPS_ENRICH_MODEL;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "ops-enrich-test-"));
  cacheDir = join(tempDir, "cache");
  mkdirSync(cacheDir, { recursive: true });
  delete process.env.OPS_ENRICH_BACKEND;
  delete process.env.OPS_ENRICH_MODEL;
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  if (origBackend === undefined) delete process.env.OPS_ENRICH_BACKEND;
  else process.env.OPS_ENRICH_BACKEND = origBackend;
  if (origModel === undefined) delete process.env.OPS_ENRICH_MODEL;
  else process.env.OPS_ENRICH_MODEL = origModel;
});

describe("packages/core/enrich", () => {
  it("auto-detects cursor-agent before agy and falls back to none", () => {
    const both = selectEnrichBackend({
      resolveBin: (kind) => (kind === "cursor-agent" ? "/bin/agent" : "/bin/agy"),
    });
    assert.equal(both.kind, "cursor-agent");

    const agyOnly = selectEnrichBackend({
      resolveBin: (kind) => (kind === "agy" ? "/bin/agy" : null),
    });
    assert.equal(agyOnly.kind, "agy");

    const neither = selectEnrichBackend({
      resolveBin: () => null,
    });
    assert.equal(neither.kind, "none");

    process.env.OPS_ENRICH_BACKEND = "agy";
    const envOverride = selectEnrichBackend({
      resolveBin: (kind) => (kind === "cursor-agent" ? "/bin/agent" : "/bin/agy"),
    });
    assert.equal(envOverride.kind, "agy");

    process.env.OPS_ENRICH_BACKEND = "none";
    const envNone = selectEnrichBackend({
      resolveBin: () => "/bin/agent",
    });
    assert.equal(envNone.kind, "none");
  });

  it("invokes cursor-agent with exact flags and default auto model", async () => {
    const calls: { command: string; args: string[]; input: string }[] = [];
    const runCli: CliRunner = async (command, args, opts) => {
      calls.push({ command, args, input: opts.input });
      return {
        code: 0,
        timedOut: false,
        stderr: "",
        stdout: JSON.stringify({
          type: "result",
          result: [
            "```json",
            JSON.stringify({
              items: [
                {
                  id: "proj-a",
                  summary: "TypeScript API server",
                  tags: ["typescript", "api"],
                },
              ],
            }),
            "```",
          ].join("\n"),
        }),
      };
    };

    const items: EnrichItem[] = [
      { id: "proj-a", kind: "project", content: "Express API in TypeScript" },
    ];
    const res = await enrichBatch<{ summary: string; tags: string[] }>(items, SCHEMA, {
      cacheDir,
      schemaVersion: "v1",
      resolveBin: (kind) => (kind === "cursor-agent" ? "C:\\agent.cmd" : null),
      runCli,
    });

    assert.equal(res.backend, "cursor-agent");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.command, "C:\\agent.cmd");
    assert.deepEqual(calls[0]?.args.slice(0, 6), [
      "-p",
      "--trust",
      "--model",
      "auto",
      "--output-format",
      "json",
    ]);
    assert.ok(calls[0]?.args[6]?.includes("proj-a"));
    assert.equal(res.results[0]?.cached, false);
    assert.equal(res.results[0]?.backend, "cursor-agent");
    assert.equal(res.results[0]?.data.summary, "TypeScript API server");
    assert.deepEqual(res.results[0]?.data.tags, ["typescript", "api"]);
  });

  it("invokes agy with --json-schema, --output-format json, and --disable-slash-commands", async () => {
    const calls: { command: string; args: string[] }[] = [];
    const runCli: CliRunner = async (command, args) => {
      calls.push({ command, args });
      return {
        code: 0,
        timedOut: false,
        stderr: "",
        stdout: JSON.stringify({
          structured_output: {
            items: [{ id: "doc-1", summary: "Architecture notes", tags: ["architecture"] }],
          },
        }),
      };
    };

    const res = await enrichBatch(
      [{ id: "doc-1", content: "System architecture overview" }],
      SCHEMA,
      {
        cacheDir,
        backend: "agy",
        resolveBin: (kind) => (kind === "agy" ? "/usr/local/bin/agy" : null),
        runCli,
      },
    );

    assert.equal(res.backend, "agy");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.args[0], "-p");
    assert.ok(calls[0]?.args.includes("--json-schema"));
    assert.ok(calls[0]?.args.includes("--output-format"));
    assert.ok(calls[0]?.args.includes("json"));
    assert.ok(calls[0]?.args.includes("--disable-slash-commands"));
    assert.equal(res.results[0]?.data.summary, "Architecture notes");
  });

  it("caches results by (contentHash, schemaVersion) and only runs uncached items", async () => {
    let invocations = 0;
    const runCli: CliRunner = async (_cmd, args, opts) => {
      invocations++;
      const hasB = (opts.input || args.at(-1) || "").includes("item-b");
      return {
        code: 0,
        timedOut: false,
        stderr: "",
        stdout: JSON.stringify({
          items: hasB
            ? [{ id: "item-b", summary: "Summary B", tags: ["b"] }]
            : [{ id: "item-a", summary: "Summary A", tags: ["a"] }],
        }),
      };
    };

    const itemA: EnrichItem = { id: "item-a", content: "Alpha content" };
    const itemB: EnrichItem = { id: "item-b", content: "Beta content" };

    const first = await enrichBatch([itemA], SCHEMA, {
      cacheDir,
      schemaVersion: "v1",
      resolveBin: (k) => (k === "cursor-agent" ? "/bin/agent" : null),
      runCli,
    });
    assert.equal(invocations, 1);
    assert.equal(first.results[0]?.cached, false);

    // Second call with itemA (cached) + itemB (uncached)
    const second = await enrichBatch([itemA, itemB], SCHEMA, {
      cacheDir,
      schemaVersion: "v1",
      resolveBin: (k) => (k === "cursor-agent" ? "/bin/agent" : null),
      runCli,
    });
    assert.equal(invocations, 2);
    assert.equal(second.results[0]?.cached, true);
    assert.equal(second.results[0]?.data.summary, "Summary A");
    assert.equal(second.results[1]?.cached, false);
    assert.equal(second.results[1]?.data.summary, "Summary B");

    // Changing schemaVersion invalidates cache
    const third = await enrichBatch([itemA], SCHEMA, {
      cacheDir,
      schemaVersion: "v2",
      resolveBin: (k) => (k === "cursor-agent" ? "/bin/agent" : null),
      runCli,
    });
    assert.equal(invocations, 3);
    assert.equal(third.results[0]?.cached, false);
  });

  it("falls back to deterministic heuristic when no CLI is available or CLI fails", async () => {
    const heuristicRes = await enrichBatch<{ summary: string; tags: string[] }>(
      [{ id: "ml-notes", content: "# Linear Algebra\n\nEigenvalues and SVD decomposition." }],
      SCHEMA,
      {
        cacheDir,
        backend: "none",
      },
    );
    assert.equal(heuristicRes.backend, "none");
    assert.equal(heuristicRes.results[0]?.backend, "none");
    assert.equal(heuristicRes.results[0]?.data.summary, "Linear Algebra");
    assert.ok(heuristicRes.results[0]?.data.tags.includes("linear"));

    const failedCliRes = await enrichBatch<{ summary: string; tags: string[] }>(
      [{ id: "fail-item", content: "Fallback content here" }],
      SCHEMA,
      {
        cacheDir,
        resolveBin: (k) => (k === "cursor-agent" ? "/bin/agent" : null),
        runCli: async () => ({ code: 1, stdout: "", stderr: "boom", timedOut: false }),
      },
    );
    assert.equal(failedCliRes.backend, "none");
    assert.equal(failedCliRes.results[0]?.data.summary, "Fallback content here");

    // Failed CLI fallback must not poison the disk cache on retry.
    const retryRes = await enrichBatch<{ summary: string; tags: string[] }>(
      [{ id: "fail-item", content: "Fallback content here" }],
      SCHEMA,
      {
        cacheDir,
        resolveBin: (k) => (k === "cursor-agent" ? "/bin/agent" : null),
        runCli: async () => ({
          code: 0,
          stdout: JSON.stringify({ summary: "Recovered summary", tags: ["recovered"] }),
          stderr: "",
          timedOut: false,
        }),
      },
    );
    assert.equal(retryRes.backend, "cursor-agent");
    assert.equal(retryRes.results[0]?.cached, false);
    assert.equal(retryRes.results[0]?.data.summary, "Recovered summary");
  });

  it("parses direct single-item and results-map JSON payloads", () => {
    const single = parseBatchResponse(JSON.stringify({ summary: "One", tags: ["x"] }), [
      { id: "only", content: "c" },
    ]);
    assert.deepEqual(single.only, { summary: "One", tags: ["x"] });

    const mapped = parseBatchResponse(
      JSON.stringify({ results: { a: { summary: "A", tags: [] } } }),
      [{ id: "a", content: "c" }],
    );
    assert.deepEqual(mapped.a, { summary: "A", tags: [] });
  });
});
