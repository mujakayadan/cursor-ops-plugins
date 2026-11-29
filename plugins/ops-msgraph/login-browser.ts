#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
/**
 * Interactive m365 login that prints machine-readable prompts for agents
 * (cursor-ide-browser) without pasting secrets into chat.
 *
 * Browser mode (default) runs a suite-owned MSAL v2 authorize + localhost
 * callback, then writes the m365 connection + MSAL cache. It does not use
 * m365's built-in browser login, which builds a v1 authorize URL and fails
 * personal-MSA token exchange (AADSTS500202).
 *
 * Usage (from the suite checkout):
 *   node plugins/ops-msgraph/login-browser.ts --connectionName you@outlook.com --tenant common
 *   node plugins/ops-msgraph/login-browser.ts --connectionName you@contoso.com --tenant <tenant-id>
 *
 * Browser stdout:  OPS_MSGRAPH_AUTH_URL=<authorize-url>
 * Device-code stdout (fallback): OPS_MSGRAPH_DEVICE_URL=… and OPS_MSGRAPH_DEVICE_CODE=…
 * Do not paste those lines into chat. MFA/password stay with the user.
 */
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { resolveBinary } from "./lib/core/cli.ts";

const GRAPH = "https://graph.microsoft.com";
const SCOPES = [`${GRAPH}/.default`, "openid", "profile", "offline_access"];
const CONNECTION_PATH = join(homedir(), ".cli-m365-connection.json");
const ALL_CONNECTIONS_PATH = join(homedir(), ".cli-m365-all-connections.json");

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
  --appId <id>                          Entra app id (else CLIMICROSOFT365_ENTRAAPPID / m365 clientId config).
  --tenant <common|organization|id>     common for personal MSA / multitenant; tenant id for single-tenant. Defaults to common.
  --authType <browser|deviceCode>       browser (default, suite MSAL v2) or deviceCode (m365 fallback).
  --timeoutSec <n>                      Give up after n seconds (default 300).
