# tickit delivery plan

## Milestones

| ID | Milestone | Exit criteria | Target date (YYYY-MM-DD) |
| --- | --- | --- | --- |
| M1 | Canonical `.litemcp/` plugin & hook migration | All 24 plugins converted to `.litemcp/plugin.json` + `.litemcp/suite.json`, `${PLUGIN_ROOT}` MCP configs, canonical hooks, and `.md` rules with `.cursor-plugin/` deleted | 2026-12-13 |
| M2 | Unified `litemcp` runtime consolidation | `scripts/hub.ts` mounts 18 read handlers inside `litemcp serve`; standalone `scripts/serve.ts` and Cursor `workspaceOpen` copying removed; `pnpm run ci` passes | 2026-12-15 |
| M3 | Rebrand to `tickit`, brand assets, & Copier sync | Repo/package/Copier defaults updated to `mujakayadan/tickit`, `tickit-logo.svg` embedded, multi-harness `README.md` matrix shipped, templates pass CI | 2026-12-17 |
| M4 | Cross-harness verification & release cut | `litemcp compile` verified across all 7 harnesses, workstation Antigravity & Cursor bundles healthy (`litemcp doctor`), ADRs Accepted, `v2.0.0` promoted | 2026-12-19 |

```mermaid
gantt
  title tickit Canonical Refactor Delivery Plan
  dateFormat YYYY-MM-DD
  section M1 Canonical Source
  E-01 Canonical manifests, hooks & rules :e01, 2026-12-10, 4d
  section M2 Runtime Consolidation
  E-02 litemcp hub module & loader removal :e02, 2026-12-13, 3d
  section M3 Rebrand & Multi-Harness Docs
  E-03 Rebrand, Copier templates & README :e03, 2026-12-15, 3d
  section M4 Cross-Harness Verification
  E-04 End-to-end harness verify & release :e04, 2026-12-17, 2d
```

## Definition of done

Every task is done when all of these hold, in addition to its own acceptance criteria:

- [ ] Changes land on `dev` through a reviewed PR (`<user>/<type>/<name>`) with zero backward-compatibility shims or legacy `.cursor-plugin/` leftovers.
- [ ] `pnpm run ci` (`biome ci`, `tsc`, `sync-core --check`, `sync-standards --check`, `validate.ts`, `vitest run`, `evals`) passes on both Ubuntu and Windows.
- [ ] Zero third-party runtime dependencies inside `packages/core/` or `plugins/`.
- [ ] No personal paths, usernames, tokens, or secrets appear in source files, compiled manifests, tests, or docs.
- [ ] `ARCHITECTURE.md`, `docs/runbook.md`, affected ADRs, and `README.md` match current code state.

## E-01 Canonical manifests, hooks, and rules

Replace Cursor-coupled plugin definitions with `.litemcp/` canonical source files across all 24 plugins once `litemcp` `M5` lands (`litemcp` T-013, T-014).

### T-001 Upgrade `litemcp` prerequisite & scaffold `.litemcp/suite.json`

- **Issue:** #154
- **Milestone:** M1
- **Depends on:** none
- **Traces:** FR-01, NFR-05, ARCHITECTURE.md §1 Context and scope, ADR-0002
- **Estimate:** 4h

Wait for `litemcp` `M5`–`M6` (`T-013`–`T-016`) release. Create root `.litemcp/suite.json` declaring `name: "tickit"`, suite version, all 24 plugin paths, and `hub: { entry: "./scripts/hub.ts" }`. Add schema definitions for canonical suite validation in `scripts/validate.ts`.

**Acceptance criteria**

- [x] `.litemcp/suite.json` registers all 24 plugins cleanly and matches `package.json` version.
- [x] `litemcp inspect .` discovers every plugin with zero errors.

### T-002 Migrate all 24 plugin manifests to `.litemcp/plugin.json` & remove `.cursor-plugin/`

- **Issue:** #155
- **Milestone:** M1
- **Depends on:** T-001
- **Traces:** FR-01, ARCHITECTURE.md §5 Containers, ADR-0002
- **Estimate:** 1d

Convert every `plugins/<name>/.cursor-plugin/plugin.json` into `plugins/<name>/.litemcp/plugin.json`, update `scripts/new-plugin.ts` scaffolding templates to generate `.litemcp/plugin.json`, update `scripts/lib.ts` + `scripts/validate.ts` + tests to read `.litemcp/` exclusively, and delete all `.cursor-plugin/` directories repository-wide.

**Acceptance criteria**

- [x] Zero `.cursor-plugin/` files remain anywhere in the repository.
- [x] `node scripts/validate.ts` validates all 24 `.litemcp/plugin.json` manifests cleanly.

