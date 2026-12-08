// GENERATED from packages/core/enrich.ts by scripts/sync-core.ts. Edit the source, then run `pnpm run sync`.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { opsHome } from "./config.ts";
import { redactDeep } from "./redact.ts";

export type EnrichBackendKind = "cursor-agent" | "agy" | "none";

export interface EnrichItem {
  id: string;
  content: string;
  kind?: string;
  hints?: Record<string, unknown>;
}

export interface EnrichBatchResultItem<T = Record<string, unknown>> {
  id: string;
  cached: boolean;
  backend: EnrichBackendKind;
  data: T;
}

export interface EnrichBatchResult<T = Record<string, unknown>> {
  backend: EnrichBackendKind;
  results: EnrichBatchResultItem<T>[];
}

export interface CliRunOptions {
  input: string;
  timeoutMs: number;
}

export interface CliRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type CliRunner = (
  command: string,
  args: string[],
  opts: CliRunOptions,
) => Promise<CliRunResult>;

export interface EnrichBackend {
  kind: EnrichBackendKind;
  isAvailable(): boolean;
  enrich(
    items: EnrichItem[],
    jsonSchema: Record<string, unknown>,
    opts: { model?: string; timeoutMs?: number },
  ): Promise<Record<string, Record<string, unknown>>>;
}

export interface EnrichBatchOptions {
  backend?: EnrichBackendKind | EnrichBackend;
  model?: string;
  schemaVersion?: string;
  cacheDir?: string;
  timeoutMs?: number;
  noCache?: boolean;
  /** Deterministic fallback generator when no CLI is available or a CLI fails. */
  heuristic?: (item: EnrichItem) => Record<string, unknown>;
  /** Optional CLI runner override for testing. */
  runCli?: CliRunner;
  /** Optional binary resolver override for testing. */
  resolveBin?: (kind: "cursor-agent" | "agy") => string | null;
}

const DEFAULT_CURSOR_MODEL = "auto";
const DEFAULT_TIMEOUT_MS = 60_000;
const IS_WINDOWS = process.platform === "win32";

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "have",
  "in",
  "into",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "our",
  "that",
  "the",
  "their",
  "this",
  "to",
  "use",
  "used",
  "using",
  "with",
]);

