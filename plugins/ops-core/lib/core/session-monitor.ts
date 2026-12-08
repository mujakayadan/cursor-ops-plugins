// GENERATED from packages/core/session-monitor.ts by scripts/sync-core.ts. Edit the source, then run `pnpm run sync`.
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { loadConfig, sessionMonitorDir, transcriptRootDir } from "./config.ts";
import { hashPrompt, isMidTurnPrompt } from "./hook-runtime.ts";
import type { CanonicalHookInput, CanonicalHookResult, Config } from "./types.ts";

/** Prefix of every session token monitor prompt or context injection. */
export const SESSION_MARKER = "[ops-session]";

const MEMORY_MARKER = "[ops-memory]";
const REVIEW_MARKER = "[ops-review]";
const TAIL_BYTES = 32 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

interface PromptEvent {
  t: "prompt";
  at: number;
  /** True when the prompt is an ops-session, ops-memory, or ops-review follow-up. */
  system: boolean;
  promptHash?: string;
}

interface WarnedEvent {
  t: "warned";
  at: number;
  tokens: number;
}

interface HandoffEvent {
  t: "handoff";
  at: number;
  tokens: number;
}

interface DoneEvent {
  t: "done";
  at: number;
}

type MonitorEvent = PromptEvent | WarnedEvent | HandoffEvent | DoneEvent;

/** Sanitize a conversation identifier into a safe single path segment. */
export function sanitizeConversationId(conversationId: string | undefined): string | null {
  const raw = conversationId?.trim();
  if (!raw || raw === "." || raw === ".." || raw.includes("..") || /[/\\]/.test(raw)) {
    return null;
  }
  const cleaned = raw.replace(/[^\w.-]/g, "_");
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : null;
}

function logPath(conversationId: string): string {
  return join(sessionMonitorDir(), `${conversationId}.jsonl`);
}

function append(conversationId: string, event: MonitorEvent): void {
  mkdirSync(sessionMonitorDir(), { recursive: true });
  appendFileSync(logPath(conversationId), `${JSON.stringify(event)}\n`);
}

function readEvents(conversationId: string): MonitorEvent[] {
  const path = logPath(conversationId);
  if (!existsSync(path)) return [];
  const events: MonitorEvent[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line) as MonitorEvent);
    } catch {
      // Torn concurrent append; keep the rest.
    }
  }
  return events;
}

function pruneOldLogs(now: number): void {
  const dir = sessionMonitorDir();
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs > RETENTION_MS) rmSync(path, { force: true });
    } catch {
      // Another hook removed it first.
    }
  }
}

function markTurnDone(conversationId: string, events: readonly MonitorEvent[]): void {
  if (events.length === 0 || events.at(-1)?.t === "done") return;
  append(conversationId, { t: "done", at: Date.now() });
}

function isSystemPrompt(prompt: string | undefined): boolean {
  const text = (prompt ?? "").trimStart();
  return (
    text.startsWith(SESSION_MARKER) ||
    text.startsWith(MEMORY_MARKER) ||
    text.startsWith(REVIEW_MARKER)
  );
}

