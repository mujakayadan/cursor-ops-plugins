---
name: workspace-sessions
description: Organize local workspace folders and agent sessions across supported coding harnesses, with one folder and its chat history per topic kept on this machine. Use when the user wants a workspace, a session per topic, separate chats per subject, or guidance on local vs. remote sessions.
---

# Workspace sessions

A topic is one local folder. Open that folder directly in your editor or start your CLI harness inside it. Chats in that workspace stay tied to that folder on this machine; reopen the same folder to continue those chats.

A parent directory holding several topic folders is a shelf. Opening the shelf (or a multi-root `.code-workspace`) mixes unrelated topics into one workspace and one shared history.

Leave each topic folder at its path. Moving or renaming it starts a new workspace key, leaving existing chat history on the old path.

Create a topic folder only when the user names a new topic.

## Local vs. remote sessions

Local sessions (IDE workspaces and local terminal/CLI harnesses such as Cursor, Antigravity, Claude Code, Gemini CLI, Codex, OpenCode, and Copilot) run on this machine against your compiled `tickit` bundle, local `~/.ops/` configuration, local `litemcp serve` read hub (`127.0.0.1:47821`), and host CLI credentials.

Cloud or remote agent windows run in a separate remote checkout without local `~/.ops/` state, host credentials, or local `litemcp` hook/MCP bindings (or without the same lifecycle hooks). Keep topic work that depends on this suite in a local session on this machine.

## With this suite

`litemcp compile` installs the compiled `tickit` bundle once at the harness's user/plugin directory (or project directory when scoped locally), so every local topic folder shares the suite without copying plugins per topic.

`memory_remember` writes the machine knowledge graph (`~/.ops/memory/graph.json`), which every local workspace can read (`sessionStart` injects the user-scope digest; `stop` prompts optional fact harvesting). Facts belonging only to one topic belong in that session's transcript or a file inside that topic folder.

On Antigravity, `ops-core` monitors context tokens from the session transcript, injecting a one-time warning at `session.tokenMonitor.warningTokens` (`200000`) and a one-shot `stop` handoff prompt at `session.tokenMonitor.handoffTokens` (`320000`) (`OPS_SESSION_LIMIT=off` disables for a session).

Two agents working in the same repository use `ops worktree add <user>/<type>/<name>` (or `git worktree add` outside the suite repo) so they never share a working tree. A topic folder has no worktree of its own.

Keep machine paths out of a public repository. Topic folders stay on the user's machine.
