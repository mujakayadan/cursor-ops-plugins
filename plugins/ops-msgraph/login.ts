#!/usr/bin/env node
/**
 * Pure-Node OAuth2 PKCE + device-code login for Microsoft Graph.
 * Stores connections + rolling refresh tokens in ~/.ops/msgraph/connections.json (mode 0600).
 * Run via `ops msgraph login` or `node plugins/ops-msgraph/login-browser.ts`.
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { platform } from "node:os";
import { pathToFileURL } from "node:url";
import {
  type FetchLike,
  loginWithDeviceCode,
  loginWithPkce,
  type MsgraphAuthType,
  msgraphStorePath,
  resolveAppId,
  resolveTenant,
} from "./client.ts";

const DEFAULT_TIMEOUT_SEC = 300;

export const USAGE = `Usage: ops msgraph login [options]

Signs in to Microsoft Graph using pure-Node OAuth2 v2 PKCE (or device-code fallback)
and stores the connection and rolling refresh token in ~/.ops/msgraph/connections.json (mode 0600).

Options:
  --connectionName <email>          Connection label (defaults to the signed-in account email).
  --appId <id>                      Entra app client id (else OPS_MSGRAPH_CLIENT_ID / saved default).
  --tenant <common|organizations|id>
                                    common for personal MSA / multitenant; tenant id for single-tenant.
  --authType <browser|deviceCode>   browser (default, localhost PKCE) or deviceCode.
  --timeoutSec <n>                  Timeout in seconds (default ${DEFAULT_TIMEOUT_SEC}).
  --no-open                         Do not open the OS browser automatically.
  -h, --help                        Show this help.

Browser stdout:      OPS_MSGRAPH_AUTH_URL=<authorize-url>
Device-code stdout:  OPS_MSGRAPH_DEVICE_URL=<url> and OPS_MSGRAPH_DEVICE_CODE=<code>
Never paste auth URLs, device codes, or tokens into chat.`;

export interface LoginOptions {
  connectionName?: string;
  appId?: string;
  tenant?: string;
  authType: MsgraphAuthType;
  timeoutMs: number;
  openBrowser: boolean;
  help: boolean;
}

export class CliUsageError extends Error {}

export function parseLoginArgs(argv: string[]): LoginOptions {
  let connectionName: string | undefined;
  let appId: string | undefined;
  let tenant: string | undefined;
  let authType: MsgraphAuthType = "browser";
  let timeoutSec = DEFAULT_TIMEOUT_SEC;
  let openBrowser = true;
  let help = false;

  const takeValue = (flag: string, inline: string | undefined, idx: number): [string, number] => {
    const val = inline ?? argv[idx + 1];
    if (!val || (!inline && val.startsWith("-"))) {
      throw new CliUsageError(`${flag} requires a value.`);
    }
    return [val, inline !== undefined ? idx : idx + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const eqIdx = arg.indexOf("=");
    const flag = eqIdx > 0 ? arg.slice(0, eqIdx) : arg;
    const inline = eqIdx > 0 ? arg.slice(eqIdx + 1) : undefined;

    switch (flag) {
      case "-h":
      case "--help":
        help = true;
        break;
      case "--no-open":
        openBrowser = false;
        break;
      case "--connectionName": {
        const [val, nextIdx] = takeValue(flag, inline, i);
        connectionName = val.trim();
        i = nextIdx;
        break;
      }
      case "--appId": {
        const [val, nextIdx] = takeValue(flag, inline, i);
        appId = val.trim();
        i = nextIdx;
        break;
      }
      case "--tenant": {
        const [val, nextIdx] = takeValue(flag, inline, i);
        tenant = val.trim();
        i = nextIdx;
        break;
      }
      case "--authType": {
        const [val, nextIdx] = takeValue(flag, inline, i);
        if (val !== "browser" && val !== "deviceCode") {
          throw new CliUsageError(`--authType must be "browser" or "deviceCode" (got "${val}").`);
        }
        authType = val;
        i = nextIdx;
        break;
      }
      case "--timeoutSec": {
        const [val, nextIdx] = takeValue(flag, inline, i);
        const parsed = Number(val);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new CliUsageError(`--timeoutSec must be a positive number (got "${val}").`);
        }
        timeoutSec = parsed;
        i = nextIdx;
        break;
      }
      default:
        throw new CliUsageError(`Unknown option "${arg}".`);
    }
  }

  return {
    ...(connectionName ? { connectionName } : {}),
    ...(appId ? { appId } : {}),
    ...(tenant ? { tenant } : {}),
    authType,
    timeoutMs: Math.round(timeoutSec * 1000),
    openBrowser,
    help,
  };
}

function defaultOpenBrowser(url: string): void {
  const os = platform();
  const child =
    os === "win32"
      ? spawn("rundll32", ["url.dll,FileProtocolHandler", url], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
      : spawn(os === "darwin" ? "open" : "xdg-open", [url], {
          detached: true,
          stdio: "ignore",
        });
  child.on("error", () => {});
  child.unref();
}

export interface LoginDeps {
  env?: NodeJS.ProcessEnv;
  nowMs?: () => number;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
  openBrowser?: (url: string) => void;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export async function runLogin(argv: string[], deps: LoginDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));

  let opts: LoginOptions;
  try {
    opts = parseLoginArgs(argv);
  } catch (err) {
    stderr(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 64;
  }

  if (opts.help) {
    stdout(USAGE);
    return 0;
  }

  const appId = resolveAppId({
    ...(opts.appId ? { appId: opts.appId } : {}),
    ...(opts.connectionName ? { connectionName: opts.connectionName } : {}),
    env,
  });
  if (!appId) {
    stderr(
      "Missing Entra application id (--appId, OPS_MSGRAPH_CLIENT_ID, or CLIMICROSOFT365_ENTRAAPPID). Follow the msgraph-setup skill to register a public client Entra app and pass --appId <id>; it will be saved for future logins.",
    );
    return 2;
  }

  const tenant = resolveTenant({
    ...(opts.tenant ? { tenant: opts.tenant } : {}),
    ...(opts.connectionName ? { connectionName: opts.connectionName } : {}),
    env,
  });

  const openBrowser = deps.openBrowser ?? defaultOpenBrowser;
  const shouldOpen = opts.openBrowser && env.OPS_MSGRAPH_NO_OPEN !== "1";

  try {
    const summary =
      opts.authType === "deviceCode"
        ? await loginWithDeviceCode({
            ...(opts.connectionName ? { connectionName: opts.connectionName } : {}),
            appId,
            tenant,
            timeoutMs: opts.timeoutMs,
            env,
            ...(deps.nowMs ? { nowMs: deps.nowMs } : {}),
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            ...(deps.sleepImpl ? { sleepImpl: deps.sleepImpl } : {}),
            onDeviceCode: ({ verificationUri, userCode }) => {
              stdout(`OPS_MSGRAPH_DEVICE_URL=${verificationUri}`);
              stdout(`OPS_MSGRAPH_DEVICE_CODE=${userCode}`);
              stderr(
                "Open OPS_MSGRAPH_DEVICE_URL, enter OPS_MSGRAPH_DEVICE_CODE (cursor-ide-browser is fine). Do not paste the code into chat. Waiting for device login…",
              );
            },
          })
        : await loginWithPkce({
            ...(opts.connectionName ? { connectionName: opts.connectionName } : {}),
            appId,
            tenant,
            timeoutMs: opts.timeoutMs,
            env,
            ...(deps.nowMs ? { nowMs: deps.nowMs } : {}),
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            onAuthorizeUrl: (authUrl) => {
              stdout(`OPS_MSGRAPH_AUTH_URL=${authUrl}`);
              stderr(
                "Open OPS_MSGRAPH_AUTH_URL in a browser (cursor-ide-browser is fine). Do not paste the URL into chat. Waiting for localhost callback…",
              );
              if (shouldOpen) openBrowser(authUrl);
            },
          });

    stderr(
      `Signed in as ${summary.connectedAs || summary.name} (${summary.name}). Stored in ${msgraphStorePath(env)} (mode 0600).`,
    );
    return 0;
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    if (opts.authType === "browser") {
      stderr(
        "Browser PKCE login failed. Ensure the Entra app has Mobile and desktop redirect http://localhost, Allow public client flows, signInAudience AzureADandPersonalMicrosoftAccount, and api.requestedAccessTokenVersion 2. Or retry with --authType deviceCode.",
      );
    }
    return 1;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  runLogin(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: Error) => {
      console.error(err.message);
      process.exitCode = 1;
    });
}