/** True when session token monitoring is enabled via env kill switch and config. */
export function sessionMonitorEnabled(cfg: Config = loadConfig()): boolean {
  const env = process.env.OPS_SESSION_LIMIT?.toLowerCase();
  if (env === "0" || env === "off" || env === "false") return false;
  return cfg.session.tokenMonitor.enabled !== false;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Read the latest Antigravity `PLANNER_RESPONSE` context token count using a bounded
 * O(1) tail read (~32 KB) of `<brainDir>/<conversationId>/.system_generated/logs/transcript.jsonl`.
 */
export function readAntigravityContextTokens(
  conversationId: string,
  brainDir: string = transcriptRootDir(),
): number | null {
  const safeId = sanitizeConversationId(conversationId);
  if (!safeId) return null;
  const transcriptPath = join(brainDir, safeId, ".system_generated", "logs", "transcript.jsonl");

  let fd: number;
  try {
    fd = openSync(transcriptPath, "r");
  } catch {
    return null;
  }

  try {
    const { size } = fstatSync(fd);
    if (size <= 0) return null;
    const toRead = Math.min(size, TAIL_BYTES);
    const offset = size - toRead;
    const buf = Buffer.allocUnsafe(toRead);
    let totalRead = 0;
    while (totalRead < toRead) {
      const n = readSync(fd, buf, totalRead, toRead - totalRead, offset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    if (totalRead === 0) return null;

    let tail = buf.toString("utf8", 0, totalRead);
    // When reading from a mid-file byte offset, drop the incomplete leading fragment so
    // only complete JSONL lines (on clean UTF-8 boundaries) are parsed.
    if (offset > 0) {
      const firstNewline = tail.indexOf("\n");
      if (firstNewline < 0) return null;
      tail = tail.slice(firstNewline + 1);
    }

    const lines = tail.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim();
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;
      const entry = parsed as Record<string, unknown>;
      if (entry.type !== "PLANNER_RESPONSE") continue;
      const inputTokens = finiteNonNegative(entry.input_tokens);
      const cacheReadTokens = finiteNonNegative(entry.cache_read_tokens);
      if (inputTokens === null && cacheReadTokens === null) continue;
      return (inputTokens ?? 0) + (cacheReadTokens ?? 0);
    }
    return null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function formatK(tokens: number): string {
  return `${Math.round(tokens / 1000)}k`;
}

function formatWarningMessage(contextTokens: number, warningTokens: number): string {
  return `${SESSION_MARKER} Context is at ~${formatK(contextTokens)} tokens (warning threshold ${formatK(warningTokens)}). Wrap up the current milestone cleanly and suggest \`/compact\` or a fresh session handoff.`;
}

function formatHandoffMessage(contextTokens: number, handoffTokens: number): string {
  return `${SESSION_MARKER} Session context reached ~${formatK(contextTokens)} tokens (limit ${formatK(handoffTokens)}). Save lasting facts to \`ops-memory\`, write a concise handoff summary (goal, branch/PR/open steps), and offer \`/compact\` or a fresh session (or \`CreateConversation\` via the \`conversations\` skill) before stopping.`;
}

/**
 * Record turn start and inject a one-time warning context when an Antigravity session
 * crosses `cfg.session.tokenMonitor.warningTokens`.
 */
export function sessionMonitorBeforePrompt(
  payload: CanonicalHookInput,
  cfg: Config = loadConfig(),
): CanonicalHookResult {
  if (payload.harness !== "antigravity" || !sessionMonitorEnabled(cfg)) return {};
  const safeId = sanitizeConversationId(payload.conversationId);
  if (!safeId) return {};

  const now = Date.now();
  pruneOldLogs(now);
  const system = isSystemPrompt(payload.prompt);
  const events = readEvents(safeId);
  if (isMidTurnPrompt(events, payload, system)) return {};

  append(safeId, { t: "prompt", at: now, system, promptHash: hashPrompt(payload.prompt) });
  if (system || events.some((e) => e.t === "warned" || e.t === "handoff")) return {};

  const contextTokens = readAntigravityContextTokens(safeId);
  if (contextTokens === null) return {};

  const { warningTokens } = cfg.session.tokenMonitor;
  if (warningTokens > 0 && contextTokens >= warningTokens) {
    append(safeId, { t: "warned", at: now, tokens: contextTokens });
    return { additionalContext: formatWarningMessage(contextTokens, warningTokens) };
  }
  return {};
}

/**
 * Request at most one soft handoff follow-up per Antigravity conversation when context
 * tokens reach `cfg.session.tokenMonitor.handoffTokens`.
 */
export function sessionMonitorStop(
  payload: CanonicalHookInput,
  cfg: Config = loadConfig(),
): CanonicalHookResult {
  if (payload.harness !== "antigravity" || !sessionMonitorEnabled(cfg)) return {};
  const safeId = sanitizeConversationId(payload.conversationId);
  if (!safeId) return {};
  if (
    (payload.status !== undefined && payload.status !== "completed") ||
    payload.error ||
    payload.continuationActive
  ) {
    return {};
  }

  const events = readEvents(safeId);
  if (events.some((e) => e.t === "handoff")) {
    markTurnDone(safeId, events);
    return {};
  }

  const lastPrompt = events.findLast((e) => e.t === "prompt");
  if (lastPrompt?.system || isSystemPrompt(payload.prompt)) {
    markTurnDone(safeId, events);
    return {};
  }

  const contextTokens = readAntigravityContextTokens(safeId);
  const { handoffTokens } = cfg.session.tokenMonitor;
  if (contextTokens !== null && handoffTokens > 0 && contextTokens >= handoffTokens) {
    append(safeId, { t: "handoff", at: Date.now(), tokens: contextTokens });
    return { followupMessage: formatHandoffMessage(contextTokens, handoffTokens) };
  }

  markTurnDone(safeId, events);
  return {};
}
