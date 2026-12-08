---
name: msgraph-setup
description: >-
  Set up, sign in to, re-consent, or switch accounts for the ops-msgraph tools
  (Outlook mail, calendar, and Microsoft Teams via direct Microsoft Graph REST
  API v1.0 and OAuth2 v2 PKCE). Use when msgraph_whoami fails, Graph calls
  report missing, expired, or revoked credentials, or the user wants to add a
  work or personal account.
---

# Microsoft Graph setup

`ops-msgraph` calls `https://graph.microsoft.com/v1.0` directly with Node `fetch()` using OAuth2 v2 PKCE (`S256`) and rolling 90-day refresh tokens (`offline_access`) stored in `~/.ops/msgraph/connections.json` (`mode 0600`). Never read, print, or copy tokens or files under `~/.ops/msgraph/`, never paste auth URLs or device codes into chat, and never create client secrets for the user.

## 1. Entra app (once per user or tenant)

Register a public-client app in the Entra admin center (**App registrations** -> **New registration**):

- **Supported account types:** "Accounts in any organizational directory and personal Microsoft accounts" when the user also wants a personal Outlook.com account (`signInAudience` = `AzureADandPersonalMicrosoftAccount`, `api.requestedAccessTokenVersion` = `2` in Manifest); otherwise "this organizational directory only".
- **Authentication:** add the **Mobile and desktop applications** platform with redirect URI **`http://localhost`** (browser login binds an ephemeral port on `127.0.0.1` and uses `http://localhost:<port>`), and set **Allow public client flows** to **Yes** (needed for `--authType deviceCode` fallback).
- **API permissions (Microsoft Graph -> Delegated):**
  - Personal MSA and work/school: `User.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `People.Read`, `offline_access`.
  - Work/school Teams only (not MSA-safe): `Chat.ReadWrite`, `ChannelMessage.Send`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`. Add `ChannelMessage.Read.All` only if admin consent is available.

Personal accounts only support mail, calendar, and profile permissions; Teams tools work with work or school accounts only.

Workload Identity Federation, managed identity, client secrets, and app-only daemon auth are for daemons and CI, not interactive user mailboxes. Do not use them here.

## 2. Sign in / re-consent

Name every connection after the account itself (usually the email; `--connectionName` defaults to the signed-in account email when omitted). Never use a shared label like `personal` or `work` when more than one account of that kind exists.

Pure-Node OAuth2 v2 PKCE (`--authType browser`, default) works for both personal MSA and work/school:

```powershell
# Personal MSA (Outlook.com)
ops msgraph login --connectionName you@outlook.com --tenant common --appId <app-id>

# Work / school (single-tenant app)
ops msgraph login --connectionName you@contoso.com --tenant <tenant-id> --appId <app-id>
```

(Or `node plugins/ops-msgraph/login-browser.ts ...` from the suite checkout.)

Options and environment overrides:

- `--appId <id>`: saved as `defaultAppId` in `~/.ops/msgraph/connections.json` after the first login, so subsequent logins can omit `--appId` (or set `OPS_MSGRAPH_CLIENT_ID`).
- `--tenant <common|organizations|id>`: defaults to `common` (or saved `defaultTenant` / `OPS_MSGRAPH_TENANT`). `organization` is normalized to `organizations`. Do not pass `consumers`.
- `--authType <browser|deviceCode>`: `browser` (default, localhost PKCE) or `deviceCode` (`/oauth2/v2.0/devicecode` fallback).
- `--timeoutSec <n>`: defaults to `300`.
- `--no-open` (or `OPS_MSGRAPH_NO_OPEN=1`): prints the authorize URL without opening the OS browser.

### Agent automation (preferred when Graph auth is missing, expired, or revoked)

1. Start `ops msgraph login ... --no-open` (or `node plugins/ops-msgraph/login-browser.ts ... --no-open`) in the background.
2. Read stdout for `OPS_MSGRAPH_AUTH_URL=https://login.microsoftonline.com/...` (or `OPS_MSGRAPH_DEVICE_URL=...` and `OPS_MSGRAPH_DEVICE_CODE=...` if `--authType deviceCode`). Do **not** paste them into chat.
3. Open the URL with **cursor-ide-browser** (`browser_navigate`). Entra consent or device login only — not Outlook Web.
4. Snapshot: account picker -> matching account; consent -> show the user the account and scopes, get a clear yes, then Accept. Password or MFA -> **stop and ask the user**.
5. Wait until `ops msgraph login` exits `0`.
6. Verify with `ops msgraph status` (or `ops msgraph status --json`), or call `msgraph_whoami` (and `msgraph_connection_use` if the wrong account is active).

Reuse the same Entra `--appId` for each account. Logging in replaces an existing connection with the same name or identity.

Access tokens refresh silently with single-flight locking and disk re-read safety within 5 minutes of expiry, persisting each rotated rolling 90-day `refresh_token` to `~/.ops/msgraph/connections.json`. Fresh logins take effect immediately without restarting your harness or the read hub.

## 3. Switch accounts

Every tool acts as the active connection in `~/.ops/msgraph/connections.json` (unless overridden by `providers.msgraph.account`).

- Terminal check: `ops msgraph status` (or `ops msgraph status --json`).
- In chat: `msgraph_connection_list` lists stored connections; `msgraph_connection_use` (write, needs approval) switches the active connection. Say which account is active before any write.

## 4. Settings (`~/.ops/config.json`)

```json
{
  "providers": {
    "msgraph": {
      "timeZone": "America/New_York",
      "account": null,
      "scope": { "allowedRecipientDomains": ["contoso.com"] }
    }
  }
}
```

- `timeZone`: default IANA or Windows zone for calendar tools (else this machine's zone).
- `account`: optional preferred connection name or email override.
- `scope.allowedRecipientDomains`: mail, replies, forwards, and invitations may only reach these domains (and their subdomains).
- `scope.allowedRoots`: optional root directories allowed for mail file attachments (files under `~/.ops` are always blocked).

## Troubleshooting

- Missing, expired, or revoked refresh token (`not signed in`, `invalid_grant`, or `401 Unauthorized`): run `ops msgraph login`, then verify with `ops msgraph status` or `msgraph_whoami`. Do not retry Graph tools until `msgraph_whoami` succeeds.
- `403` / `Access is denied` / `AADSTS65001`: the Entra app lacks a permission above or needs admin consent; add it, then run `ops msgraph login` again.
- `AADSTS50011` redirect mismatch: add `http://localhost` under **Mobile and desktop applications** in Entra Authentication.
- `AADSTS900023` invalid tenant identifier: use `--tenant common` or `--tenant organizations`, or omit `--tenant`; do not pass `consumers`.
- `AADSTS500202` / `AADSTS7000218`: confirm Manifest `signInAudience` = `AzureADandPersonalMicrosoftAccount`, `api.requestedAccessTokenVersion` = `2`, and **Allow public client flows** = **Yes**.
- Teams tools fail on a personal account: expected.
