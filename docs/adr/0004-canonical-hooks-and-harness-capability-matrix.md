# 0004. Canonical hook enforcement and graceful degradation across non-hook harnesses

## Status

Proposed

## Context

`tickit` provides fail-closed guardrails (`ops-core` secret scanning, shell rules, third-party MCP policy), turn-end code/doc/perf/security reviewers (`ops-security`, `ops-performance`, `ops-standards`, `ops-docs`), and cross-session memory injection (`ops-memory`). Across the 7 coding harnesses `litemcp` targets, runtime lifecycle support differs (`FR-04`, `NFR-02`):

- **Hook-enforcing harnesses:** Cursor, Antigravity, Claude Code, and Gemini CLI execute lifecycle hooks (`beforePrompt`, `beforeShell`, `beforeMcp`, `afterShell`, `afterMcp`, `stop`) before/after tool calls and turns.
- **Instruction-and-MCP harnesses:** Codex, OpenCode, and Copilot expose MCP servers, skills, and project instruction files (`AGENTS.md`, `copilot-instructions.md`) but have no shell/MCP interception hook runtime.

## Decision

Author all `tickit` hooks natively to the `litemcp` canonical JSON contract (`CanonicalHookInput` / `CanonicalHookResult`) and publish an explicit, verifiable per-harness capability matrix:

1. **Full-enforcement mode (`cursor`, `antigravity`, `claude-code`, `gemini-cli`):** `litemcp compile --multiplex` compiles canonical hooks into each harness's native hook format routed through `litemcp dispatch`. `failClosed: true` guards abort dangerous commands/MCP args before execution, and `stop` hooks trigger focused review passes on modified diffs.
2. **Guided mode (`codex`, `opencode`, `copilot`):** `litemcp compile` emits MCP configs, skills, and merged instruction rules cleanly while emitting clear compile-time warnings that `ops-core` guardrail interception and automatic turn-end review hooks are unsupported on those harnesses. Users rely on the harness's built-in tool approval prompts plus server-side input/scope validation inside `lib/core/mcp-server.ts` and `provider.ts`.

## Alternatives considered

| Option | Pros | Cons | Why not |
| --- | --- | --- | --- |
| Support only Cursor / Antigravity / Claude Code | 100% uniform hook semantics | Cuts off Codex, OpenCode, Gemini CLI, and Copilot users from `tickit` skills, Copier scaffolders, and MCP providers | Unnecessarily restricts toolkit reach |
| Hide missing hook enforcement on Codex/OpenCode/Copilot | Simpler docs | Creates a false sense of security that shell secret/git guardrails are active when they aren't | Dangerous security surprise (`NFR-02`) |

## Consequences

- Easier: Hook code (`plugins/ops-core/hooks/*.ts`, `plugins/ops-*/`) drops Cursor-specific payload adapters (`T-004`), and users know exact protection guarantees per harness (`T-011`).
- Harder: Server-side validation inside `provider.ts` and `mcp-server.ts` remains mandatory defense-in-depth because client hooks cannot be assumed on every harness (`T-009`).
