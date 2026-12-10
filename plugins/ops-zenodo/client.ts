import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { cleanLatexText, hasRawLatex, sanitizeZenodoMetadata } from "./format.ts";
import { opsHome } from "./lib/core/config.ts";
import { checkPath, isWithinRoot } from "./lib/core/paths.ts";
import { redact } from "./lib/core/redact.ts";
import { ToolError } from "./lib/core/schema-helpers.ts";

export const ZENODO_PROD_ORIGIN = "https://zenodo.org";
export const ZENODO_SANDBOX_ORIGIN = "https://sandbox.zenodo.org";
export const ZENODO_USER_AGENT = "tickit-ops-zenodo/1.0 (+https://github.com/mujakayadan/tickit)";
export const DEFAULT_MIN_DELAY_MS = 1_500;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_BASE_BACKOFF_MS = 1_500;
export const DEFAULT_MAX_BACKOFF_MS = 30_000;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const UPLOAD_TIMEOUT_MS = 120_000;
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const DEPOSITION_ID_RE = /^\d{1,20}$/;
const BUCKET_URL_PREFIX_RE = /^https:\/\/(sandbox\.)?zenodo\.org\/api\/files\//;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

export type ZenodoTarget = "production" | "sandbox";
export type ZenodoTokenSource = "ZENODO_SANDBOX_TOKEN" | "ZENODO_TOKEN" | "none";

export interface ZenodoTokenResolution {
  ready: boolean;
  target: ZenodoTarget;
  tokenSource: ZenodoTokenSource;
}

export interface ZenodoClientOptions {
  sandbox?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  fetchImpl?: typeof fetch | undefined;
  minDelayMs?: number | undefined;
  maxRetries?: number | undefined;
  baseBackoffMs?: number | undefined;
  maxBackoffMs?: number | undefined;
  timeoutMs?: number | undefined;
  jitterFn?: (() => number) | undefined;
  sleepImpl?: ((ms: number) => Promise<void>) | undefined;
  nowImpl?: (() => number) | undefined;
}

export interface ZenodoRequestInit {
  method?: string | undefined;
  headers?: Record<string, string> | undefined;
  body?: unknown;
  rawBody?: Uint8Array | undefined;
  timeoutMs?: number | undefined;
}

export interface ListDepositionsArgs {
  q?: string | undefined;
  status?: "draft" | "published" | undefined;
  page?: number | undefined;
  size?: number | undefined;
  sandbox?: boolean | undefined;
}

export interface UploadZenodoFileArgs {
  bucketUrl: string;
  filePath: string;
  filename?: string | undefined;
  sandbox?: boolean | undefined;
  allowedRoots?: string[] | undefined;
}

function resolveOpsHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPS_HOME?.trim() || opsHome();
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scrubSecret(text: string, token?: string | null): string {
  let out = text;
  if (token) {
    out = out.replaceAll(token, "[REDACTED:zenodo-token]");
    const encoded = encodeURIComponent(token);
    if (encoded !== token) {
      out = out.replaceAll(encoded, "[REDACTED:zenodo-token]");
    }
  }
  return redact(out);
}

/**
 * Resolve Zenodo API token from environment without ever returning the raw token in status output.
 * Sandbox uses `ZENODO_SANDBOX_TOKEN || ZENODO_TOKEN`; production uses `ZENODO_TOKEN`.
 */
export function resolveZenodoToken(
  sandbox = false,
  env: NodeJS.ProcessEnv = process.env,
): { token: string | null; resolution: ZenodoTokenResolution } {
  const target: ZenodoTarget = sandbox ? "sandbox" : "production";
  if (sandbox) {
    const sandboxToken = env.ZENODO_SANDBOX_TOKEN?.trim() || "";
    if (sandboxToken) {
      return {
        token: sandboxToken,
        resolution: { ready: true, target, tokenSource: "ZENODO_SANDBOX_TOKEN" },
      };
    }
  }
  const prodToken = env.ZENODO_TOKEN?.trim() || "";
  if (prodToken) {
    return {
      token: prodToken,
      resolution: { ready: true, target, tokenSource: "ZENODO_TOKEN" },
    };
  }
  return {
    token: null,
    resolution: { ready: false, target, tokenSource: "none" },
  };
}

