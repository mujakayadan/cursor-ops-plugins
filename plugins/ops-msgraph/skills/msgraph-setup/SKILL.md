---
name: msgraph-setup
description: >-
  Set up, sign in to, re-consent or switch accounts for the ops-msgraph tools
  (Outlook mail, calendar and Microsoft Teams through Microsoft Graph and the
  m365 CLI). Use when msgraph_whoami fails, Graph calls report device-code /
  expired refresh / re-login, or the user wants to add a work or personal account.
---

# Microsoft Graph setup

The ops-msgraph tools call Microsoft Graph through the [CLI for Microsoft 365](https://pnp.github.io/cli-microsoft365/) (`m365`). The CLI owns the token cache files; never read, print or copy tokens or the `~/.cli-m365-*.json` files, and never create app secrets for the user.

**Never leave device-code hanging in MCP tool calls.** If a tool error mentions device-code, re-login, or expired refresh: stop Graph calls and run the sign-in flow below (interactive login is intentional; mid-tool device-code waits are not).

## 1. Install
`ops setup ops-msgraph`, then `m365 version`. Optional: `m365 cli config set --key disableTelemetry --value true`.

Do **not** use raw `m365 login --authType browser` for personal Microsoft accounts. That path builds a v1 authorize URL and fails MSA token exchange (`AADSTS500202`). Always use `login-browser.ts` below (suite-owned MSAL v2 browser flow). Keep mid-tool aborts via `cliAbortPatterns`; do not set a global m365 `authType` of `browser` as a way to “avoid” device-code hangs.

## 2. Entra app (once per user or tenant)
m365 signs in with an Entra app registration the user owns. Either run `m365 setup` and let it create one, or register it by hand in the Entra admin center (App registrations, New registration):

- Supported account types: "Accounts in any organizational directory and personal Microsoft accounts" when the user also wants a personal Outlook.com account; otherwise "this organizational directory only". In the Manifest (Microsoft Graph format): `signInAudience` = `AzureADandPersonalMicrosoftAccount` and `api.requestedAccessTokenVersion` = `2`.
- Authentication: add the **Mobile and desktop applications** platform with redirect URI **`http://localhost`** (required for browser login), and set "Allow public client flows" to Yes.
- API permissions, Microsoft Graph, delegated for personal MSA: `User.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `People.Read`, `offline_access`. Add Teams scopes (`Chat.ReadWrite`, `ChannelMessage.Send`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`) only for work/school apps; they are not MSA-safe. `ChannelMessage.Read.All` needs admin consent; leave it out if the user can't get it.

Personal accounts only support the mail, calendar and profile permissions; Teams tools work with work or school accounts only.

Workload Identity Federation / managed identity / Lambda app-only auth is for **daemons and CI**, not for acting as a personal Outlook.com user in Cursor. Do not use them for this path.

## 3. Sign in / re-consent

Name every connection after the account itself (usually the email), never a shared label like `personal` or `work` when more than one account of that kind exists.

From the suite checkout (MSAL v2 browser by default; works for personal MSA and work/school):

```powershell
# Personal MSA (Outlook.com)
node plugins/ops-msgraph/login-browser.ts --connectionName you@outlook.com --tenant common --appId <app-id>

# Work / school (single-tenant app)
node plugins/ops-msgraph/login-browser.ts --connectionName you@contoso.com --tenant <tenant-id> --appId <app-id>
```

`--appId` may be omitted when `CLIMICROSOFT365_ENTRAAPPID` or m365 `clientId` config is set. `--tenant` defaults to `common`. Valid values: `common`, `organization`, or a tenant id. Do not pass `consumers`. Use `--authType deviceCode` only as a fallback.

### Agent automation (preferred when Graph auth is dead)

1. Start `login-browser.ts` in the background (long `block_until_ms` or background + await).
2. Read stdout for `OPS_MSGRAPH_AUTH_URL=https://login.microsoftonline.com/...` (or device-code lines if `--authType deviceCode`). Do **not** paste them into chat.
3. Open the URL with **cursor-ide-browser** (`browser_navigate`). Entra consent / device login only — not Outlook Web.
4. Snapshot: account picker → matching account; consent → show the user account + scopes, get a clear yes, then Accept. Password or MFA → **stop and ask the user**.
5. Wait until `login-browser.ts` exits 0.
6. Call `msgraph_whoami` (and `msgraph_connection_use` if the wrong account is active).

If the Entra app lacks `http://localhost`, browser login fails with AADSTS50011; add that redirect and retry.

Reuse the same Entra `--appId` for each account. `login-browser.ts` replaces an existing connection with the same name.

## 4. Switch accounts
Every tool acts as the active m365 connection. `msgraph_connection_list` shows them; `msgraph_connection_use` (write, needs approval) switches. Say which account is active before any write.

## 5. Settings (`~/.ops/config.json`)
```json
{ "providers": { "msgraph": { "timeZone": "America/New_York", "scope": { "allowedRecipientDomains": ["contoso.com"] } } } }
```
- `timeZone`: default zone for calendar tools (else this machine's zone).
- `scope.allowedRecipientDomains`: mail, replies, forwards and invitations may only reach these domains (and their subdomains).

## Troubleshooting
- Tool error about device-code / re-login: section 3. Do not retry Graph tools until `msgraph_whoami` succeeds.
- `Log in to Microsoft 365 first`: section 3.
- `403` / `Access is denied` / `AADSTS65001`: the app lacks a permission above or it needs admin consent; add it, then sign in again.
- `AADSTS50011` redirect mismatch: add `http://localhost` under Mobile and desktop applications.
- `AADSTS900023` (invalid tenant identifier): use `--tenant common` or `organization`, or omit `--tenant`; do not pass `consumers`.
- `AADSTS500202` with raw `m365 login --authType browser`: use `login-browser.ts` instead (suite MSAL v2). Also confirm Manifest `signInAudience` = `AzureADandPersonalMicrosoftAccount` and `api.requestedAccessTokenVersion` = `2`.
- Teams tools fail on a personal account: expected.
