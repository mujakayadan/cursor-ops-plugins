import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "vitest";
import {
  deepMerge,
  loadConfig,
  sessionMonitorDir,
  transcriptRootDir,
} from "../packages/core/config.ts";
import {
  readAntigravityContextTokens,
  SESSION_MARKER,
  sanitizeConversationId,
  sessionMonitorBeforePrompt,
  sessionMonitorStop,
} from "../packages/core/session-monitor.ts";
import type { CanonicalHookInput, CanonicalHookResult, Config } from "../packages/core/types.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORE_GUARD = join(REPO_ROOT, "plugins", "ops-core", "hooks", "core-guard.ts");

let dir: string;
let brainDir: string;
let stateDir: string;
let cfg: Config;

const turn = (extra: Partial<CanonicalHookInput> = {}): CanonicalHookInput => ({
  harness: "antigravity",
  event: "beforePrompt",
  conversationId: "conv-1",
  ...extra,
});

function writeTranscript(conversationId: string, lines: string[]): string {
  const path = join(brainDir, conversationId, ".system_generated", "logs", "transcript.jsonl");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join("\n"));
  return path;
}

function plannerLine(inputTokens: number, cacheReadTokens?: number): string {
  const entry: Record<string, unknown> = {
    type: "PLANNER_RESPONSE",
    input_tokens: inputTokens,
  };
  if (cacheReadTokens !== undefined) entry.cache_read_tokens = cacheReadTokens;
  return JSON.stringify(entry);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ops-session-monitor-"));
  brainDir = join(dir, "brain");
  stateDir = join(dir, "state");
  process.env.OPS_HOME = dir;
  process.env.OPS_SESSION_MONITOR_DIR = stateDir;
  process.env.OPS_ANTIGRAVITY_BRAIN_DIR = brainDir;
  delete process.env.OPS_SESSION_LIMIT;
  cfg = loadConfig({ reload: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.OPS_HOME;
  delete process.env.OPS_SESSION_MONITOR_DIR;
  delete process.env.OPS_ANTIGRAVITY_BRAIN_DIR;
  delete process.env.OPS_SESSION_LIMIT;
  delete process.env.OPS_CONFIG;
});

describe("session-monitor config & path helpers", () => {
  it("provides default token monitor thresholds and env-overridable directories", () => {
    assert.deepEqual(cfg.session.tokenMonitor, {
      enabled: true,
      warningTokens: 200000,
      handoffTokens: 320000,
    });
    assert.equal(sessionMonitorDir(), stateDir);
    assert.equal(transcriptRootDir(), brainDir);
  });

  it("rejects path traversal and sanitizes conversation IDs", () => {
    assert.equal(sanitizeConversationId("conv-123_abc"), "conv-123_abc");
    assert.equal(sanitizeConversationId("conv:1"), "conv_1");
    assert.equal(sanitizeConversationId("../secret"), null);
    assert.equal(sanitizeConversationId("a/b"), null);
    assert.equal(sanitizeConversationId(".."), null);
    assert.equal(sanitizeConversationId(""), null);
  });
});

describe("readAntigravityContextTokens", () => {
  it("sums input_tokens and cache_read_tokens from the latest PLANNER_RESPONSE", () => {
    writeTranscript("conv-1", [
      plannerLine(50000, 10000),
      JSON.stringify({ type: "GENERIC", content: "tool output" }),
      plannerLine(180000, 45000),
      JSON.stringify({ type: "GENERIC", content: "later generic" }),
    ]);
    assert.equal(readAntigravityContextTokens("conv-1", brainDir), 225000);
  });

  it("handles transcripts with only input_tokens or only cache_read_tokens", () => {
    writeTranscript("conv-input", [plannerLine(205000)]);
    assert.equal(readAntigravityContextTokens("conv-input", brainDir), 205000);

    writeTranscript("conv-cache", [
      JSON.stringify({ type: "PLANNER_RESPONSE", cache_read_tokens: 210000 }),
    ]);
    assert.equal(readAntigravityContextTokens("conv-cache", brainDir), 210000);
  });

  it("reads only the ~32 KB tail of large transcripts", () => {
    const oldPlanner = plannerLine(50000, 0);
    const filler = JSON.stringify({ type: "GENERIC", content: "x".repeat(4000) });
    const latestPlanner = plannerLine(210000, 30000);
    // Exceed 32 KB between oldPlanner and latestPlanner.
    const lines = [oldPlanner, ...Array.from({ length: 12 }, () => filler), latestPlanner];
    writeTranscript("conv-big", lines);

    assert.equal(readAntigravityContextTokens("conv-big", brainDir), 240000);
  });

  it("ignores a truncated boundary line at the start of the 32 KB tail", () => {
    // Total size > 40 KB: `straddlingLine` occupies bytes 0..~16 KB, so the 32 KB
    // tail offset (~8 KB) lands strictly inside `straddlingLine`, which must be
    // discarded in favor of `earlierInTail` (130000).
    const straddlingLine = JSON.stringify({
      type: "PLANNER_RESPONSE",
      input_tokens: 888000,
      pad: "q".repeat(16000),
    });
    const earlierInTail = plannerLine(120000, 10000);
    const tailPadding = Array.from({ length: 6 }, () =>
      JSON.stringify({ type: "GENERIC", content: "a".repeat(4000) }),
    );
    writeTranscript("conv-boundary", [straddlingLine, earlierInTail, ...tailPadding]);
    assert.equal(readAntigravityContextTokens("conv-boundary", brainDir), 130000);
  });

  it("returns null when a boundary line spans more than 32 KB with no newline in tail", () => {
    const hugeSingleLine = JSON.stringify({
      type: "PLANNER_RESPONSE",
      input_tokens: 250000,
      payload: "x".repeat(40000),
    });
    writeTranscript("conv-huge-line", [plannerLine(100000, 0), hugeSingleLine]);
    assert.equal(readAntigravityContextTokens("conv-huge-line", brainDir), null);
  });

  it("skips trailing corrupt or partial JSON lines and falls back gracefully", () => {
    writeTranscript("conv-corrupt-tail", [
      plannerLine(190000, 15000),
      '{"type":"PLANNER_RESPONSE","input_tokens":',
    ]);
    assert.equal(readAntigravityContextTokens("conv-corrupt-tail", brainDir), 205000);

    writeTranscript("conv-all-corrupt", ["not json", "{bad"]);
    assert.equal(readAntigravityContextTokens("conv-all-corrupt", brainDir), null);

    writeTranscript("conv-empty", []);
    assert.equal(readAntigravityContextTokens("conv-empty", brainDir), null);

    assert.equal(readAntigravityContextTokens("conv-missing", brainDir), null);
  });
});

describe("sessionMonitorBeforePrompt & sessionMonitorStop", () => {
  it("injects a one-time warning when contextTokens reaches warningTokens", () => {
    writeTranscript("conv-1", [plannerLine(160000, 55000)]);

    const first = sessionMonitorBeforePrompt(turn({ prompt: "implement feature" }), cfg);
    assert.equal(
      first.additionalContext,
      `${SESSION_MARKER} Context is at ~215k tokens (warning threshold 200k). Wrap up the current milestone cleanly and suggest \`/compact\` or a fresh session handoff.`,
    );

    // Subsequent user turn in the same session does not re-warn.
    assert.deepEqual(sessionMonitorStop(turn({ event: "stop", status: "completed" }), cfg), {});
    const second = sessionMonitorBeforePrompt(turn({ prompt: "next question" }), cfg);
    assert.deepEqual(second, {});
  });

  it("dedupes repeated Antigravity PreInvocation mid-turn prompts", () => {
    writeTranscript("conv-1", [plannerLine(100000, 0)]);
    // Turn 1 starts below warningTokens.
    assert.deepEqual(
      sessionMonitorBeforePrompt(turn({ prompt: "run checks", loopCount: 0 }), cfg),
      {},
    );

    // Mid-turn tool step crosses warningTokens while repeating lastUserInput at loopCount 0.
    writeTranscript("conv-1", [plannerLine(220000, 0)]);
    assert.deepEqual(
      sessionMonitorBeforePrompt(turn({ prompt: "run checks", loopCount: 0 }), cfg),
      {},
    );
    // Stop retry at loopCount 1 is also mid-turn.
    assert.deepEqual(
      sessionMonitorBeforePrompt(turn({ prompt: "run checks", loopCount: 1 }), cfg),
      {},
    );

    // Turn finishes, then next user turn (even with identical text) warns once.
    assert.deepEqual(sessionMonitorStop(turn({ event: "stop", status: "completed" }), cfg), {});
    const nextTurn = sessionMonitorBeforePrompt(turn({ prompt: "run checks", loopCount: 0 }), cfg);
    assert.ok(nextTurn.additionalContext?.startsWith(SESSION_MARKER));
  });

  it("triggers one-shot stop handoff at handoffTokens and never loops", () => {
    writeTranscript("conv-1", [plannerLine(250000, 85000)]);
    sessionMonitorBeforePrompt(turn({ prompt: "finish PR" }), cfg);

    const firstStop = sessionMonitorStop(turn({ event: "stop", status: "completed" }), cfg);
    assert.equal(
      firstStop.followupMessage,
      `${SESSION_MARKER} Session context reached ~335k tokens (limit 320k). Save lasting facts to \`ops-memory\`, write a concise handoff summary (goal, branch/PR/open steps), and offer \`/compact\` or a fresh session (or \`CreateConversation\` via the \`conversations\` skill) before stopping.`,
    );

    // Follow-up turn fires beforePrompt with [ops-session] ... then stop.
    assert.deepEqual(
      sessionMonitorBeforePrompt(turn({ prompt: firstStop.followupMessage, loopCount: 0 }), cfg),
      {},
    );
    assert.deepEqual(
      sessionMonitorStop(turn({ event: "stop", status: "completed", loopCount: 1 }), cfg),
      {},
    );

    // Later user turn in the same session still stays capped at 1 handoff follow-up.
    assert.deepEqual(sessionMonitorBeforePrompt(turn({ prompt: "another task" }), cfg), {});
    assert.deepEqual(sessionMonitorStop(turn({ event: "stop", status: "completed" }), cfg), {});
  });

  it("skips stop follow-up when continuationActive, aborted, errored, or after system follow-up", () => {
    writeTranscript("conv-1", [plannerLine(340000, 0)]);

    assert.deepEqual(
      sessionMonitorStop(
        turn({ event: "stop", status: "completed", continuationActive: true }),
        cfg,
      ),
      {},
    );
    assert.deepEqual(sessionMonitorStop(turn({ event: "stop", status: "aborted" }), cfg), {});
    assert.deepEqual(
      sessionMonitorStop(turn({ event: "stop", status: "completed", error: "boom" }), cfg),
      {},
    );

    // System prompts ([ops-memory], [ops-review], [ops-session]) do not warn or handoff.
    for (const prefix of ["[ops-memory] Harvest", "[ops-review] Review", "[ops-session] Handoff"]) {
      const convId = `sys-${prefix.slice(1, 5)}`;
      writeTranscript(convId, [plannerLine(350000, 0)]);
      assert.deepEqual(
        sessionMonitorBeforePrompt(turn({ conversationId: convId, prompt: prefix }), cfg),
        {},
      );
      assert.deepEqual(
        sessionMonitorStop(
          turn({ conversationId: convId, event: "stop", status: "completed" }),
          cfg,
        ),
        {},
      );
    }
  });

  it("honors OPS_SESSION_LIMIT kill switch and disabled config", () => {
    writeTranscript("conv-1", [plannerLine(350000, 0)]);

    for (const val of ["off", "0", "false"]) {
      process.env.OPS_SESSION_LIMIT = val;
      assert.deepEqual(sessionMonitorBeforePrompt(turn({ prompt: "hi" }), cfg), {});
      assert.deepEqual(sessionMonitorStop(turn({ event: "stop", status: "completed" }), cfg), {});
    }
    delete process.env.OPS_SESSION_LIMIT;

    const disabledCfg = deepMerge(cfg, { session: { tokenMonitor: { enabled: false } } });
    assert.deepEqual(sessionMonitorBeforePrompt(turn({ prompt: "hi" }), disabledCfg), {});
    assert.deepEqual(
      sessionMonitorStop(turn({ event: "stop", status: "completed" }), disabledCfg),
      {},
    );
  });

  it("ignores non-antigravity harnesses and missing conversationId", () => {
    writeTranscript("conv-1", [plannerLine(350000, 0)]);
    assert.deepEqual(
      sessionMonitorBeforePrompt(turn({ harness: "canonical", prompt: "hi" }), cfg),
      {},
    );
    assert.deepEqual(
      sessionMonitorStop(turn({ harness: "cursor", event: "stop", status: "completed" }), cfg),
      {},
    );
    assert.deepEqual(
      sessionMonitorBeforePrompt(
        { harness: "antigravity", event: "beforePrompt", prompt: "hi" },
        cfg,
      ),
      {},
    );
  });

  it("prunes monitor state files older than 7 days", () => {
    mkdirSync(stateDir, { recursive: true });
    const stale = join(stateDir, "stale-conv.jsonl");
    writeFileSync(stale, '{"t":"done","at":0}\n');
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    utimesSync(stale, eightDaysAgo, eightDaysAgo);

    writeTranscript("conv-1", [plannerLine(1000, 0)]);
    sessionMonitorBeforePrompt(turn({ prompt: "fresh" }), cfg);

    assert.equal(existsSync(stale), false);
  });
});

describe("core-guard hook wiring", () => {
  function runCoreGuard(
    event: "beforePrompt" | "stop",
    input: Record<string, unknown>,
  ): CanonicalHookResult {
    const cfgPath = join(dir, "config.json");
    writeFileSync(cfgPath, JSON.stringify({ audit: { enabled: false } }));
    const res = spawnSync("node", [CORE_GUARD, event], {
      cwd: REPO_ROOT,
      input: JSON.stringify(input),
      env: {
        ...process.env,
        OPS_CONFIG: cfgPath,
        OPS_HOME: dir,
        OPS_SESSION_MONITOR_DIR: stateDir,
        OPS_ANTIGRAVITY_BRAIN_DIR: brainDir,
      },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout) as CanonicalHookResult;
  }

  it("gives prompt secret denial precedence over warningTokens injection", () => {
    writeTranscript("conv-guard", [plannerLine(250000, 0)]);
    const denied = runCoreGuard("beforePrompt", {
      harness: "antigravity",
      conversationId: "conv-guard",
      prompt: "deploy with AKIAIOSFODNN7EXAMPLE",
    });
    assert.equal(denied.decision, "deny");
    assert.equal(denied.continue, false);
    assert.equal(denied.additionalContext, undefined);

    const allowed = runCoreGuard("beforePrompt", {
      harness: "antigravity",
      conversationId: "conv-guard",
      prompt: "deploy to staging",
    });
    assert.equal(allowed.continue, true);
    assert.ok(allowed.additionalContext?.startsWith(SESSION_MARKER));
  });

  it("emits one-shot stop handoff through core-guard", () => {
    writeTranscript("conv-stop", [plannerLine(330000, 0)]);
    const first = runCoreGuard("stop", {
      harness: "antigravity",
      conversationId: "conv-stop",
      status: "completed",
    });
    assert.ok(first.followupMessage?.startsWith(SESSION_MARKER));

    const second = runCoreGuard("stop", {
      harness: "antigravity",
      conversationId: "conv-stop",
      status: "completed",
    });
    assert.deepEqual(second, {});
  });
});
