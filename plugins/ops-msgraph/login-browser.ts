#!/usr/bin/env node
/**
 * Interactive m365 login that prints machine-readable prompts for agents
 * (cursor-ide-browser) without pasting secrets into chat.
 *
 * Usage (from the suite checkout):
 *   node plugins/ops-msgraph/login-browser.ts --connectionName you@outlook.com --tenant common
 *   node plugins/ops-msgraph/login-browser.ts --connectionName you@contoso.com --tenant <tenant-id>
 *
 * Personal Microsoft accounts (@outlook.com / @hotmail.com / @live.com / @msn.com)
 * default to --authType deviceCode: m365 browser auth uses a v1 authorize URL and
 * fails MSA token exchange with AADSTS500202. Work/school defaults to browser.
 *
 * Device-code stdout:
 *   OPS_MSGRAPH_DEVICE_URL=https://microsoft.com/devicelogin
 *   OPS_MSGRAPH_DEVICE_CODE=<code>
 * Browser stdout:
 *   OPS_MSGRAPH_AUTH_URL=<authorize-url>
 * Do not paste those lines into chat. MFA/password stay with the user.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolveBinary } from "./lib/core/cli.ts";

const PERSONAL_MSA = /@(?:outlook|hotmail|live|msn)\.com$/i;

function argValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const next = argv[i + 1];
  return next && !next.startsWith("-") ? next : undefined;
}

function usage(): never {
  console.error(`Usage: node plugins/ops-msgraph/login-browser.ts --connectionName <email> [options]

Options:
  --connectionName <email>              Required. Name the connection after the account email.
  --appId <id>                          Entra app id (else CLIMICROSOFT365_ENTRAAPPID / m365 config).
  --tenant <common|organization|id>     common for personal MSA / multitenant; tenant id for single-tenant. Omit to let m365 default to common.
  --authType <deviceCode|browser>       Defaults to deviceCode for personal MSA emails, else browser.
  --timeoutSec <n>                      Give up after n seconds (default 300).
`);
  process.exit(2);
}

const argv = process.argv.slice(2);
if (argv.includes("-h") || argv.includes("--help")) usage();

const connectionName = argValue(argv, "--connectionName");
if (!connectionName?.trim()) usage();

const appId = argValue(argv, "--appId") ?? process.env.CLIMICROSOFT365_ENTRAAPPID?.trim();
const tenant = argValue(argv, "--tenant") ?? process.env.CLIMICROSOFT365_TENANT?.trim();
const timeoutSec = Number(argValue(argv, "--timeoutSec") ?? "300");
const timeoutMs = Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec * 1000 : 300_000;

const authTypeArg = argValue(argv, "--authType");
const authType =
  authTypeArg === "browser" || authTypeArg === "deviceCode"
    ? authTypeArg
    : PERSONAL_MSA.test(connectionName.trim())
      ? "deviceCode"
      : "browser";

const loginArgs = [
  "login",
  "--authType",
  authType,
  "--connectionName",
  connectionName.trim(),
  "--debug",
];
if (appId) loginArgs.push("--appId", appId);
if (tenant) loginArgs.push("--tenant", tenant);

const { command, prefixArgs } = resolveBinary("m365");
const child = spawn(command, [...prefixArgs, ...loginArgs], {
  env: { ...process.env, NO_COLOR: "1", CLIMICROSOFT365_NOUPDATE: "1" },
  shell: false,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
});

let promptPrinted = false;
const authUrlRe =
  /https:\/\/login\.microsoftonline\.com\/[^\s"']+\/oauth2\/(?:v2\.0\/)?authorize\?[^\s"']+/i;
const deviceRe =
  /(?:open the page|browse to)\s+(https:\/\/(?:www\.)?(?:microsoft\.com\/devicelogin|aka\.ms\/devicelogin))\s+and enter the code\s+([A-Z0-9]{8,})\s+to authenticate/i;

function emitFromLine(line: string): void {
  if (promptPrinted) return;
  if (authType === "deviceCode") {
    const m = line.match(deviceRe);
    if (!m) return;
    promptPrinted = true;
    process.stdout.write(`OPS_MSGRAPH_DEVICE_URL=${m[1]}\n`);
    process.stdout.write(`OPS_MSGRAPH_DEVICE_CODE=${m[2]}\n`);
    console.error(
      "Open OPS_MSGRAPH_DEVICE_URL, enter OPS_MSGRAPH_DEVICE_CODE (cursor-ide-browser is fine). Do not paste the code into chat. Waiting for device login…",
    );
    return;
  }
  const m = line.match(authUrlRe);
  if (!m) return;
  promptPrinted = true;
  process.stdout.write(`OPS_MSGRAPH_AUTH_URL=${m[0]}\n`);
  console.error(
    "Open OPS_MSGRAPH_AUTH_URL in a browser (cursor-ide-browser is fine). Do not paste the URL into chat. Waiting for localhost callback…",
  );
}

const out = createInterface({ input: child.stdout });
const err = createInterface({ input: child.stderr });
out.on("line", emitFromLine);
err.on("line", emitFromLine);

const timer = setTimeout(() => {
  console.error(`Timed out after ${timeoutMs}ms waiting for ${authType} login.`);
  child.kill();
}, timeoutMs);

child.on("error", (e) => {
  clearTimeout(timer);
  console.error(e.message);
  process.exit(1);
});

child.on("close", (code) => {
  clearTimeout(timer);
  if (!promptPrinted && code !== 0) {
    if (authType === "browser") {
      console.error(
        "Browser login failed before an auth URL appeared. For personal Microsoft accounts use --authType deviceCode (default for @outlook.com). Ensure the Entra app has Mobile and desktop redirect http://localhost, Allow public client flows, signInAudience AzureADandPersonalMicrosoftAccount, and api.requestedAccessTokenVersion 2.",
      );
    } else {
      console.error(
        "Device-code login failed before a code appeared. Check --appId, --tenant common, and that the Entra app allows personal Microsoft accounts.",
      );
    }
  }
  process.exit(code ?? 1);
});
