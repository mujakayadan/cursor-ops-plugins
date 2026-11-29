---
name: msgraph-setup
description: >-
  Set up, sign in to, re-consent or switch accounts for the ops-msgraph tools
  (Outlook mail, calendar and Microsoft Teams through Microsoft Graph and the
  m365 CLI). Use when msgraph_whoami fails, Graph calls report device-code /
  expired refresh / re-login, or the user wants to add a work or personal account.
---

# Microsoft Graph setup

The ops-msgraph tools call Microsoft Graph through the [CLI for Microsoft 365](https://pnp.github.io/cli-microsoft365/) (`m365`). The CLI owns sign-in and the token cache; never read, print or copy tokens or the `~/.cli-m365-*.json` files, and never create app secrets for the user.

**Never leave device-code hanging in MCP tool calls.** If a tool error mentions device-code, re-login, or expired refresh: stop Graph calls and run the sign-in flow below (interactive login is intentional; mid-tool device-code waits are not).

## 1. Install
`ops setup ops-msgraph`, then `m365 version`. Optional: `m365 cli config set --key disableTelemetry --value true`.

Do **not** set `authType` to `browser` as the global default when the user signs in with a personal Microsoft account. m365 browser login builds a v1 authorize URL and fails MSA token exchange (`AADSTS500202`). Personal MSA uses device-code via `login-browser.ts` (below). Work/school accounts may use browser.

## 2. Entra app (once per user or tenant)
m365 signs in with an Entra app registration the user owns. Either run `m365 setup` and let it create one, or register it by hand in the Entra admin center (App registrations, New registration):

- Supported account types: "Accounts in any organizational directory and personal Microsoft accounts" when the user also wants a personal Outlook.com account; otherwise "this organizational directory only". In the Manifest (Microsoft Graph format): `signInAudience` = `AzureADandPersonalMicrosoftAccount` and `api.requestedAccessTokenVersion` = `2`.
- Authentication: add the **Mobile and desktop applications** platform with redirect URI **`http://localhost`** (needed for browser flows), and set "Allow public client flows" to Yes.
- API permissions, Microsoft Graph, delegated for personal MSA: `User.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `People.Read`, `offline_access`. Add Teams scopes (`Chat.ReadWrite`, `ChannelMessage.Send`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`) only for work/school apps; they are not MSA-safe. `ChannelMessage.Read.All` needs admin consent; leave it out if the user can't get it.

Personal accounts only support the mail, calendar and profile permissions; Teams tools work with work or school accounts only.

Workload Identity Federation / managed identity / Lambda app-only auth is for **daemons and CI**, not for acting as a personal Outlook.com user in Cursor. Do not use them for this path.

## 3. Sign in / re-consent

Name every connection after the account itself (usually the email), never a shared label like `personal` or `work` when more than one account of that kind exists.

From the suite checkout:

```powershell
# Personal MSA (Outlook.com) — deviceCode (default for @outlook.com / @hotmail.com / @live.com / @msn.com)
node plugins/ops-msgraph/login-browser.ts --connectionName you@outlook.com --tenant common

# Work / school (browser; override with --authType deviceCode if needed)
node plugins/ops-msgraph/login-browser.ts --connectionName you@contoso.com --tenant <tenant-id>
```

`--appId` / `--tenant` may be omitted when already set via `CLIMICROSOFT365_ENTRAAPPID`, `CLIMICROSOFT365_TENANT`, or m365 config (`m365 setup`); m365 defaults tenant to `common`. Pass `--appId` explicitly when several apps exist. Valid `--tenant` values are `common`, `organization`, or a tenant id. Do not pass `consumers`.

### Agent automation (preferred when Graph auth is dead)

1. Start `login-browser.ts` in the background (long `block_until_ms` or background + await).
2. Read stdout:
   - Personal MSA: `OPS_MSGRAPH_DEVICE_URL=…` and `OPS_MSGRAPH_DEVICE_CODE=…`. Do **not** paste them into chat.
   - Work/school browser: `OPS_MSGRAPH_AUTH_URL=https://login.microsoftonline.com/...`. Do **not** paste that URL into chat.
3. Open the URL with **cursor-ide-browser** (`browser_navigate`). Entra consent / device login only — not Outlook Web.
4. Device code: type the code, pick the account, complete consent. Browser: account picker → consent (show the user account + scopes, get a clear yes, then Accept). Password or MFA → **stop and ask the user**.
5. Wait until `login-browser.ts` exits 0.
6. Call `msgraph_whoami` (and `msgraph_connection_use` if the wrong account is active).

If the Entra app lacks `http://localhost`, browser login fails with AADSTS50011; add that redirect and retry. Personal MSA should use device-code, not m365 `--authType browser`.

Reuse the same Entra `--appId` for each account. To replace a badly named connection: `m365 connection remove --name <old-name> --force`, then sign in again with the email as the name.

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
- `AADSTS500202` with m365 `--authType browser` on a personal account: use `login-browser.ts` (deviceCode) even when Manifest already has `AzureADandPersonalMicrosoftAccount` and `requestedAccessTokenVersion` 2 — m365 browser authorize is v1 and breaks MSA token exchange. If Manifest still lacks personal accounts, set those fields first.
- Teams tools fail on a personal account: expected.