### T-003 Migrate all 19 `mcp.json` configs to canonical `${PLUGIN_ROOT}` and `litemcp` hub URLs

- **Issue:** #156
- **Milestone:** M1
- **Depends on:** T-002
- **Traces:** FR-01, FR-03, ARCHITECTURE.md §9 Interfaces, ADR-0002, ADR-0003
- **Estimate:** 4h

Update every `plugins/*/mcp.json` (`18` provider plugins + `ops-rea`) to replace `${CURSOR_PLUGIN_ROOT}` with canonical `${PLUGIN_ROOT}` and point `ops-<p>-read` entries cleanly at `http://127.0.0.1:47821/mcp/<provider>` with `Authorization: Bearer ${env:OPS_MCP_TOKEN}`.

**Acceptance criteria**

- [x] Zero occurrences of `CURSOR_PLUGIN_ROOT` remain in source manifests, scripts, or tests.
- [x] `litemcp compile . --to antigravity --stdio-env-proxy` rewrites all 18 read servers to `litemcp mcp-proxy` with zero `variables` prompts.

### T-004 Migrate all plugin hooks and `packages/core/run-guard.ts` to canonical contract

- **Issue:** #157
- **Milestone:** M1
- **Depends on:** T-001
- **Traces:** FR-04, NFR-02, ARCHITECTURE.md §7 Runtime flows, ADR-0004
- **Estimate:** 2d

Rewrite `plugins/*/hooks/hooks.json` to use canonical `CanonicalHookEvent` keys (`sessionStart`, `beforePrompt`, `beforeShell`, `beforeMcp`, `afterShell`, `afterMcp`, `stop`). Update `packages/core/run-guard.ts`, `plugins/ops-core/hooks/core-guard.ts`, `session.ts`, and reviewer hooks (`ops-security`, `ops-performance`, `ops-standards`, `ops-docs`, `ops-memory`, `ops-control`, `ops-models`) to read `CanonicalHookInput` and emit `CanonicalHookResult` cleanly with zero Cursor payload translation logic inside `tickit`. Update `pnpm run sync` (`scripts/sync-core.ts`) and `test/guardrails.test.ts` + `evals/*.json`.

**Acceptance criteria**

- [x] Zero Cursor-specific hook event strings (`beforeShellExecution`, `beforeMCPExecution`, `beforeSubmitPrompt`) remain in `tickit` source files or evals (verified via `rg`).
- [x] `pnpm run sync && pnpm test && pnpm run evals` pass 100% under canonical hook fixtures (`T-004` STRIDE prompt/MCP/tamper mitigations intact).

### T-005 Convert `rules/*.mdc` across plugins to canonical `rules/*.md`

- **Issue:** #158
- **Milestone:** M1
- **Depends on:** T-002
- **Traces:** FR-01, FR-07, NFR-01, ARCHITECTURE.md §5 Containers, ADR-0002
- **Estimate:** 1d

Rename every `plugins/*/rules/*.mdc` file (and `templates/_shared/standards/*.md` sync targets in `scripts/sync-standards.ts` + rule-updating skills) to canonical `.md` with explicit `trigger` (`always_on | glob | model_decision | manual`), `globs`, and `description` frontmatter. Verify `--to cursor` compiles them cleanly back into Cursor `.mdc` rules during `litemcp compile`.

**Acceptance criteria**

- [x] Zero `.mdc` rule files exist inside `plugins/` source trees; `scripts/sync-standards.ts --check` passes cleanly.
- [x] `litemcp compile . --to cursor` and `--to antigravity` emit valid harness rule files with preserved triggers and globs.

## E-02 Unified `litemcp` runtime consolidation

Eliminate duplicate server/loader infrastructure inside `tickit` by delegating HTTP MCP hosting, cross-harness bundle compiling, and diagnostics exclusively to `litemcp`.

### T-006 Implement `scripts/hub.ts` in-process read handler module for `litemcp serve`

- **Issue:** #159
- **Milestone:** M2
- **Depends on:** T-003
- **Traces:** FR-03, NFR-03, ARCHITECTURE.md §5 Containers, ADR-0003
- **Estimate:** 1d

Create `scripts/hub.ts` importing all 18 provider plugins' `read`-tier MCP handlers (`createHandler(p, "read")`) and exporting a default factory compatible with `litemcp`'s `hub.entry` loader (`Record<string, RpcHandler>` mapped as `github`, `vercel`, `aws`, etc.). Wire optional `--autostart "litemcp serve --config <suite> --token-file ~/.ops/serve.token"` defaults cleanly across multi-harness docs/setup.

**Acceptance criteria**

