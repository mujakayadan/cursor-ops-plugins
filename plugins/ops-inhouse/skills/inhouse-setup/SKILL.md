---
name: inhouse-setup
description: >-
  Sign in to ops-inhouse: capture a fresh accessToken2 JWT into ~/.ops/inhouse.token
  with ops inhouse login and verify with ops inhouse status, inhouse_status, or
  inhouse_whoami. Use when setting up Inhouse tools, fixing 401 or expired-token
  errors, or when the user asks how to authenticate.
---

# Inhouse setup

`ops-inhouse` calls `https://api.inhouse.ai` (and `wss://api.inhouse.ai/ws`) with the Inhouse web app's `accessToken2` Bearer JWT. Inhouse's `/api/*` endpoints accept only that JWT and do not expose dynamic OAuth client registration for third-party CLIs, so sign-in captures `accessToken2` from a signed-in browser session into `~/.ops/inhouse.token` (`mode 0600`).

Never paste the token into chat.

## Sign in

Run in your terminal:

```powershell
ops inhouse login
```

(Or `node plugins/ops-inhouse/login.ts` from the suite checkout.)

The command opens [platform.inhouse.app](https://platform.inhouse.app) (which redirects to `platform.inhouse.ai`), starts a one-shot loopback receiver on `127.0.0.1` (ephemeral port, per-run random nonce, 180s timeout), and prints a 1-line DevTools Console snippet that POSTs `localStorage.getItem('accessToken2')` directly to `login.ts`. When run in an interactive terminal, it also accepts a hidden paste at the prompt.

Capture modes:

- Default (`ops inhouse login`): loopback HTTP receiver + DevTools console snippet + hidden TTY paste
- `--listen`: loopback HTTP receiver + DevTools console snippet only
- `--clipboard`: read `accessToken2` directly from the OS clipboard
- `--paste`: open the browser and read hidden paste from the terminal
- `--stdin`: read the token from standard input
- `--env`: optional; also export `INHOUSE_ACCESS_TOKEN` to the user environment (`--no-open` skips opening the browser)

`~/.ops/inhouse.token` is read per tool call, so fresh logins take effect immediately without restarting your harness or the read hub.

Verify readiness in the terminal with `ops inhouse status` (or `ops doctor`), or in chat with `inhouse_status` (`ready: true`) and `inhouse_whoami`.

## Environment variables

- `INHOUSE_ACCESS_TOKEN`: optional environment override or fallback. When `INHOUSE_ACCESS_TOKEN` in a parent process is expired, malformed, or older than `~/.ops/inhouse.token`, `ops-inhouse` uses `~/.ops/inhouse.token` automatically (`staleEnvIgnored: true` in `inhouse_status`). On Windows, do **not** use `setx` — it truncates long JWTs.
- `INHOUSE_API_URL`: optional API origin (`https` only, or `http` on `localhost`/`127.0.0.1`; defaults to `https://api.inhouse.ai`).

## Hosted MCP connector

A separate hosted Inhouse MCP connector (`user-inhouse` on `https://api.inhouse.ai/mcp/mcp`, when configured in a harness) uses Clerk OAuth (`openid`, `profile`, `email`) and is independent of `ops-inhouse`.

## Failures

- `ready: false` (`source: "none"`): run `ops inhouse login`.
- `expired: true` or `401` / `403`: run `ops inhouse login` to refresh `~/.ops/inhouse.token`, then retry immediately (no restart needed).
- `staleEnvIgnored: true`: informational; `~/.ops/inhouse.token` is active and overriding a stale `INHOUSE_ACCESS_TOKEN` env var.
- Plugin missing: enable `ops-inhouse`, recompile your harness bundle (`ops install --to <harness>` or `litemcp compile`), and reload.
