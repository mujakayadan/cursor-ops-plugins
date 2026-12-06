# 0003. Hybrid MCP transport: shared `litemcp serve` read hub and per-harness stdio writes

## Status

Proposed

## Context

`tickit` exposes 18 provider plugins that wrap external CLIs and APIs (`gh`, `vercel`, `aws`, `doctl`, `m365`, `gog`, etc.) with `read`, `write`, and `privileged` tool tiers (`FR-03`, `NFR-03`). Running 18 read servers inside every open harness session wastes memory, whereas placing `write` and `privileged` tools onto an un-hooked shared HTTP port would let any local client holding the bearer token bypass per-harness `beforeMcp` approval prompts (`NFR-04`).

Historically, `cursor-ops-plugins` maintained its own `scripts/serve.ts` HTTP server alongside `litemcp serve` (`127.0.0.1:47821`), causing port conflicts and split documentation across harnesses.

## Decision

Use a single hybrid transport topology consolidated completely onto `litemcp`:

1. **Shared read hub via `litemcp serve`:** `tickit` exports one in-process hub handler module declared via `.litemcp/suite.json` `hub.entry`. `litemcp serve --config <tickit-dir>` mounts all 18 provider `read` tiers (`/mcp/<provider>`) in one loopback HTTP process on `127.0.0.1:47821` protected by `Host`/`Origin` guards and `timingSafeEqual` Bearer auth (`~/.ops/serve.token`).
2. **Per-harness stdio bridges where needed:** Harnesses without native `${env:OPS_MCP_TOKEN}` HTTP header interpolation (e.g., Antigravity) connect to `127.0.0.1:47821/mcp/<provider>` through `litemcp mcp-proxy --autostart`, which transparently starts `litemcp serve` on demand (`T-006`). Harnesses supporting env HTTP headers connect directly.
3. **Per-harness stdio writes:** Every `ops-<provider>-write` server remains a local `stdio` process (`node ${PLUGIN_ROOT}/lib/core/run-mcp.ts --tier write`), keeping `write` and `privileged` mutations strictly behind the active harness's `beforeMcp` user approval prompt and redacted JSONL audit trail.
4. **Remove standalone suite HTTP server:** Delete `scripts/serve.ts` and `packages/core/suite.ts` Cursor-specific loader logic (`T-007`).

## Alternatives considered

| Option | Pros | Cons | Why not |
| --- | --- | --- | --- |
| Keep standalone `scripts/serve.ts` inside `tickit` | Zero changes to `litemcp serve` | Collides with `litemcp serve` on port `47821` and duplicates HTTP auth/health code | Rejected per full consolidation onto `litemcp` |
| Serve both `read` and `write` tiers via HTTP hub | Fewer idle stdio processes per harness | Weakens security isolation—loopback HTTP clients could bypass harness `beforeMcp` interactive confirmation | Breaks least-privilege trust boundary (`NFR-04`) |
| Run every `read` provider via stdio per harness | Zero daemon lifecycle | Spawns `18 * harnesses` persistent Node.js processes | High idle RAM overhead and duplicated read sessions |

## Consequences

- Easier: One HTTP server (`litemcp serve`) across Cursor, Antigravity, Claude Code, Codex, Gemini CLI, OpenCode, and Copilot (`T-006`, `T-007`).
- Harder: Harnesses that bypass hooks (Codex, OpenCode, Copilot) must rely on explicit user approval in their native MCP client UX when calling stdio `write` tools (`ADR-0004`).
