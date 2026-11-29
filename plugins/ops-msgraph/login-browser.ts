#!/usr/bin/env node
/**
 * Browser-based m365 login that prints a single machine-readable auth URL for
 * agents (cursor-ide-browser) while keeping the localhost callback server alive.
 *
 * Usage (from the suite checkout):
 *   node plugins/ops-msgraph/login-browser.ts --connectionName you@outlook.com --tenant common
 *   node plugins/ops-msgraph/login-browser.ts --connectionName you@contoso.com --tenant <tenant-id>
 *
 * When the Entra authorize URL appears, this process prints:
 *   OPS_MSGRAPH_AUTH_URL=<url>
 * Open that URL in a browser (IDE browser is fine). MFA/password may still need
 * the user; Accept/consent can often be clicked by the agent. Do not paste tokens
 * into chat.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolveBinary } from "./lib/core/cli.ts";

function argValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const next = argv[i + 1];
  return next && !next.startsWith("-") ? next : undefined;
}

function usage(): never {
  console.error(`Usage: node plugins/ops-msgraph/login-browser.ts --connectionName <email> [options]

Options:
  --connectionName <email>   Required. Name the connection after the account email.
  --appId <id>               Entra app id (else CLIMICROSOFT365_ENTRAAPPID / m365 config).
  --tenant <common|organization|id>  common for personal MSA / multitenant; tenant id for single-tenant. Omit to let m365 default to common.
  --timeoutSec <n>           Give up after n seconds (default 300).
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

const loginArgs = [
  "login",
  "--authType",
  "browser",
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

let urlPrinted = false;
const urlRe = /https:\/\/login\.microsoftonline\.com\/[^\s"']+\/oauth2\/authorize\?[^\s"']+/i;

function emitAuthUrlFromLine(line: string): void {
  if (urlPrinted) return;
  const m = line.match(urlRe);
  if (!m) return;
  urlPrinted = true;
  // Machine-readable for agents; do not paste this URL into chat.
  process.stdout.write(`OPS_MSGRAPH_AUTH_URL=${m[0]}\n`);
  console.error(
    "Open OPS_MSGRAPH_AUTH_URL in a browser (cursor-ide-browser is fine). Do not paste the URL into chat. Waiting for localhost callback…",
  );
}

const out = createInterface({ input: child.stdout });
const err = createInterface({ input: child.stderr });
out.on("line", emitAuthUrlFromLine);
err.on("line", emitAuthUrlFromLine);

const timer = setTimeout(() => {
  console.error(`Timed out after ${timeoutMs}ms waiting for browser login.`);
  child.kill();
}, timeoutMs);

child.on("error", (e) => {
  clearTimeout(timer);
  console.error(e.message);
  process.exit(1);
});

child.on("close", (code) => {
  clearTimeout(timer);
  if (!urlPrinted && code !== 0) {
    console.error(
      "Browser login failed before an auth URL appeared. Ensure the Entra app has Mobile and desktop redirect http://localhost and Allow public client flows.",
    );
  }
  process.exit(code ?? 1);
});