export function enrichCacheDir(): string {
  return process.env.OPS_ENRICH_CACHE_DIR || join(opsHome(), "enrich-cache");
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function computeContentHash(item: EnrichItem): string {
  return sha256(
    JSON.stringify({
      id: item.id,
      kind: item.kind ?? "",
      content: item.content,
      hints: item.hints ?? null,
    }),
  );
}

export function computeSchemaKey(
  jsonSchema: Record<string, unknown>,
  schemaVersion?: string,
): string {
  return sha256(`${schemaVersion ?? ""}\0${JSON.stringify(jsonSchema)}`).slice(0, 16);
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = lstatSync(filePath);
    return stat.isFile() || stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function findInPath(names: string[]): string | null {
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate) && isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function resolveCursorAgentBin(): string | null {
  const pathNames = IS_WINDOWS ? ["agent.exe", "agent.cmd", "agent.bat", "agent"] : ["agent"];
  const fromPath = findInPath(pathNames);
  if (fromPath) return fromPath;

  if (IS_WINDOWS && process.env.LOCALAPPDATA) {
    for (const exe of ["agent.exe", "agent.cmd"]) {
      const candidate = join(process.env.LOCALAPPDATA, "cursor-agent", exe);
      if (existsSync(candidate) && isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function resolveAgyBin(): string | null {
  const pathNames = IS_WINDOWS ? ["agy.exe", "agy.cmd", "agy.bat", "agy"] : ["agy"];
  return findInPath(pathNames);
}

export function defaultResolveBin(kind: "cursor-agent" | "agy"): string | null {
  switch (kind) {
    case "cursor-agent":
      return resolveCursorAgentBin();
    case "agy":
      return resolveAgyBin();
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function killChildTree(child: ReturnType<typeof spawn>): void {
  try {
    child.kill();
  } catch {
    /* already exited */
  }
  if (IS_WINDOWS && child.pid) {
    try {
      const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
      execFileSync(taskkill, ["/pid", String(child.pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      /* process already gone */
    }
  }
}

export function defaultRunCli(
  command: string,
  args: string[],
  { input, timeoutMs }: CliRunOptions,
): Promise<CliRunResult> {
  return new Promise((resolvePromise, reject) => {
    const needsCmd = IS_WINDOWS && /\.(?:cmd|bat)$/i.test(command);
    const spawnCmd = needsCmd ? process.env.ComSpec || "cmd.exe" : command;
    const spawnArgs = needsCmd ? ["/c", command, ...args] : args;

    const child = spawn(spawnCmd, spawnArgs, {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killChildTree(child);
    }, timeoutMs);

    child.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr, timedOut });
    });

    child.stdin?.end(input, "utf8");
  });
}

export function defaultHeuristic(item: EnrichItem): Record<string, unknown> {
  const lines = item.content
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .filter(Boolean);
  const summary = (lines[0] ?? item.id).slice(0, 240);

  const counts = new Map<string, number>();
  const tokens = `${item.id} ${item.kind ?? ""} ${item.content}`
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((t) => t.length >= 3 && t.length <= 32 && !STOP_WORDS.has(t) && !/^\d+$/.test(t));
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  const tags = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([t]) => t);

  return { summary, tags };
}

function buildBatchSchema(itemSchema: Record<string, unknown>): Record<string, unknown> {
  const existingProps =
    itemSchema.properties && typeof itemSchema.properties === "object"
      ? (itemSchema.properties as Record<string, unknown>)
      : {};
  const existingRequired = Array.isArray(itemSchema.required)
    ? (itemSchema.required as string[])
    : [];

  return {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            ...existingProps,
          },
          required: ["id", ...existingRequired.filter((r) => r !== "id")],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  };
}

function buildPrompt(items: EnrichItem[], batchSchema: Record<string, unknown>): string {
  return `Enrich each item below according to the JSON schema. Respond ONLY with valid JSON matching the schema (no markdown fences, no commentary). Schema: ${JSON.stringify(batchSchema)} Items: ${JSON.stringify(items)}`;
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
  return fenced?.[1] ? fenced[1].trim() : trimmed;
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(stripJsonFences(text));
  } catch {
    return null;
  }
}

export function parseBatchResponse(
  stdout: string,
  items: EnrichItem[],
): Record<string, Record<string, unknown>> {
  const root = tryParseJson(stdout);
  if (!root || typeof root !== "object") return {};

  let payload: unknown = root;
  const obj = root as Record<string, unknown>;
  if (obj.structured_output && typeof obj.structured_output === "object") {
    payload = obj.structured_output;
  } else if (typeof obj.result === "string") {
    payload = tryParseJson(obj.result) ?? obj.result;
  } else if (obj.result && typeof obj.result === "object") {
    payload = obj.result;
  } else if (typeof obj.content === "string") {
    payload = tryParseJson(obj.content) ?? obj.content;
  } else if (typeof obj.text === "string") {
    payload = tryParseJson(obj.text) ?? obj.text;
  }

  if (!payload || typeof payload !== "object") return {};

  const out: Record<string, Record<string, unknown>> = {};
  const payloadObj = payload as Record<string, unknown>;

  if (Array.isArray(payloadObj.items)) {
    for (const entry of payloadObj.items) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      if (typeof rec.id !== "string") continue;
      if (rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)) {
        out[rec.id] = rec.data as Record<string, unknown>;
      } else {
        const { id: _id, ...rest } = rec;
        out[rec.id] = rest;
      }
    }
    return out;
  }

  if (
    payloadObj.results &&
    typeof payloadObj.results === "object" &&
    !Array.isArray(payloadObj.results)
  ) {
    for (const [id, val] of Object.entries(payloadObj.results as Record<string, unknown>)) {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        out[id] = val as Record<string, unknown>;
      }
    }
    return out;
  }

  if (items.length === 1 && items[0] && !Array.isArray(payload)) {
    out[items[0].id] = payloadObj;
  }

  return out;
}

export function createCursorAgentBackend(
  runCli: CliRunner = defaultRunCli,
  resolveBin: (kind: "cursor-agent" | "agy") => string | null = defaultResolveBin,
): EnrichBackend {
  return {
    kind: "cursor-agent",
    isAvailable() {
      return resolveBin("cursor-agent") !== null;
    },
    async enrich(items, jsonSchema, opts) {
      const bin = resolveBin("cursor-agent");
      if (!bin) throw new Error("cursor-agent CLI not found");
      const model = opts.model || process.env.OPS_ENRICH_MODEL || DEFAULT_CURSOR_MODEL;
      const batchSchema = buildBatchSchema(jsonSchema);
      const prompt = buildPrompt(items, batchSchema);
      const res = await runCli(
        bin,
        ["-p", "--trust", "--model", model, "--output-format", "json", prompt],
        {
          input: "",
          timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        },
      );
      if (res.timedOut || res.code !== 0) {
        throw new Error(
          res.timedOut
            ? "cursor-agent timed out"
            : `cursor-agent exited with code ${res.code}: ${res.stderr.slice(0, 200)}`,
        );
      }
      return parseBatchResponse(res.stdout, items);
    },
  };
}

export function createAgyBackend(
  runCli: CliRunner = defaultRunCli,
  resolveBin: (kind: "cursor-agent" | "agy") => string | null = defaultResolveBin,
): EnrichBackend {
  return {
    kind: "agy",
    isAvailable() {
      return resolveBin("agy") !== null;
    },
    async enrich(items, jsonSchema, opts) {
      const bin = resolveBin("agy");
      if (!bin) throw new Error("agy CLI not found");
      const batchSchema = buildBatchSchema(jsonSchema);
      const model = opts.model || process.env.OPS_ENRICH_MODEL;
      const args = [
        "-p",
        "--json-schema",
        JSON.stringify(batchSchema),
        "--output-format",
        "json",
        "--disable-slash-commands",
      ];
      if (model) args.push("--model", model);
      const prompt = buildPrompt(items, batchSchema);
      const res = await runCli(bin, args, {
        input: prompt,
        timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
      if (res.timedOut || res.code !== 0) {
        throw new Error(
          res.timedOut
            ? "agy timed out"
            : `agy exited with code ${res.code}: ${res.stderr.slice(0, 200)}`,
        );
      }
      return parseBatchResponse(res.stdout, items);
    },
  };
}

export function createHeuristicBackend(
  heuristic: (item: EnrichItem) => Record<string, unknown> = defaultHeuristic,
): EnrichBackend {
  return {
    kind: "none",
    isAvailable: () => true,
    async enrich(items) {
      const out: Record<string, Record<string, unknown>> = {};
      for (const item of items) {
        out[item.id] = heuristic(item);
      }
      return out;
    },
  };
}

function parseBackendOverride(raw: string | undefined): EnrichBackendKind | undefined {
  if (!raw) return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === "cursor-agent" || norm === "agy" || norm === "none") return norm;
  return undefined;
}

export function selectEnrichBackend(opts: EnrichBatchOptions = {}): EnrichBackend {
  if (opts.backend && typeof opts.backend === "object") {
    return opts.backend;
  }

  const runCli = opts.runCli ?? defaultRunCli;
  const resolveBin = opts.resolveBin ?? defaultResolveBin;
  const heuristic = opts.heuristic ?? defaultHeuristic;
  const requested =
    typeof opts.backend === "string"
      ? opts.backend
      : parseBackendOverride(process.env.OPS_ENRICH_BACKEND);

  if (requested === "none") {
    return createHeuristicBackend(heuristic);
  }
  if (requested === "cursor-agent") {
    const backend = createCursorAgentBackend(runCli, resolveBin);
    return backend.isAvailable() ? backend : createHeuristicBackend(heuristic);
  }
  if (requested === "agy") {
    const backend = createAgyBackend(runCli, resolveBin);
    return backend.isAvailable() ? backend : createHeuristicBackend(heuristic);
  }

  const cursor = createCursorAgentBackend(runCli, resolveBin);
  if (cursor.isAvailable()) return cursor;

  const agy = createAgyBackend(runCli, resolveBin);
  if (agy.isAvailable()) return agy;

  return createHeuristicBackend(heuristic);
}

interface CacheRecord {
  schemaKey: string;
  contentHash: string;
  backend: EnrichBackendKind;
  data: Record<string, unknown>;
}

function readCacheEntry(
  cacheDir: string,
  schemaKey: string,
  contentHash: string,
): CacheRecord | null {
  const file = join(cacheDir, `${schemaKey}-${contentHash}.json`);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<CacheRecord>;
    if (
      parsed.schemaKey === schemaKey &&
      parsed.contentHash === contentHash &&
      parsed.data &&
      typeof parsed.data === "object"
    ) {
      return parsed as CacheRecord;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCacheEntry(cacheDir: string, record: CacheRecord): void {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const file = join(cacheDir, `${record.schemaKey}-${record.contentHash}.json`);
    writeFileSync(file, JSON.stringify(record), "utf8");
  } catch {
    /* cache write failures are non-fatal */
  }
}

/**
 * Enrich a batch of items against a JSON schema using a pluggable backend
 * (`cursor-agent` -> `agy` -> deterministic heuristic `none`) with a disk cache
 * keyed by `(contentHash, schemaVersion)`.
 */
export async function enrichBatch<T = Record<string, unknown>>(
  items: EnrichItem[],
  jsonSchema: Record<string, unknown>,
  opts: EnrichBatchOptions = {},
): Promise<EnrichBatchResult<T>> {
  if (items.length === 0) {
    return { backend: "none", results: [] };
  }

  const cacheDir = opts.cacheDir ?? enrichCacheDir();
  const schemaKey = computeSchemaKey(jsonSchema, opts.schemaVersion);
  const heuristic = opts.heuristic ?? defaultHeuristic;
  const cachedByIndex = new Map<number, EnrichBatchResultItem<T>>();
  const uncached: { index: number; item: EnrichItem; contentHash: string }[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    const contentHash = computeContentHash(item);
    if (!opts.noCache) {
      const hit = readCacheEntry(cacheDir, schemaKey, contentHash);
      if (hit) {
        cachedByIndex.set(i, {
          id: item.id,
          cached: true,
          backend: hit.backend,
          data: redactDeep(hit.data) as T,
        });
        continue;
      }
    }
    uncached.push({ index: i, item, contentHash });
  }

  if (uncached.length === 0) {
    const firstBackend = cachedByIndex.get(0)?.backend ?? "none";
    const results = items
      .map((_, i) => cachedByIndex.get(i))
      .filter((r): r is EnrichBatchResultItem<T> => Boolean(r));
    return { backend: firstBackend, results };
  }

  const backend = selectEnrichBackend(opts);
  let activeBackendKind: EnrichBackendKind = backend.kind;
  let generated: Record<string, Record<string, unknown>> = {};

  try {
    generated = await backend.enrich(
      uncached.map((u) => u.item),
      jsonSchema,
      {
        ...(opts.model !== undefined ? { model: opts.model } : {}),
        ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      },
    );
  } catch {
    activeBackendKind = "none";
    generated = {};
  }

  for (const entry of uncached) {
    const raw = generated[entry.item.id];
    const itemBackend: EnrichBackendKind = raw ? activeBackendKind : "none";
    const data = redactDeep(raw ?? heuristic(entry.item));

    if (!opts.noCache && (itemBackend !== "none" || backend.kind === "none")) {
      writeCacheEntry(cacheDir, {
        schemaKey,
        contentHash: entry.contentHash,
        backend: itemBackend,
        data,
      });
    }

    cachedByIndex.set(entry.index, {
      id: entry.item.id,
      cached: false,
      backend: itemBackend,
      data: data as T,
    });
  }

  const results = items
    .map((_, i) => cachedByIndex.get(i))
    .filter((r): r is EnrichBatchResultItem<T> => Boolean(r));

  return { backend: activeBackendKind, results };
}
