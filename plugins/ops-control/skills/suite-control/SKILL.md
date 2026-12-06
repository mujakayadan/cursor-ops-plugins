---
name: suite-control
description: Inspect and adjust the ops plugin suite with the ops-control tools. Use when the user asks which ops plugins are installed or loaded, why a plugin or review is missing, what the guardrails allowed or blocked, what the reviews found, or to turn a review lens or a plugin on or off.
---

# Suite control

## Inspect

- `control_status` answers "what is installed and on": the suite checkout and branch, the active host harness and compiled target bundles, whether the shared `litemcp serve` read hub is up (`pid`, `port`, mounted servers), `~/.ops/config.json` status, every plugin with its version and enabled state, the review settings, and which providers have privileged tools enabled.
- `control_audit` answers "what happened": guard decisions (`source: "hook"`, filter `decision: "deny"` or `"ask"`), MCP tool calls (`"mcp"`), finished shell commands (`"shell"`) and MCP results (`"mcp-hook"`). Records are already redacted; quote them, never try to recover what was redacted.
- `control_reviews` answers "what did the reviews see": per conversation, the files and static hints each lens recorded and the review requests sent.

## Change

Each change asks the user for approval.
- `control_review_set` turns reviews or a single lens (`security`, `performance`, `standards`, `docs`) on or off, or tunes `maxRounds`, `minChangedLines` and `maxFiles`. It applies from the next prompt.
- `control_plugin_set` updates `suite.disabledPlugins` in `~/.ops/config.json` (`ops-core` and `ops-control` always stay enabled). Recompile the active harness bundle (`litemcp compile` or `ops install --to <harness>`) and reload the harness session to apply.

## Not here

These stay with the user, outside the agent:
- the guardrail overrides, privileged tools (`allowPrivileged`), credentials, scope and third-party MCP policy in `~/.ops/config.json`;
- compiled harness hook and MCP config files on disk.

Never work around this by editing those files from the shell; the guardrails deny it.

If `control_status` reports missing compiled bundles or a stopped read hub, run `node scripts/ops.ts install --to <harness>` (or `litemcp compile`) and start the hub (`ops serve --background` or `litemcp serve --config <suite> --token-env OPS_MCP_TOKEN --token-file ~/.ops/serve.token`) with the user's go-ahead, then reload the session. Machine setup as a whole follows the `ops-onboarding` skill.
