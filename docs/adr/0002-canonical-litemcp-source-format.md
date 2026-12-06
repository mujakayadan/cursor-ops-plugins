# 0002. Canonical `.litemcp/` plugin source format with zero legacy compatibility

## Status

Accepted

## Context

`tickit` (renamed from `cursor-ops-plugins`) shifted from a Cursor-only marketplace to a multi-harness toolkit targeting **Cursor**, **Antigravity**, **Claude Code**, **Codex**, **Gemini CLI**, **OpenCode**, and **Copilot** (`FR-01`, `FR-02`). Previously, source plugins used `.cursor-plugin/` manifests, `${CURSOR_PLUGIN_ROOT}` placeholders, `.mdc` rules, and Cursor-only hook schemas (`beforeShellExecution`), plus Cursor-specific `workspaceOpen` copying in `packages/core/suite.ts`. Maintaining Cursor dialects inside the source tree forces every contributor and non-Cursor adapter to reason about one vendor's schema first.

Because the repository's clean-code standard forbids internal backward compatibility shims and there is no external downstream consumer base requiring `.cursor-plugin/` source compatibility, the suite can adopt a single canonical on-disk layout cleanly.

## Decision

Author every plugin in `tickit` strictly in `litemcp`'s on-disk canonical format (`litemcp` ADR-0006), deleting all `.cursor-plugin/` source manifests and Cursor-only `workspaceOpen` installers:

1. **Suite root manifest:** `.litemcp/suite.json` lists `name: "tickit"`, suite version matching `package.json`, all 24 plugin paths, and `hub.entry` pointing to the consolidated read-tier router.
2. **Plugin manifests:** `plugins/<name>/.litemcp/plugin.json` replaces `.cursor-plugin/plugin.json`.
3. **Harness-neutral `mcp.json`:** References `${PLUGIN_ROOT}` and `${env:OPS_MCP_TOKEN}` (never `${CURSOR_PLUGIN_ROOT}` or plaintext credentials).
4. **Canonical hooks & rules:** `hooks/hooks.json` uses `CanonicalHookEvent` names (`sessionStart`, `beforePrompt`, `beforeShell`, `beforeMcp`, `afterShell`, `afterMcp`, `stop`), hook scripts read `CanonicalHookInput` and emit `CanonicalHookResult`, and rules live in `rules/*.md` with canonical `trigger` / `globs` frontmatter.
5. **Universal compilation:** `litemcp compile <suite-dir> --to <harness> --out <dir>` generates every target harness's native directory tree—including `--to cursor`—without modifying `tickit` source files.

## Alternatives considered

| Option | Pros | Cons | Why not |
| --- | --- | --- | --- |
| Keep `.cursor-plugin/` as source format and compile only for non-Cursor harnesses | Cursor loads checkout uncompiled | Retains Cursor event names, `.mdc` files, `${CURSOR_PLUGIN_ROOT}`, and dual Cursor/litemcp loaders | Violates canonical-by-default positioning and keeps overlapping installers |
| Support both `.litemcp/` and `.cursor-plugin/` side-by-side in `tickit` | Gradual migration | Duplicates validation, doubles files per plugin, violates no-legacy rule | Explicit backward-compatibility anti-pattern |

## Consequences

- Easier: One uniform schema across all 24 plugins; symmetrical compilation workflow across all 7 coding harnesses (`T-001`–`T-005`).
- Harder: Cursor users run `litemcp compile ... --to cursor` on setup/update rather than pointing Cursor directly at raw checkout links (`T-006`, `T-011`).
