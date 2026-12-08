# tickit runbook

| | |
| --- | --- |
| Service owner | Maintainer (`mujakayadan`) |
| On-call rotation | Maintainer triage via GitHub Issues (`mujakayadan/tickit`) |
| Escalation | Open issue or revert offending PR on `dev` |
| Dashboards | GitHub Actions (`ci.yml`), `litemcp doctor --json`, `GET http://127.0.0.1:47821/health` |

## Deploy

Changes follow one-way GitOps (`<user>/<type>/<kebab-name>` -> `dev` via squash-merge, then `dev` -> `main` promote PR; `release.yml` tags `vX.Y.Z` directly on `main` for Copier).

Install or refresh compiled bundles locally per target harness using `litemcp`:

```sh
# Validate canonical suite source
pnpm run ci

# Antigravity (multiplexed hooks + zero-prompt stdio proxy with hub autostart)
litemcp compile ~/code/tickit --to antigravity --out ~/.gemini/config/plugins --bridge-self --multiplex --stdio-env-proxy --token-file ~/.ops/serve.token --autostart-hub

# Cursor
litemcp compile ~/code/tickit --to cursor --out ~/.cursor/plugins/local --bridge-self --multiplex

# Claude Code / Gemini CLI / Codex / OpenCode / Copilot
litemcp compile ~/code/tickit --to claude-code --out ~/.claude/plugins/tickit --bridge-self
litemcp compile ~/code/tickit --to gemini-cli --out ~/.gemini/extensions/tickit --bridge-self
litemcp compile ~/code/tickit --to codex --out ~/.codex/tickit
litemcp compile ~/code/tickit --to opencode --out ~/.config/opencode/tickit
litemcp compile ~/code/tickit --to copilot --out ~/.github/tickit

# Verify bundles and shared HTTP read hub
litemcp doctor --dir ~/.gemini/config/plugins --probe-url http://127.0.0.1:47821/health
```

## Rollback

- **Plugin regression on `dev`:** Open a revert PR targeting `dev` (`git revert <sha>`), verify `pnpm run ci`, squash-merge, and re-run `litemcp compile` for active harnesses.
- **Released version regression (`main`):** Cut `<user>/hotfix/<name>` from `dev`, merge to `dev`, promote `dev` -> `main`, and re-tag via `release.yml`.
- **Broken workstation bundle:** Recompile from the prior good tag or run `litemcp compile` without `--multiplex` to isolate per-plugin hook files without erasing `~/.ops/config.json`.

## Configuration and secrets

- `~/.ops/config.json`: Stores provider scopes (`owners`, `allowedTeams`, `allowedRegions`, `allowedAccounts`, `allowedRecipientDomains`), active/disabled plugin lists, user profile, and shell guardrail overrides (tamper rules cannot be overridden). Never contains raw API tokens.
- `~/.ops/serve.token`: Owner-only (`0600`) loopback Bearer secret securing `127.0.0.1:47821`. Rotate by stopping `litemcp serve` (`POST /shutdown`), deleting `~/.ops/serve.token`, restarting `litemcp serve --config ~/code/tickit --token-env OPS_MCP_TOKEN --token-file ~/.ops/serve.token`, and setting `OPS_MCP_TOKEN` if exported explicitly.
- Provider identities (`gh auth login`, `vercel login`, `aws sso login`, `doctl auth init`, `ops msgraph login`, `gog`) live solely in each provider's local credential store on the host (`0600` `~/.ops/msgraph/connections.json` for `ops-msgraph`)—never in `mcp.json`, prompts, git, or audit logs.

## Monitoring and alerts

| Alert | Severity | Meaning | First response |
| --- | --- | --- | --- |
| `CiSuiteVerifyFailed` | High | `pnpm run check`, `pnpm test`, `pnpm run evals`, or `templates` failed on Ubuntu/Windows | Read failing workflow logs (`github_run_failed_logs`), reproduce locally with `pnpm run ci`, push fix to feature PR |
| `CanonicalSchemaDrift` | High | Plugin `.litemcp/plugin.json`, `.litemcp/suite.json`, or shared core/standards files out of sync | Run `pnpm run sync && node scripts/validate.ts && litemcp inspect .` and commit regenerated files |
| `ReadHubUnavailable` | Medium | `GET http://127.0.0.1:47821/health` refused or missing routes | Run `litemcp doctor --probe-url http://127.0.0.1:47821/health`; start or restart `litemcp serve --config ~/code/tickit --token-env OPS_MCP_TOKEN --token-file ~/.ops/serve.token` |
| `GuardrailFailClosedTrip` | Medium | Hook crash/timeout triggered fail-closed `deny` in `litemcp dispatch` | Inspect stderr logs in `~/.ops/audit/` or `litemcp doctor --dir <bundle-dir>`, fix target script, recompile harness |
| `ProviderAuthExpired` | Low | External provider tool fails with 401/expired session | Run the matching `*_whoami` read tool or sign-in command from provider `onboarding.signIn` in host terminal |

## Incident response

1. **Triage:** Run `litemcp doctor --dir <compiled-dir> --probe-url http://127.0.0.1:47821/health --json` and inspect redacted entries in `~/.ops/audit/YYYY-MM-DD.jsonl`.
2. **Contain:** Disable an offending plugin via `ops-control` (`control_plugin_set`) or stop the shared read hub via `POST http://127.0.0.1:47821/shutdown` (with Bearer auth).
3. **Recover:** Fix on `<user>/fix/<name>`, pass `pnpm run ci`, merge to `dev`, run `litemcp compile` across targets, and restart active agent sessions.
4. **Follow up:** Add a policy/contract/Vitest regression test covering the failure mode.

## Backup and restore

All source code, templates, and documentation reside in Git (`mujakayadan/tickit`). Compiled target directories and `~/.ops/serve.token` are regenerated deterministically via `litemcp compile` and `litemcp serve`. Persistent user graph memory lives in `~/.ops/memory/` (optional user-backed JSON/Markdown backups); `~/.ops/config.json` captures workstation scope settings.

## Disaster recovery

On a new workstation (`RPO = last pushed Git commit`, `RTO <= 20 min`):
1. Install Node.js `>= 24`, `pnpm`, `uv`, `litemcp`, and required provider CLIs (`gh`, `vercel`, `aws`, `doctl`).
2. Clone `mujakayadan/tickit`, run `pnpm install --frozen-lockfile && pnpm run ci`.
3. Run `litemcp compile` for desired target harnesses and start/verify `litemcp serve` + `litemcp doctor`.
4. Authenticate provider CLIs natively on the host and configure `scope` in `~/.ops/config.json`.

## Routine operations

- **On `dev` pull/merge:** Run `litemcp compile` for active harnesses (`~/.gemini/config/plugins`, `~/.cursor/plugins/local`, etc.) and restart `litemcp serve` so hot handlers match `HEAD`.
- **Weekly toolchain & template audit:** Review pinned versions across `package.json` and Copier `templates/*`; verify `pnpm run templates:test`.
- **Monthly credential & audit hygiene:** Inspect `0600` ACLs on `~/.ops/serve.token`, archive old `~/.ops/audit/*.jsonl` files, and verify `ops-control` audit summaries contain zero leaked secret fields.