`);
  process.exit(2);
}

function decodeJwt(token: string): Record<string, unknown> {
  const part = token.split(".")[1];
  if (!part) throw new Error("Access token is not a JWT.");
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
}

function m365PackageRoot(): string {
  const { prefixArgs } = resolveBinary("m365");
  const entry = prefixArgs[0];
  if (!entry) throw new Error("Could not resolve m365 JS entry. Run `ops setup ops-msgraph`.");
  let dir = dirname(entry);
  for (let i = 0; i < 8; i++) {
    const pkgPath = join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string };
        if (pkg.name === "@pnp/cli-microsoft365") return dir;
      } catch {
        /* keep walking */
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("Could not find @pnp/cli-microsoft365 next to the m365 binary.");
}

function readConfigClientId(): string | undefined {
  const path = join(homedir(), ".config", "configstore", "cli-m365-config.json");
  if (!existsSync(path)) return undefined;
  try {
    const cfg = JSON.parse(readFileSync(path, "utf8")) as { clientId?: string };
    return cfg.clientId?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function openBrowser(url: string): void {
  if (process.env.OPS_MSGRAPH_NO_OPEN === "1") return;
  if (process.platform === "win32") {
    execFile("cmd", ["/c", "start", "", url], { windowsHide: true });
  } else if (process.platform === "darwin") {
    execFile("open", [url]);
  } else {
    execFile("xdg-open", [url]);
  }
}

function readConnections(): Array<Record<string, unknown>> {
  if (!existsSync(ALL_CONNECTIONS_PATH)) return [];
  try {
    const raw = JSON.parse(readFileSync(ALL_CONNECTIONS_PATH, "utf8")) as unknown;
    return Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

function writeConnection(connection: Record<string, unknown>): void {
  const name = connection.name;
  const identityId = connection.identityId;
  const appId = connection.appId;
  const tenant = connection.tenant;
  let all = readConnections().filter(
    (c) =>
      !(c.identityId === identityId && c.appId === appId && c.tenant === tenant) && c.name !== name,
  );
  for (const c of all) c.active = false;
  all = [connection, ...all];
  writeFileSync(CONNECTION_PATH, JSON.stringify(connection), "utf8");
  writeFileSync(ALL_CONNECTIONS_PATH, JSON.stringify(all), "utf8");
}

async function loginBrowserV2(opts: {
  connectionName: string;
  appId: string;
  tenant: string;
  timeoutMs: number;
}): Promise<void> {
  const root = m365PackageRoot();
  const require = createRequire(join(root, "package.json"));
  const { PublicClientApplication } = require("@azure/msal-node") as {
    PublicClientApplication: new (
      config: object,
    ) => {
      getAuthCodeUrl: (req: object) => Promise<string>;
      acquireTokenByCode: (req: object) => Promise<{
        accessToken: string;
        expiresOn: Date | null;
      } | null>;
    };
  };
  const { msalCachePlugin } = await import(
    pathToFileURL(join(root, "dist/auth/msalCachePlugin.js")).href
  );
  const cachePlugin = await (
    msalCachePlugin as { getCachePlugin: () => Promise<object> }
  ).getCachePlugin();

  const pca = new PublicClientApplication({
    auth: {
      clientId: opts.appId,
      authority: `https://login.microsoftonline.com/${opts.tenant}`,
    },
    cache: { cachePlugin },
  });

  let settleCode!: (value: { code: string } | { error: string }) => void;
  const codePromise = new Promise<{ code: string } | { error: string }>((resolve) => {
    settleCode = resolve;
  });

  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");
      const errorDescription =
        url.searchParams.get("error_description") ?? error ?? "invalid request";
      if (code) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          "<html><body><p><b>You have logged into ops-msgraph.</b></p><p>You can close this window.</p></body></html>",
        );
        settleCode({ code });
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<html><body><p>Sign-in failed.</p><p>${errorDescription}</p></body></html>`);
      settleCode({ error: errorDescription });
    } catch (e) {
      settleCode({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Could not bind localhost for the OAuth callback."));
        return;
      }
      resolve(addr.port);
    });
  });

  const redirectUri = `http://localhost:${port}`;
  const authCodeUrl = await pca.getAuthCodeUrl({
    scopes: SCOPES,
    redirectUri,
    prompt: "select_account",
  });

  process.stdout.write(`OPS_MSGRAPH_AUTH_URL=${authCodeUrl}\n`);
  console.error(
    "Open OPS_MSGRAPH_AUTH_URL in a browser (cursor-ide-browser is fine). Do not paste the URL into chat. Waiting for localhost callback…",
  );
  openBrowser(authCodeUrl);

  let result: { code: string } | { error: string };
  try {
    result = await Promise.race([
      codePromise,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`Timed out after ${opts.timeoutMs}ms waiting for browser login.`)),
          opts.timeoutMs,
        ),
      ),
    ]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (!("code" in result) || !result.code) {
    throw new Error(
      ("error" in result ? result.error : undefined) ??
        "Browser login returned no authorization code.",
    );
  }

  const token = await pca.acquireTokenByCode({
    code: result.code,
    scopes: SCOPES,
    redirectUri,
  });
  if (!token?.accessToken) throw new Error("MSAL returned no access token.");

  const claims = decodeJwt(token.accessToken);
  const identityName = String(
    claims.preferred_username ?? claims.upn ?? claims.unique_name ?? claims.email ?? "",
  );
  const identityId = String(claims.oid ?? claims.sub ?? opts.appId);
  const identityTenantId = String(claims.tid ?? "");

  writeConnection({
    active: true,
    authType: "browser",
    certificateType: 0,
    tenant: opts.tenant,
    cloudType: "Public",
    accessTokens: {
      [GRAPH]: {
        expiresOn: token.expiresOn,
        accessToken: token.accessToken,
      },
    },
    name: opts.connectionName,
    identityName,
    identityId,
    identityTenantId,
    appId: opts.appId,
  });

  console.error(`Signed in as ${identityName || identityId} (${opts.connectionName}).`);
}