/** Return safe Zenodo readiness metadata (`{ ready, target, tokenSource }`). */
export function zenodoStatus(
  sandbox = false,
  env: NodeJS.ProcessEnv = process.env,
): ZenodoTokenResolution {
  return resolveZenodoToken(sandbox, env).resolution;
}

export function zenodoOrigin(sandbox = false): string {
  return sandbox ? ZENODO_SANDBOX_ORIGIN : ZENODO_PROD_ORIGIN;
}

export function assertDepositionId(depositionId: string): string {
  const trimmed = depositionId.trim();
  if (!DEPOSITION_ID_RE.test(trimmed)) {
    throw new ToolError("depositionId must be a numeric Zenodo deposition id (1-20 digits)");
  }
  return trimmed;
}

export function assertBucketUrl(raw: string, sandbox = false): string {
  const trimmed = raw.trim();
  if (!BUCKET_URL_PREFIX_RE.test(trimmed)) {
    throw new ToolError(
      "bucketUrl must start with https://zenodo.org/api/files/ or https://sandbox.zenodo.org/api/files/",
    );
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ToolError("bucketUrl is not a valid URL");
  }
  const expectedHost = sandbox ? "sandbox.zenodo.org" : "zenodo.org";
  if (url.hostname !== expectedHost) {
    throw new ToolError(
      `bucketUrl host "${url.hostname}" does not match target "${expectedHost}" (sandbox=${String(sandbox)})`,
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ToolError("bucketUrl must not contain credentials, query parameters, or fragments");
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 3 || segments.includes("..")) {
    throw new ToolError("bucketUrl must point to a Zenodo bucket (/api/files/<bucketId>)");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function isWafHtml403(status: number, headers: Headers, bodyText: string): boolean {
  if (status !== 403) return false;
  const contentType = headers.get("content-type") ?? "";
  return (
    /unusual traffic/i.test(bodyText) ||
    /text\/html/i.test(contentType) ||
    /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(bodyText)
  );
}

function parseRetryAfterMs(headerValue: string | null, nowMs: number): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return Math.max(0, Number(trimmed) * 1000);
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }
  return null;
}

function parseRateLimitResetMs(headerValue: string | null, nowMs: number): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return null;
  // Unix timestamps in seconds are > 1e9; smaller positive numbers are relative seconds.
  return num > 1_000_000_000 ? num * 1000 : nowMs + num * 1000;
}

function extractErrorDetail(bodyText: string, token: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return "";
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const msg =
        typeof rec.message === "string"
          ? rec.message
          : typeof rec.error === "string"
            ? rec.error
            : trimmed.slice(0, 300);
      return scrubSecret(msg, token).slice(0, 300);
    }
  } catch {
    // Plain text or HTML body.
  }
  return scrubSecret(trimmed.slice(0, 300), token);
}