- [x] `litemcp serve --config . --token-file ~/.ops/serve.token` starts 1 Node process hosting all 18 read routes at `http://127.0.0.1:47821/mcp/<provider>` and returns `200 OK` on `/health`.
- [x] Unit/integration tests in `test/serve.test.ts` verify all 18 read endpoints load and respond over `litemcp serve`.

### T-007 Delete `scripts/serve.ts`, `packages/core/suite.ts`, and Cursor `workspaceOpen` auto-loader

- **Issue:** #160
- **Milestone:** M2
- **Depends on:** T-006
- **Traces:** FR-03, NFR-05, ARCHITECTURE.md §1 Context and scope, ADR-0003
- **Estimate:** 1d

Remove `scripts/serve.ts`, `packages/core/suite.ts`, `scripts/workspace-plugins.ts`, and `workspaceOpen` symlink management from `scripts/install.ts` (replacing workstation installation with a clean `ops setup` workflow that checks provider CLIs, creates `~/.ops/config.json` & `~/.ops/serve.token`, and runs `litemcp compile --to <chosen-harnesses>` + `litemcp doctor`). Update `scripts/ops.ts`, `scripts/doctor.ts` (delegate bundle checks to `litemcp doctor`), `plugins/ops-control/provider.ts`, and `test/control.test.ts` / `test/setup.test.ts`.

**Acceptance criteria**

- [x] `scripts/serve.ts`, `packages/core/suite.ts`, and `scripts/workspace-plugins.ts` are deleted with zero dangling imports or dead tests.
- [x] `pnpm run check && pnpm test` pass cleanly with zero Cursor-only `workspaceOpen` copy tests remaining.

### T-008 Update `ops-control` & `ops-models` for multi-harness awareness

- **Issue:** #161
- **Milestone:** M2
- **Depends on:** T-004, T-007
- **Traces:** FR-02, FR-04, ARCHITECTURE.md §6 Deployment, ADR-0004
- **Estimate:** 1d

Audit `plugins/ops-control/`, `plugins/ops-models/`, and `plugins/ops-core/skills/workspace-sessions/SKILL.md` for hardcoded `~/.cursor/` config assumptions or Cursor-only instructions. Update `control_status` to surface host harness info + compiled config awareness cleanly, and document `ops-models` graceful behavior outside Cursor CLI.

**Acceptance criteria**

- [x] `control_status`, `ops-models`, and `workspace-sessions` contain zero inaccurate Cursor-only runtime failures when invoked from Antigravity or Claude Code.
- [x] Unit tests in `test/providers.test.ts` and `test/models.test.ts` pass cleanly on Windows and Linux.

### T-009 Harden server-side validation across all providers for guided harnesses

- **Issue:** #162
- **Milestone:** M2
- **Depends on:** T-004
- **Traces:** FR-04, NFR-02, NFR-04, ARCHITECTURE.md §10 Security, ADR-0004
- **Estimate:** 1d

Audit every `write` and `privileged` tool across all 18 `plugins/*/provider.ts` files to ensure schema patterns, traversal guards (`..` / `realpathSync`), `scope` checks, secret endpoint filters, and typed `confirm` enforcement execute strictly inside the MCP server without relying on client `beforeMcp` hooks (protecting Codex, OpenCode, and Copilot users).

**Acceptance criteria**

- [x] Every `evals/contract.json` boundary and injection case fails cleanly inside `callTool` (`mcp-server.ts`) even when hooks are absent.
- [x] Security review audit (`ops-security`) finds zero unvalidated sinks or missing scope checks across providers.

## E-03 Rebrand to `tickit`, brand assets, and Copier templates

Rename the repository and templates cleanly to `mujakayadan/tickit`, embed the `tickit` visual identity, and ship authoritative multi-harness installation and capability documentation.

### T-010 Update `package.json`, `copier.yml`, `DEFAULT_SOURCE`, and Copier templates to `mujakayadan/tickit`

- **Issue:** #163
- **Milestone:** M3
- **Depends on:** T-002
- **Traces:** FR-05, FR-06, ARCHITECTURE.md §14 Environments and delivery, ADR-0005
- **Estimate:** 1d

Rename `package.json` (`"name": "tickit"`), update `copier.yml`, `plugins/ops-scaffold/provider.ts` (`DEFAULT_SOURCE = "https://github.com/mujakayadan/tickit.git"`), `plugins/ops-research/client.ts` User-Agent, `templates/_shared/agents-common.md.jinja`, `templates/*` CI/README references, and `AGENTS.md` to reference `tickit` cleanly with zero leftover `cursor-ops-plugins` strings.

**Acceptance criteria**

