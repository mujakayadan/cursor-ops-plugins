---
name: bitwarden-setup
description: Set up, unlock, or troubleshoot the ops-bitwarden tools (Bitwarden CLI `bw`, host `BW_SESSION` environment setup, and `allowedRoots` scope fencing). Use when `bitwarden_whoami` or `bitwarden_status` reports unauthenticated or locked, when `BW_SESSION` is missing or expired, or when installing the Bitwarden CLI.
---

# Bitwarden setup

`ops-bitwarden` runs the local Bitwarden CLI (`bw`) with `--nointeraction` and reads `BW_SESSION` only from the host `process.env`. Never pass a master password or `BW_SESSION` to MCP arguments, shell `--session` flags, or chat.

## 1. Install `bw`

```powershell
ops setup ops-bitwarden --yes
bw --version
```

- Windows: `winget install Bitwarden.CLI` (or `@bitwarden/cli` via `ops setup`)
- macOS / Linux: `brew install bitwarden-cli` (or `@bitwarden/cli` via `ops setup`)
- Docs: https://bitwarden.com/help/cli/

## 2. Log in and unlock in your terminal

If using a self-hosted or EU Bitwarden server, set it first in your terminal (`bw config server https://vault.example.com`).

Run login and unlock in your own terminal, then export `BW_SESSION` in the environment that launches the harness and `litemcp serve`:

```powershell
bw login
$env:BW_SESSION = (bw unlock --raw)
```

On macOS / Linux:

```sh
bw login
export BW_SESSION="$(bw unlock --raw)"
```

Restart the shared read hub (`ops serve --restart`) and reconnect or restart the harness session after setting or refreshing `BW_SESSION` so both `ops-bitwarden-read` and `ops-bitwarden-write` pick up the variable.

## 3. Verify readiness

- Call `bitwarden_status` to inspect `status`, `unlocked`, `serverUrl`, `lastSync`, `userEmail`, and `sessionConfigured` (works even while locked).
- Call `bitwarden_whoami` to confirm the vault is unlocked and `BW_SESSION` is active.

## 4. Scope settings (`~/.ops/config.json`)

Optionally restrict where `bitwarden_inject_env` may write `.env` files:

```json
{
  "providers": {
    "bitwarden": {
      "scope": {
        "allowedRoots": ["~/code"]
      }
    }
  }
}
```

When `allowedRoots` is empty, `bitwarden_inject_env` accepts any valid `.env`, `.env.<suffix>`, or `<name>.env` target outside `~/.ops/` and `.git/`.

## Troubleshooting

- `unauthenticated` / `not logged in`: run `bw login`, unlock with `bw unlock --raw`, export `BW_SESSION`, and restart the hub/harness.
- `locked` / `Missing BW_SESSION`: unlock in your terminal (`bw unlock --raw`), export `BW_SESSION` in the host environment, and run `ops serve --restart` / reconnect the MCP servers.
- Interactive prompt abort (`Master password:` / `Email address:`): `bw` runs non-interactively under MCP; always log in and unlock in your own terminal first.