function resolveRequestUrl(pathOrUrl: string, sandbox: boolean, token: string): URL {
  const origin = zenodoOrigin(sandbox);
  let url: URL;
  try {
    url = pathOrUrl.startsWith("https://")
      ? new URL(pathOrUrl)
      : new URL(pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`, origin);
  } catch {
    throw new ToolError(scrubSecret(`Invalid Zenodo request target: ${pathOrUrl}`, token));
  }
  const expectedHost = sandbox ? "sandbox.zenodo.org" : "zenodo.org";
  if (url.protocol !== "https:" || url.hostname !== expectedHost) {
    throw new ToolError(`Zenodo request host must be ${expectedHost} over https`);
  }
  if (!url.pathname.startsWith("/api/")) {
    throw new ToolError("Zenodo request path must start with /api/");
  }
  return url;
}

export interface ZenodoClient {
  request<T = unknown>(pathOrUrl: string, init?: ZenodoRequestInit): Promise<T>;
  status(): ZenodoTokenResolution;
  listDepositions(args?: Omit<ListDepositionsArgs, "sandbox">): Promise<unknown>;
  getDeposition(depositionId: string): Promise<unknown>;
  createDeposition(metadata?: Record<string, unknown>, formatLatex?: boolean): Promise<unknown>;
  updateDeposition(
    depositionId: string,
    metadata: Record<string, unknown>,
    formatLatex?: boolean,
  ): Promise<unknown>;
  editDeposition(depositionId: string): Promise<unknown>;
  discardDeposition(depositionId: string): Promise<unknown>;
  uploadFile(args: Omit<UploadZenodoFileArgs, "sandbox">): Promise<unknown>;
  publishDeposition(depositionId: string): Promise<unknown>;
  newVersionDeposition(depositionId: string): Promise<unknown>;
}

/**
 * Create a rate-limited Zenodo HTTP client with serialized inter-request delay,
 * `X-RateLimit-*` awareness, bounded jittered backoff on 429/502/503/504, and
 * immediate zero-retry fail-fast on WAF HTML 403 blocks.
 */
export function createZenodoClient(options: ZenodoClientOptions = {}): ZenodoClient {
  const sandbox = Boolean(options.sandbox);
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const minDelayMs = Math.max(0, options.minDelayMs ?? DEFAULT_MIN_DELAY_MS);
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
  const baseBackoffMs = Math.max(0, options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
  const maxBackoffMs = Math.max(minDelayMs, options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);
  const defaultTimeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const jitterFn = options.jitterFn ?? Math.random;
  const sleepImpl = options.sleepImpl ?? defaultSleep;
  const nowImpl = options.nowImpl ?? Date.now;

  let queue: Promise<unknown> = Promise.resolve();
  let lastRequestAt = 0;
  let rateLimitResetAtMs = 0;

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  }

  async function executeRequest<T>(pathOrUrl: string, init: ZenodoRequestInit = {}): Promise<T> {
    const { token, resolution } = resolveZenodoToken(sandbox, env);
    if (!token) {
      const hint = sandbox ? "ZENODO_SANDBOX_TOKEN or ZENODO_TOKEN" : "ZENODO_TOKEN";
      throw new ToolError(
        `Zenodo token not configured for ${resolution.target}. Set ${hint} in the host environment (never paste tokens into chat).`,
      );
    }

    const url = resolveRequestUrl(pathOrUrl, sandbox, token);
    const method = (init.method ?? "GET").toUpperCase();
    const timeoutMs = init.timeoutMs ?? defaultTimeoutMs;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": ZENODO_USER_AGENT,
      ...(init.headers ?? {}),
    };

    let fetchBody: RequestInit["body"];
    if (init.rawBody !== undefined) {
      fetchBody = new Uint8Array(init.rawBody);
      headers["Content-Type"] ??= "application/octet-stream";
    } else if (init.body !== undefined) {
      headers["Content-Type"] ??= "application/json";
      fetchBody = JSON.stringify(init.body);
    }

    let waitedRetry = false;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const now = nowImpl();
      const resetWaitMs =
        rateLimitResetAtMs > now ? Math.min(maxBackoffMs, rateLimitResetAtMs - now) : 0;
      const spacingWaitMs =
        !waitedRetry && lastRequestAt > 0 ? Math.max(0, lastRequestAt + minDelayMs - now) : 0;
      const preWaitMs = Math.max(resetWaitMs, spacingWaitMs);
      if (preWaitMs > 0) {
        await sleepImpl(preWaitMs);
      }
      waitedRetry = false;

      let res: Response;
      try {
        res = await fetchImpl(url.toString(), {
          method,
          headers,
          ...(fetchBody !== undefined ? { body: fetchBody } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        lastRequestAt = nowImpl();
        const rawMsg = err instanceof Error ? err.message : String(err);
        throw new ToolError(
          `${url.host} ${method} ${url.pathname} failed: ${scrubSecret(rawMsg, token)}`,
        );
      }
      lastRequestAt = nowImpl();

      const remainingRaw = res.headers.get("x-ratelimit-remaining");
      const resetRaw = res.headers.get("x-ratelimit-reset");
      if (remainingRaw !== null && /^\d+$/.test(remainingRaw.trim())) {
        const remaining = Number(remainingRaw.trim());
        if (remaining <= 0) {
          const parsedReset = parseRateLimitResetMs(resetRaw, lastRequestAt);
          if (parsedReset !== null) {
            rateLimitResetAtMs = Math.max(rateLimitResetAtMs, parsedReset);
          }
        }
      }

      const bodyText = await res.text();

      if (isWafHtml403(res.status, res.headers, bodyText)) {
        throw new ToolError(
          `Zenodo WAF blocked ${method} ${url.pathname} on ${url.host} (HTTP 403 HTML / unusual traffic challenge). Retries skipped to avoid worsening the block; publish via .github/workflows/publish-zenodo.yml or upload manually in the Zenodo web UI.`,
        );
      }

      if (RETRYABLE_STATUSES.has(res.status)) {
        if (attempt < maxRetries) {
          const retryAfterMs =
            res.status === 429
              ? parseRetryAfterMs(res.headers.get("retry-after"), lastRequestAt)
              : null;
          const resetFallbackMs =
            res.status === 429 && retryAfterMs === null && rateLimitResetAtMs > lastRequestAt
              ? rateLimitResetAtMs - lastRequestAt
              : null;
          const expMs = Math.min(maxBackoffMs, baseBackoffMs * 2 ** attempt);
          const rawJitter = Math.max(0, Math.min(1, jitterFn()));
          const jitterMs = Math.round(rawJitter * Math.min(baseBackoffMs, expMs * 0.25));
          const waitMs = Math.min(
            maxBackoffMs,
            Math.max(retryAfterMs ?? resetFallbackMs ?? 0, expMs, minDelayMs) + jitterMs,
          );
          if (waitMs > 0) {
            await sleepImpl(waitMs);
          }
          lastRequestAt = nowImpl();
          waitedRetry = true;
          continue;
        }
        const detail = extractErrorDetail(bodyText, token);
        throw new ToolError(
          `${url.host} ${method} ${url.pathname} returned ${res.status} after ${maxRetries} retries${detail ? `: ${detail}` : ""}`,
        );
      }

      if (!res.ok) {
        const detail = extractErrorDetail(bodyText, token);
        throw new ToolError(
          `${url.host} ${method} ${url.pathname} returned ${res.status}${detail ? `: ${detail}` : ""}`,
        );
      }

      if (!bodyText.trim()) {
        return {} as T;
      }
      try {
        return JSON.parse(bodyText) as T;
      } catch {
        throw new ToolError(`${url.host} ${method} ${url.pathname} returned invalid JSON`);
      }
    }

    throw new ToolError(`${url.host} ${method} ${url.pathname} exhausted retries`);
  }

  const client: ZenodoClient = {
    request: <T = unknown>(pathOrUrl: string, init?: ZenodoRequestInit) =>
      enqueue(() => executeRequest<T>(pathOrUrl, init)),

    status: () => zenodoStatus(sandbox, env),

    listDepositions: (args = {}) => {
      const params = new URLSearchParams();
      if (args.q?.trim()) params.set("q", args.q.trim());
      if (args.status) params.set("status", args.status);
      if (args.page !== undefined) params.set("page", String(args.page));
      if (args.size !== undefined) params.set("size", String(args.size));
      const qs = params.toString();
      return client.request(`/api/deposit/depositions${qs ? `?${qs}` : ""}`);
    },

    getDeposition: async (depositionId) => {
      const id = assertDepositionId(depositionId);
      return client.request(`/api/deposit/depositions/${id}`);
    },

    createDeposition: async (metadata, formatLatex = false) => {
      const clean = metadata && formatLatex ? sanitizeZenodoMetadata(metadata) : metadata;
      return client.request("/api/deposit/depositions", {
        method: "POST",
        body: clean ? { metadata: clean } : {},
      });
    },

    updateDeposition: async (depositionId, metadata, formatLatex = false) => {
      const id = assertDepositionId(depositionId);
      const clean = formatLatex ? sanitizeZenodoMetadata(metadata) : metadata;
      return client.request(`/api/deposit/depositions/${id}`, {
        method: "PUT",
        body: { metadata: clean },
      });
    },

    editDeposition: async (depositionId) => {
      const id = assertDepositionId(depositionId);
      return client.request(`/api/deposit/depositions/${id}/actions/edit`, {
        method: "POST",
      });
    },

    discardDeposition: async (depositionId) => {
      const id = assertDepositionId(depositionId);
      return client.request(`/api/deposit/depositions/${id}/actions/discard`, {
        method: "POST",
      });
    },

    uploadFile: async ({ bucketUrl, filePath, filename, allowedRoots }) => {
      const cleanBucket = assertBucketUrl(bucketUrl, sandbox);
      const checked = checkPath(filePath, allowedRoots, "zenodo");
      let real: string;
      try {
        real = realpathSync(checked);
      } catch {
        throw new ToolError(`file not found: ${checked}`);
      }
      if (isWithinRoot(real, opsHome()) || isWithinRoot(real, resolveOpsHome(env))) {
        throw new ToolError("path must not be under the ops home directory");
      }
      const st = statSync(real);
      if (!st.isFile()) {
        throw new ToolError("path is not a file");
      }
      if (st.size > MAX_UPLOAD_BYTES) {
        throw new ToolError(
          `file exceeds maximum upload size of ${MAX_UPLOAD_BYTES} bytes (50 MB)`,
        );
      }
      const targetName = (filename?.trim() || basename(real)).trim();
      if (
        !targetName ||
        targetName === "." ||
        targetName === ".." ||
        /[/\\]/.test(targetName) ||
        targetName.includes("..")
      ) {
        throw new ToolError("filename must be a plain filename without path separators or '..'");
      }
      const bytes = readFileSync(real);
      return client.request(`${cleanBucket}/${encodeURIComponent(targetName)}`, {
        method: "PUT",
        rawBody: bytes,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(bytes.byteLength),
        },
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
    },

    publishDeposition: async (depositionId) => {
      const id = assertDepositionId(depositionId);
      return client.request(`/api/deposit/depositions/${id}/actions/publish`, {
        method: "POST",
      });
    },

    newVersionDeposition: async (depositionId) => {
      const id = assertDepositionId(depositionId);
      return client.request(`/api/deposit/depositions/${id}/actions/newversion`, {
        method: "POST",
      });
    },
  };

  return client;
}

const defaultClients: Record<ZenodoTarget, ZenodoClient | undefined> = {
  production: undefined,
  sandbox: undefined,
};

function getClient(options: ZenodoClientOptions = {}): ZenodoClient {
  if (
    options.env !== undefined ||
    options.fetchImpl !== undefined ||
    options.minDelayMs !== undefined ||
    options.maxRetries !== undefined ||
    options.baseBackoffMs !== undefined ||
    options.maxBackoffMs !== undefined ||
    options.timeoutMs !== undefined ||
    options.jitterFn !== undefined ||
    options.sleepImpl !== undefined ||
    options.nowImpl !== undefined
  ) {
    return createZenodoClient(options);
  }
  const key: ZenodoTarget = options.sandbox ? "sandbox" : "production";
  defaultClients[key] ??= createZenodoClient({ sandbox: options.sandbox });
  return defaultClients[key];
}

export function zenodoRequest<T = unknown>(
  pathOrUrl: string,
  init?: ZenodoRequestInit,
  options: ZenodoClientOptions = {},
): Promise<T> {
  return getClient(options).request<T>(pathOrUrl, init);
}

export function listDepositions(
  args: ListDepositionsArgs = {},
  options: ZenodoClientOptions = {},
): Promise<unknown> {
  return getClient({ ...options, sandbox: args.sandbox ?? options.sandbox }).listDepositions(args);
}

export function getDeposition(
  depositionId: string,
  sandbox = false,
  options: ZenodoClientOptions = {},
): Promise<unknown> {
  return getClient({ ...options, sandbox }).getDeposition(depositionId);
}

export function createDeposition(
  metadata?: Record<string, unknown>,
  sandbox = false,
  options: ZenodoClientOptions = {},
  formatLatex = false,
): Promise<unknown> {
  return getClient({ ...options, sandbox }).createDeposition(metadata, formatLatex);
}

export function updateDeposition(
  depositionId: string,
  metadata: Record<string, unknown>,
  sandbox = false,
  options: ZenodoClientOptions = {},
  formatLatex = false,
): Promise<unknown> {
  return getClient({ ...options, sandbox }).updateDeposition(depositionId, metadata, formatLatex);
}

export function editDeposition(
  depositionId: string,
  sandbox = false,
  options: ZenodoClientOptions = {},
): Promise<unknown> {
  return getClient({ ...options, sandbox }).editDeposition(depositionId);
}

export function discardDeposition(
  depositionId: string,
  sandbox = false,
  options: ZenodoClientOptions = {},
): Promise<unknown> {
  return getClient({ ...options, sandbox }).discardDeposition(depositionId);
}

export interface AuditedDeposition {
  id: string;
  doi: string | null;
  title: string;
  issues: string[];
  proposedTitle: string;
  proposedDescription: string;
}

/** Scan published depositions in the account for raw LaTeX in title or description. */
export async function auditPublishedMetadata(
  args: { maxPages?: number | undefined; sandbox?: boolean | undefined } = {},
  options: ZenodoClientOptions = {},
): Promise<{
  target: ZenodoTarget;
  totalScanned: number;
  flaggedCount: number;
  flagged: AuditedDeposition[];
}> {
  const sandbox = args.sandbox ?? options.sandbox ?? false;
  const maxPages = Math.max(1, Math.min(10, args.maxPages ?? 5));
  const client = getClient({ ...options, sandbox });

  let totalScanned = 0;
  const flagged: AuditedDeposition[] = [];

  for (let page = 1; page <= maxPages; page += 1) {
    const raw = await client.listDepositions({ status: "published", page, size: 100 });
    const rows = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
    if (rows.length === 0) break;

    for (const row of rows) {
      totalScanned += 1;
      const meta =
        typeof row.metadata === "object" && row.metadata !== null
          ? (row.metadata as Record<string, unknown>)
          : {};
      const title = typeof meta.title === "string" ? meta.title : String(row.title ?? "");
      const description = typeof meta.description === "string" ? meta.description : "";

      const issues: string[] = [];
      if (hasRawLatex(title)) issues.push("title contains raw LaTeX");
      if (hasRawLatex(description)) issues.push("description contains raw LaTeX");
      if (issues.length === 0) continue;

      flagged.push({
        id: String(row.id ?? ""),
        doi: typeof row.doi === "string" ? row.doi : null,
        title,
        issues,
        proposedTitle: cleanLatexText(title, { html: false }).replace(/\n+/g, " "),
        proposedDescription: cleanLatexText(description, { html: true }),
      });
    }

    if (rows.length < 100) break;
  }

  return {
    target: sandbox ? "sandbox" : "production",
    totalScanned,
    flaggedCount: flagged.length,
    flagged,
  };
}

export interface UpdatePublishedMetadataArgs {
  depositionIds: string[];
  formatLatex?: boolean | undefined;
  title?: string | undefined;
  description?: string | undefined;
  dryRun?: boolean | undefined;
  sandbox?: boolean | undefined;
}

export interface UpdatePublishedMetadataResult {
  id: string;
  doi: string | null;
  status: "updated" | "unchanged" | "dry_run";
  title: string;
  before?: { title: string; description: string };
  after?: { title: string; description: string };
}

/**
 * Perform a metadata-only update (edit -> PUT -> publish, no new DOI) on one or more
 * published Zenodo depositions with built-in LaTeX sanitization and rate-limiting.
 */
export async function updatePublishedMetadata(
  args: UpdatePublishedMetadataArgs,
  options: ZenodoClientOptions = {},
): Promise<{
  target: ZenodoTarget;
  dryRun: boolean;
  results: UpdatePublishedMetadataResult[];
}> {
  if (args.depositionIds.length === 0) {
    throw new ToolError("depositionIds must contain at least one numeric deposition id");
  }
  if (args.depositionIds.length > 25) {
    throw new ToolError("depositionIds supports at most 25 depositions per call");
  }
  if (
    args.depositionIds.length > 1 &&
    (args.title !== undefined || args.description !== undefined)
  ) {
    throw new ToolError("title/description overrides can only be passed for a single depositionId");
  }

  const sandbox = args.sandbox ?? options.sandbox ?? false;
  const formatLatex = args.formatLatex ?? true;
  const dryRun = args.dryRun ?? false;
  const client = getClient({ ...options, sandbox });
  const results: UpdatePublishedMetadataResult[] = [];

  for (const rawId of args.depositionIds) {
    const id = assertDepositionId(rawId);
    const dep = (await client.getDeposition(id)) as Record<string, unknown>;
    const currentMeta =
      typeof dep.metadata === "object" && dep.metadata !== null
        ? ({ ...(dep.metadata as Record<string, unknown>) } as Record<string, unknown>)
        : {};
    const prevTitle = typeof currentMeta.title === "string" ? currentMeta.title : "";
    const prevDesc = typeof currentMeta.description === "string" ? currentMeta.description : "";

    let nextMeta: Record<string, unknown> = {
      ...currentMeta,
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.description !== undefined ? { description: args.description } : {}),
    };
    if (formatLatex) {
      nextMeta = sanitizeZenodoMetadata(nextMeta);
    }
    const nextTitle = typeof nextMeta.title === "string" ? nextMeta.title : "";
    const nextDesc = typeof nextMeta.description === "string" ? nextMeta.description : "";
    const doi = typeof dep.doi === "string" ? dep.doi : null;

    if (nextTitle === prevTitle && nextDesc === prevDesc) {
      results.push({ id, doi, status: "unchanged", title: prevTitle });
      continue;
    }

    if (dryRun) {
      results.push({
        id,
        doi,
        status: "dry_run",
        title: nextTitle,
        before: { title: prevTitle, description: prevDesc },
        after: { title: nextTitle, description: nextDesc },
      });
      continue;
    }

    // Published records must be unlocked via /actions/edit before PUT, then re-published.
    if (dep.submitted === true && dep.state !== "inprogress") {
      await client.editDeposition(id);
    }
    await client.updateDeposition(id, nextMeta, false);
    const published = (await client.publishDeposition(id)) as Record<string, unknown>;
    results.push({
      id,
      doi: typeof published?.doi === "string" ? published.doi : doi,
      status: "updated",
      title: nextTitle,
    });
  }

  return {
    target: sandbox ? "sandbox" : "production",
    dryRun,
    results,
  };
}

export function uploadZenodoFile(
  args: UploadZenodoFileArgs,
  options: ZenodoClientOptions = {},
): Promise<unknown> {
  return getClient({ ...options, sandbox: args.sandbox ?? options.sandbox }).uploadFile(args);
}

export function publishDeposition(
  depositionId: string,
  sandbox = false,
  options: ZenodoClientOptions = {},
): Promise<unknown> {
  return getClient({ ...options, sandbox }).publishDeposition(depositionId);
}

export function newVersionDeposition(
  depositionId: string,
  sandbox = false,
  options: ZenodoClientOptions = {},
): Promise<unknown> {
  return getClient({ ...options, sandbox }).newVersionDeposition(depositionId);
}