- [x] `rg "cursor-ops-plugins"` across current source/templates/docs returns zero matches outside historical `CHANGELOG.md` entries.
- [x] `pnpm run templates:test` builds and validates Python, TypeScript, and Java templates cleanly.

### T-011 Rewrite `README.md` with `tickit` logo, multi-harness commands, and capability matrix

- **Issue:** #164
- **Milestone:** M3
- **Depends on:** T-007, T-010
- **Traces:** FR-02, FR-04, FR-05, ARCHITECTURE.md §6 Deployment, ADR-0004, ADR-0005
- **Estimate:** 1d

Design the updated `README.md` header embedding `docs/assets/tickit-logo.svg`, clear positioning (*Agentic toolkit compiled via `litemcp`*), a complete per-harness setup guide with exact copy-paste `litemcp inspect`, `litemcp compile`, `litemcp serve`, and `litemcp doctor` commands for **all 7 harnesses** (Cursor, Antigravity, Claude Code, Codex, Gemini CLI, OpenCode, Copilot), and the Guarded (hooks active) vs. Guided (rules/skills/MCP only) capability table. Update affected skills (`suite-control`, `ops-onboarding`, `scaffold-project`, `gitops-workflow`, `architecture-blueprint`, `docs-review`, `standards-review`, `security-review`, `performance-review`) and `plugins/ops-architecture` / `templates` sync checks.

**Acceptance criteria**

- [x] Every install, compile, serve, and doctor command shown in `README.md` executes cleanly against `tickit`.
- [x] `scripts/sync-standards.ts --check` and `docs-review` verify zero stale instructions or broken file links.

## E-04 Cross-harness verification, repo rename, and release cut

Prove end-to-end compilation and runtime execution across harnesses, execute the GitHub repository rename, and release `tickit`.

### T-012 Cross-harness compilation matrix test in CI (`verify`)

- **Issue:** #165
- **Milestone:** M4
- **Depends on:** T-005, T-006, T-011
- **Traces:** FR-02, NFR-01, ARCHITECTURE.md §14 Environments and delivery
- **Estimate:** 1d

Add an automated smoke test (`scripts/smoke.ts` / CI step) compiling the full canonical `tickit` suite via `litemcp compile` against temporary output directories for all 7 harnesses (`cursor`, `antigravity`, `claude-code`, `codex`, `gemini-cli`, `opencode`, `copilot`), running `litemcp doctor` on supported bundles and verifying zero leaked secrets or broken script references.

**Acceptance criteria**

- [x] CI proves clean compilation across all 7 harnesses on both `ubuntu-latest` and `windows-latest`.
- [x] Zero `[ERROR]` compile diagnostics emitted for any harness target.

### T-013 Rename GitHub repository (`cursor-ops-plugins` -> `tickit`) & migrate local checkouts

- **Issue:** #166
- **Milestone:** M4
- **Depends on:** T-010, T-011, T-012
- **Traces:** FR-05, ARCHITECTURE.md §18 Risks, ADR-0005
- **Estimate:** 4h

Execute the GitHub repository rename `mujakayadan/cursor-ops-plugins` -> `mujakayadan/tickit`, rename/re-point maintainer local git remote (`git remote set-url origin https://github.com/mujakayadan/tickit.git`), update any downstream `.copier-answers.yml` (`_src_path`) files on local machine projects, and verify `litemcp` docs/examples match `mujakayadan/tickit`.

**Acceptance criteria**

- [x] `https://github.com/mujakayadan/tickit` resolves cleanly with passing CI and branch rulesets preserved.
- [x] Recompiled bundles in Antigravity and Cursor pass `litemcp doctor --probe-url http://127.0.0.1:47821/health` (`0` warnings, `0` failures).

### T-014 Full security, performance, standards, and docs review pass + ADR acceptance

- **Issue:** #167
- **Milestone:** M4
- **Depends on:** T-012, T-013
- **Traces:** FR-01, FR-02, FR-03, FR-04, NFR-01, NFR-02, NFR-03, NFR-04, ARCHITECTURE.md §17 Decisions
- **Estimate:** 4h

Run full `pnpm run ci`, `pnpm run templates:test`, `architecture_check`, and `mermaid_preview` checks; promote `tickit` ADRs `0002`–`0005` and `ARCHITECTURE.md` status from `Proposed` to `Accepted`; squash-merge final work PRs to `dev`; open promote PR `dev -> main` to cut the breaking `tickit` major semver release via `release.yml`.

**Acceptance criteria**

- [x] All ADRs (`0001`–`0005`) and `ARCHITECTURE.md` are marked `Accepted` with zero `architecture_check` errors.
- [ ] `dev -> main` release lands with green CI and tagged release published on GitHub.