function loginDeviceCode(opts: {
  connectionName: string;
  appId: string;
  tenant: string;
  timeoutMs: number;
}): Promise<number> {
  return new Promise((resolve, reject) => {
    const loginArgs = [
      "login",
      "--authType",
      "deviceCode",
      "--connectionName",
      opts.connectionName,
      "--appId",
      opts.appId,
      "--tenant",
      opts.tenant,
      "--debug",
    ];
    const { command, prefixArgs } = resolveBinary("m365");
    const child = spawn(command, [...prefixArgs, ...loginArgs], {
      env: { ...process.env, NO_COLOR: "1", CLIMICROSOFT365_NOUPDATE: "1" },
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let promptPrinted = false;
    const deviceRe =
      /(?:open the page|browse to)\s+(https:\/\/(?:www\.)?(?:microsoft\.com\/devicelogin|aka\.ms\/devicelogin))\s+and enter the code\s+([A-Z0-9]{8,})\s+to authenticate/i;

    const onLine = (line: string) => {
      if (promptPrinted) return;
      const m = line.match(deviceRe);
      if (!m) return;
      promptPrinted = true;
      process.stdout.write(`OPS_MSGRAPH_DEVICE_URL=${m[1]}\n`);
      process.stdout.write(`OPS_MSGRAPH_DEVICE_CODE=${m[2]}\n`);
      console.error(
        "Open OPS_MSGRAPH_DEVICE_URL, enter OPS_MSGRAPH_DEVICE_CODE (cursor-ide-browser is fine). Do not paste the code into chat. Waiting for device login…",
      );
    };

    const out = createInterface({ input: child.stdout });
    const err = createInterface({ input: child.stderr });
    out.on("line", onLine);
    err.on("line", onLine);

    const timer = setTimeout(() => {
      console.error(`Timed out after ${opts.timeoutMs}ms waiting for deviceCode login.`);
      child.kill();
    }, opts.timeoutMs);

    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (!promptPrinted && code !== 0) {
        console.error(
          "Device-code login failed before a code appeared. Check --appId, --tenant common, and that the Entra app allows personal Microsoft accounts.",
        );
      }
      resolve(code ?? 1);
    });
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) usage();

  const connectionName = argValue(argv, "--connectionName");
  if (!connectionName?.trim()) usage();

  const appId =
    argValue(argv, "--appId") ??
    process.env.CLIMICROSOFT365_ENTRAAPPID?.trim() ??
    readConfigClientId();
  if (!appId) {
    console.error(
      "Missing --appId (or CLIMICROSOFT365_ENTRAAPPID / m365 clientId config). Create an Entra app (msgraph-setup) and pass --appId.",
    );
    process.exit(2);
  }

  const tenant =
    argValue(argv, "--tenant") ?? process.env.CLIMICROSOFT365_TENANT?.trim() ?? "common";
  const timeoutSec = Number(argValue(argv, "--timeoutSec") ?? "300");
  const timeoutMs = Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec * 1000 : 300_000;
  const authTypeArg = argValue(argv, "--authType");
  const authType = authTypeArg === "deviceCode" ? "deviceCode" : "browser";

  // m365 login refuses duplicate connection names; replace in place.
  const existing = readConnections().find((c) => c.name === connectionName.trim());
  if (existing) {
    const { command, prefixArgs } = resolveBinary("m365");
    await new Promise<void>((resolve) => {
      const child = spawn(
        command,
        [...prefixArgs, "connection", "remove", "--name", connectionName.trim(), "--force"],
        {
          env: { ...process.env, NO_COLOR: "1", CLIMICROSOFT365_NOUPDATE: "1" },
          shell: false,
          windowsHide: true,
          stdio: "ignore",
        },
      );
      child.on("close", () => resolve());
      child.on("error", () => resolve());
    });
  }

  if (authType === "deviceCode") {
    const code = await loginDeviceCode({
      connectionName: connectionName.trim(),
      appId,
      tenant,
      timeoutMs,
    });
    process.exit(code);
  }

  try {
    await loginBrowserV2({
      connectionName: connectionName.trim(),
      appId,
      tenant,
      timeoutMs,
    });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    console.error(
      "Browser MSAL v2 login failed. Ensure the Entra app has Mobile and desktop redirect http://localhost, Allow public client flows, signInAudience AzureADandPersonalMicrosoftAccount, and api.requestedAccessTokenVersion 2. Or retry with --authType deviceCode.",
    );
    process.exit(1);
  }
}

await main();
