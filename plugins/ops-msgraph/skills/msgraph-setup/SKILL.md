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

**Never leave device-code hanging in MCP.** If a tool error mentions device-code, re-login, or expired refresh: stop Graph calls and run the browser login flow below (IDE browser allowed for the consent page only).

## 1. Install
`ops setup ops-msgraph`, then `m365 version`. Optional: `m365 cli config set --key disableTelemetry --value true`.

Prefer browser auth as the CLI default (avoids silent device-code waits when a refresh token dies):

```powershell
m365 cli config set --key authType --value browser
```

## 2. Entra app (once per user or tenant)
m365 signs in with an Entra app registration the user owns. Either run `m365 setup` and let it create one, or register it by hand in the Entra admin center (App registrations, New registration):

- Supported account types: "Accounts in any organizational directory and personal Microsoft accounts" when the user also wants a personal Outlook.com account; otherwise "this organizational directory only".
- Authentication: add the **Mobile and desktop applications** platform with redirect URI **`http://localhost`** (required for `--authType browser`), and set "Allow public client flows" to Yes.
- API permissions, Microsoft Graph, delegated: `User.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `People.Read`, `Chat.ReadWrite`, `ChannelMessage.Send`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `offline_access`. `ChannelMessage.Read.All` (reading channel posts) needs admin consent; leave it out if the user can't get it.

Personal accounts only support the mail, calendar and profile permissions; Teams tools work with work or school accounts only.

Workload Identity Federation / managed identity / Lambda app-only auth is for **daemons and CI**, not for acting as a personal Outlook.com user in Cursor. Do not use them for this path.

## 3. Sign in / re-consent (browser + IDE browser)

Name every connection after the account itself (usually the email), never a shared label like `personal` or `work` when more than one account of that kind exists.

From the suite checkout, start browser login (prints `OPS_MSGRAPH_AUTH_URL=…` then waits for the localhost callback):

```powershell
# Personal MSA (Outlook.com) or multitenant Entra app
node plugins/ops-msgraph/login-browser.ts --connectionName you@outlook.com --tenant common

# Work / school (single-tenant app)
node plugins/ops-msgraph/login-browser.ts --connectionName you@contoso.com --tenant <tenant-id>
```

`--appId` / `--tenant` may be omitted when already set via `CLIMICROSOFT365_ENTRAAPPID`, `CLIMICROSOFT365_TENANT`, or m365 config (`m365 setup`); m365 defaults tenant to `common`. Pass `--appId` explicitly when several apps exist. Valid `--tenant` values are `common`, `organization`, or a tenant id.

### Agent automation (preferred when Graph auth is dead)

1. Start `login-browser.ts` in the background (long `block_until_ms` or background + await).
2. Read stdout for a line `OPS_MSGRAPH_AUTH_URL=https://login.microsoftonline.com/...`. Do **not** paste that URL into chat.
3. Open that URL with **cursor-ide-browser** (`browser_navigate`). This is allowed for Entra consent only — not for reading mail in Outlook Web or driving Outlook UI.
4. Snapshot the page:
   - Account picker → click the matching account.
   - Consent / Accept → show the user the account and requested scopes from the page, get a clear yes, then click Accept.
   - Password or MFA challenge → **stop and ask the user** to complete that step in the IDE browser tab (do not scrape or store secrets).
5. After redirect to `http://localhost:…` success page, wait until `login-browser.ts` exits 0.
6. Call `msgraph_whoami` (and `msgraph_connection_use` if the wrong account is active).

If the Entra app lacks `http://localhost`, browser login fails with AADSTS50011; add that redirect and retry. Do **not** fall back to device-code from an agent session.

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
- Tool error about device-code / re-login: section 3 (browser + IDE browser). Do not retry Graph tools until `msgraph_whoami` succeeds.
- `Log in to Microsoft 365 first`: section 3.
- `403` / `Access is denied` / `AADSTS65001`: the app lacks a permission above or it needs admin consent; add it, then sign in again.
- `AADSTS50011` redirect mismatch: add `http://localhost` under Mobile and desktop applications.
- `AADSTS900023` (invalid tenant identifier): use `--tenant common` or `organization`, or omit `--tenant`; do not pass `consumers`.
- `AADSTS500202` (personal account, MSA support not enabled): in Entra → App registrations → your app → Manifest, set `signInAudience` to `AzureADandPersonalMicrosoftAccount` (or Authentication → Supported account types → any org directory **and** personal Microsoft accounts). Save, then sign in again with `--tenant common`.
- Teams tools fail on a personal account: expected.
