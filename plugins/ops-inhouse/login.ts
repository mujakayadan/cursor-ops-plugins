#!/usr/bin/env node
/**
 * Capture a validated Inhouse accessToken2 JWT and write it to ~/.ops/inhouse.token (mode 0600).
 * Run via `ops inhouse login` or `node plugins/ops-inhouse/login.ts`.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { platform } from "node:os";
import { dirname, join } from "node:path";
import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { type InhouseTokenMetadata, inhouseTokenPath, inspectInhouseToken } from "./client.ts";

const SITE = "https://platform.inhouse.app";
const TOKEN_NAME = "INHOUSE_ACCESS_TOKEN";
const CALLBACK_PATH = "/callback";
const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_LISTEN_TIMEOUT_MS = 180_000;
const ALLOWED_ORIGINS = new Set(["https://platform.inhouse.ai", "https://platform.inhouse.app"]);

const USAGE = `Usage: ops inhouse login [options]

Captures a signed-in Inhouse accessToken2 JWT and stores it in ~/.ops/inhouse.token
(mode 0600). Running tools pick up the fresh token immediately with no restart needed.

Capture modes (pick at most one; default starts the local receiver and TTY paste):
  --listen     start the one-shot 127.0.0.1 callback receiver only (180s timeout)
  --clipboard  read the JWT directly from the OS clipboard
  --stdin      read the JWT from standard input
  --paste      open the browser and read a hidden paste in the terminal

Options:
  --env        also export INHOUSE_ACCESS_TOKEN to the user environment (optional)
  --no-open    do not launch the browser automatically
  -h, --help   show this help`;

export type CaptureMode = "auto" | "listen" | "clipboard" | "stdin" | "paste";

export interface LoginOptions {
  mode: CaptureMode;
  exportEnv: boolean;
  openBrowser: boolean;
  help: boolean;
}

export class CliUsageError extends Error {}

export function parseLoginArgs(argv: string[]): LoginOptions {
  let mode: CaptureMode | undefined;
  let exportEnv = false;
  let openBrowser = true;
  let help = false;

  const setMode = (next: Exclude<CaptureMode, "auto">) => {
    if (mode !== undefined) {
      throw new CliUsageError(
        "Choose only one capture mode (--listen, --clipboard, --stdin, or --paste).",
      );
    }
    mode = next;
  };

  for (const arg of argv) {
    switch (arg) {
      case "-h":
      case "--help":
        help = true;
        break;
      case "--listen":
        setMode("listen");
        break;
      case "--clipboard":
        setMode("clipboard");
        break;
      case "--stdin":
        setMode("stdin");
        break;
      case "--paste":
        setMode("paste");
        break;
      case "--env":
        exportEnv = true;
        break;
      case "--no-open":
        openBrowser = false;
        break;
      default:
        throw new CliUsageError(`Unknown option "${arg}".`);
    }
  }

  return { mode: mode ?? "auto", exportEnv, openBrowser, help };
}

export function normalizeTokenInput(raw: string): string {
  let token = raw.trim();
  if (
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'"))
  ) {
    token = token.slice(1, -1).trim();
  }
  if (token.toLowerCase().startsWith("bearer ")) {
    token = token.slice(7).trim();
  }
  return token;
}

export interface ValidatedToken {
  token: string;
  meta: InhouseTokenMetadata;
}

export function validateToken(raw: string, nowMs = Date.now()): ValidatedToken {
  const token = normalizeTokenInput(raw);
  const meta = inspectInhouseToken(token, nowMs);
  if (!meta.valid) {
    throw new Error(`${meta.reason ?? "Token must look like a JWT"}. Nothing stored.`);
  }
  if (meta.expired) {
    const at = meta.expiresAt ? ` (at ${meta.expiresAt})` : "";
    throw new Error(`Token is already expired${at}. Sign in again and retry. Nothing stored.`);
  }
  return { token, meta };
}

export function formatDuration(seconds: number): string {
  const abs = Math.max(0, Math.floor(Math.abs(seconds)));
  if (abs < 60) return `${abs}s`;
  const mins = Math.floor(abs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 48) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function storeTokenFile(token: string, env: NodeJS.ProcessEnv = process.env): string {
  const file = inhouseTokenPath(env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

/** Single-quote for POSIX shell so `source` cannot expand the JWT. */
function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function setUserEnv(
  name: string,
  value: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const os = platform();
  if (os === "win32") {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "[Environment]::SetEnvironmentVariable($env:__OPS_INHOUSE_NAME, $env:__OPS_INHOUSE_VALUE, 'User')",
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        env: { ...env, __OPS_INHOUSE_NAME: name, __OPS_INHOUSE_VALUE: value },
      },
    );
    if (result.status !== 0) {
      throw new Error(result.stderr || result.stdout || `powershell exited ${result.status}`);
    }
    return null;
  }
  const dir = dirname(inhouseTokenPath(env));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "inhouse.env");
  writeFileSync(file, `export ${name}=${shellSingleQuote(value)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(file, 0o600);
  return file;
}

function openBrowserUrl(url: string): void {
  const os = platform();
  if (os === "win32") {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
  } else if (os === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" });
  } else {
    spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
  }
}

export function readClipboardToken(plat: NodeJS.Platform = platform()): string {
  const attempts: { bin: string; args: string[] }[] =
    plat === "win32"
      ? [
          {
            bin: "powershell.exe",
            args: ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"],
          },
        ]
      : plat === "darwin"
        ? [{ bin: "pbpaste", args: [] }]
        : [
            { bin: "wl-paste", args: ["--no-newline"] },
            { bin: "xclip", args: ["-o", "-selection", "clipboard"] },
            { bin: "xsel", args: ["--clipboard", "--output"] },
          ];

  let lastError: string | undefined;
  let foundBinary = false;
  for (const attempt of attempts) {
    const res = spawnSync(attempt.bin, attempt.args, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
      maxBuffer: MAX_BODY_BYTES * 2,
    });
    if (res.error) {
      const code = (res.error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") continue;
      lastError = res.error.message;
      continue;
    }
    foundBinary = true;
    if (res.status === 0) {
      const text = (res.stdout ?? "").trim();
      if (!text) {
        throw new Error("Clipboard is empty. Copy accessToken2 from DevTools first.");
      }
      return text;
    }
    lastError = (res.stderr || res.stdout || `${attempt.bin} exited ${res.status}`).trim();
  }

  if (!foundBinary) {
    throw new Error(
      "No clipboard command found (install wl-clipboard, xclip, or xsel), or use --stdin / --paste.",
    );
  }
  throw new Error(`Failed to read clipboard: ${lastError ?? "unknown error"}`);
}

async function readStdinToken(stream: NodeJS.ReadableStream = input): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error(`Stdin input exceeds ${MAX_BODY_BYTES} bytes. Nothing stored.`);
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) {
    throw new Error("No token received on stdin. Nothing stored.");
  }
  return text;
}

/** Read a secret without echoing when stdin is a TTY. */
async function readSecret(prompt: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error("cancelled");

  if (input.isTTY && typeof input.setRawMode === "function") {
    output.write(prompt);
    return await new Promise<string>((resolve, reject) => {
      let value = "";
      let done = false;
      input.setRawMode(true);
      input.resume();
      input.setEncoding("utf8");

      const cleanup = (): void => {
        if (done) return;
        done = true;
        input.off("data", onData);
        signal?.removeEventListener("abort", onAbort);
        input.setRawMode(false);
        input.pause();
      };

      const onAbort = (): void => {
        cleanup();
        reject(new Error("cancelled"));
      };

      const onData = (chunk: string): void => {
        for (const char of chunk) {
          if (char === "\n" || char === "\r" || char === "\u0004") {
            cleanup();
            output.write("\n");
            resolve(value);
            return;
          }
          if (char === "\u0003") {
            cleanup();
            output.write("\n");
            reject(new Error("cancelled"));
            return;
          }
          if (char === "\u007f" || char === "\b") {
            value = value.slice(0, -1);
            continue;
          }
          if (char >= " ") value += char;
        }
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      input.on("data", onData);
    });
  }

  const rl = createInterface({ input, output: undefined, terminal: false });
  const onAbort = () => rl.close();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    output.write(prompt);
    return await rl.question("");
  } finally {
    signal?.removeEventListener("abort", onAbort);
    rl.close();
  }
}

export function buildConsoleSnippet(port: number, nonce: string): string {
  const url = `http://127.0.0.1:${port}${CALLBACK_PATH}?nonce=${encodeURIComponent(nonce)}`;
  return `((t)=>t?fetch(${JSON.stringify(url)},{method:'POST',body:t}).then((r)=>r.ok?'Inhouse login complete — return to terminal.':'Login failed: HTTP '+r.status):'Sign in to Inhouse first (accessToken2 missing)')(localStorage.getItem('accessToken2'))`;
}

function nonceMatches(candidate: string | undefined, expected: string): boolean {
  if (!candidate) return false;
  const a = createHash("sha256").update(candidate).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(`${JSON.stringify(payload)}\n`);
}

function rejectRequest(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  payload: Record<string, unknown>,
  maxDrainBytes = MAX_BODY_BYTES * 4,
): void {
  // Drain bounded bodies cleanly with Connection: close; destroying the socket immediately leaves
  // unread loopback bytes in Windows Winsock, triggering TCP RST (ECONNRESET in fetch()).
  let drained = 0;
  let aborted = false;
  req.on("error", () => undefined);
  if (!req.complete) {
    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      drained += chunk.length;
      if (drained > maxDrainBytes) {
        aborted = true;
        req.destroy();
      }
    });
    req.resume();
  }
  res.setHeader("Connection", "close");
  sendJson(res, status, payload);
}

function applySecurityHeaders(req: IncomingMessage, res: ServerResponse): boolean {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Vary", "Origin");

  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (origin !== undefined) {
    if (!ALLOWED_ORIGINS.has(origin)) {
      return false;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  return true;
}

class PayloadTooLargeError extends Error {}

function readLimitedBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const contentLengthHeader = req.headers["content-length"];
    if (contentLengthHeader !== undefined) {
      const len = Number(contentLengthHeader);
      if (!Number.isFinite(len) || len < 0 || len > maxBytes) {
        reject(new PayloadTooLargeError(`Payload exceeds ${maxBytes} bytes.`));
        return;
      }
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(new PayloadTooLargeError(`Payload exceeds ${maxBytes} bytes.`));
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function extractBodyToken(
  rawBody: string,
  contentType: string | undefined,
  expectedNonce: string,
): { rawToken: string; bodyNonceValid: boolean } {
  if (contentType?.toLowerCase().includes("application/json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new Error("Request body is not valid JSON.");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("JSON body must be an object with a token string.");
    }
    const record = parsed as Record<string, unknown>;
    if (record.nonce !== undefined && !nonceMatches(String(record.nonce), expectedNonce)) {
      return { rawToken: "", bodyNonceValid: false };
    }
    if (typeof record.token !== "string") {
      throw new Error("JSON body must include a token string.");
    }
    return { rawToken: record.token, bodyNonceValid: true };
  }
  return { rawToken: rawBody, bodyNonceValid: true };
}

export interface LoopbackReceiver {
  port: number;
  nonce: string;
  url: string;
  snippet: string;
  waitForToken: () => Promise<ValidatedToken>;
  close: () => void;
}

export async function startLoopbackReceiver(options?: {
  timeoutMs?: number;
  nowMs?: () => number;
}): Promise<LoopbackReceiver> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_LISTEN_TIMEOUT_MS;
  const nowMs = options?.nowMs ?? (() => Date.now());
  const nonce = randomBytes(24).toString("base64url");

  let settled = false;
  let resolveToken!: (value: ValidatedToken) => void;
  let rejectToken!: (err: Error) => void;
  const tokenPromise = new Promise<ValidatedToken>((resolve, reject) => {
    resolveToken = resolve;
    rejectToken = reject;
  });
  // Keep callers receiving rejections via waitForToken() without triggering unhandledRejection on early close().
  tokenPromise.catch(() => undefined);

  let timeoutHandle: NodeJS.Timeout | undefined;
  const server = createServer((req, res) => {
    void (async () => {
      if (!applySecurityHeaders(req, res)) {
        rejectRequest(req, res, 403, { ok: false, error: "origin not allowed" });
        return;
      }

      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== CALLBACK_PATH) {
        rejectRequest(req, res, 404, { ok: false, error: "not found" });
        return;
      }

      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Ops-Nonce");
        if (req.headers["access-control-request-private-network"] === "true") {
          res.setHeader("Access-Control-Allow-Private-Network", "true");
        }
        res.statusCode = 204;
        res.end();
        return;
      }

      if (req.method !== "POST") {
        res.setHeader("Allow", "POST, OPTIONS");
        rejectRequest(req, res, 405, { ok: false, error: "method not allowed" });
        return;
      }

      const headerNonce =
        typeof req.headers["x-ops-nonce"] === "string" ? req.headers["x-ops-nonce"] : undefined;
      const providedNonce = url.searchParams.get("nonce") ?? headerNonce;
      if (!nonceMatches(providedNonce, nonce)) {
        rejectRequest(req, res, 403, { ok: false, error: "invalid or missing nonce" });
        return;
      }

      if (settled) {
        rejectRequest(req, res, 409, { ok: false, error: "login already completed" });
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readLimitedBody(req, MAX_BODY_BYTES);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          rejectRequest(req, res, 413, { ok: false, error: err.message });
          return;
        }
        rejectRequest(req, res, 400, { ok: false, error: "failed to read request body" });
        return;
      }

      let validated: ValidatedToken;
      try {
        const { rawToken, bodyNonceValid } = extractBodyToken(
          rawBody,
          req.headers["content-type"],
          nonce,
        );
        if (!bodyNonceValid) {
          rejectRequest(req, res, 403, { ok: false, error: "invalid or missing nonce" });
          return;
        }
        validated = validateToken(rawToken, nowMs());
      } catch (err) {
        rejectRequest(req, res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "invalid token",
        });
        return;
      }

      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      res.setHeader("Connection", "close");
      res.once("finish", () => {
        server.close();
        server.closeIdleConnections?.();
        server.unref();
      });
      sendJson(res, 200, { ok: true, expiresAt: validated.meta.expiresAt });
      resolveToken(validated);
    })();
  });

  const closeServer = (): void => {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    server.close();
    server.closeAllConnections?.();
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    closeServer();
    throw new Error("Failed to bind loopback callback receiver.");
  }

  timeoutHandle = setTimeout(() => {
    if (settled) return;
    settled = true;
    closeServer();
    rejectToken(
      new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for Inhouse token.`),
    );
  }, timeoutMs);
  timeoutHandle.unref?.();

  const url = `http://127.0.0.1:${addr.port}${CALLBACK_PATH}?nonce=${encodeURIComponent(nonce)}`;
  const snippet = buildConsoleSnippet(addr.port, nonce);

  return {
    port: addr.port,
    nonce,
    url,
    snippet,
    waitForToken: () => tokenPromise,
    close: () => {
      if (!settled) {
        settled = true;
        closeServer();
        rejectToken(new Error("cancelled"));
        return;
      }
      closeServer();
    },
  };
}

export interface LoginDeps {
  env?: NodeJS.ProcessEnv;
  nowMs?: () => number;
  timeoutMs?: number;
  readClipboard?: () => string;
  readStdin?: () => Promise<string>;
  readSecretPrompt?: (prompt: string, signal?: AbortSignal) => Promise<string>;
  openBrowser?: (url: string) => void;
  isTTY?: boolean;
  log?: (line: string) => void;
}

async function captureAutoOrListen(
  opts: LoginOptions,
  deps: Required<
    Pick<LoginDeps, "nowMs" | "timeoutMs" | "readSecretPrompt" | "openBrowser" | "isTTY" | "log">
  >,
): Promise<ValidatedToken> {
  if (opts.openBrowser) {
    deps.log(`Opening ${SITE} …`);
    deps.openBrowser(SITE);
  }
  const receiver = await startLoopbackReceiver({ timeoutMs: deps.timeoutMs, nowMs: deps.nowMs });
  const timeoutSec = Math.round(deps.timeoutMs / 1000);
  const acceptPaste = opts.mode === "auto" && deps.isTTY;

  deps.log(`
Sign in at ${SITE} if needed, then either:
1. Run this 1-line snippet in browser DevTools Console (sends accessToken2 directly to localhost; expires in ${timeoutSec}s):
   ${receiver.snippet}
${
  acceptPaste
    ? `2. Or copy accessToken2 (DevTools → Application → Local Storage) and paste it below (input is hidden).`
    : `2. Or rerun with --clipboard, --paste, or --stdin.`
}
Never paste the token into chat.
`);

  if (!acceptPaste) {
    try {
      return await receiver.waitForToken();
    } catch (err) {
      receiver.close();
      throw err;
    }
  }

  const ac = new AbortController();
  const httpWait = receiver.waitForToken().then((validated) => {
    ac.abort();
    return validated;
  });
  const pasteWait = deps
    .readSecretPrompt(`${TOKEN_NAME}: `, ac.signal)
    .then((raw) => validateToken(raw, deps.nowMs()))
    .then((validated) => {
      receiver.close();
      return validated;
    });

  // Prevent unhandled rejection if the losing branch rejects after abort/close.
  httpWait.catch(() => undefined);
  pasteWait.catch(() => undefined);

  try {
    return await Promise.race([httpWait, pasteWait]);
  } catch (err) {
    ac.abort();
    receiver.close();
    throw err;
  }
}

export async function runLogin(argv: string[], deps: LoginDeps = {}): Promise<number> {
  let opts: LoginOptions;
  try {
    opts = parseLoginArgs(argv);
  } catch (err) {
    console.error(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 64;
  }

  const log = deps.log ?? ((line: string) => console.log(line));
  if (opts.help) {
    log(USAGE);
    return 0;
  }

  const env = deps.env ?? process.env;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const timeoutMs = deps.timeoutMs ?? DEFAULT_LISTEN_TIMEOUT_MS;
  const readClipboard = deps.readClipboard ?? (() => readClipboardToken());
  const readStdin = deps.readStdin ?? (() => readStdinToken());
  const readSecretPrompt = deps.readSecretPrompt ?? readSecret;
  const openBrowser = deps.openBrowser ?? openBrowserUrl;
  const isTTY = deps.isTTY ?? Boolean(input.isTTY);

  let validated: ValidatedToken;
  switch (opts.mode) {
    case "clipboard":
      validated = validateToken(readClipboard(), nowMs());
      break;
    case "stdin":
      validated = validateToken(await readStdin(), nowMs());
      break;
    case "paste": {
      if (opts.openBrowser) {
        log(`Opening ${SITE} …`);
        openBrowser(SITE);
      }
      log(
        `\nSign in if needed, then copy accessToken2 from DevTools → Application → Local Storage.\nPaste it below (input is hidden). Never paste the token into chat.\n`,
      );
      validated = validateToken(await readSecretPrompt(`${TOKEN_NAME}: `), nowMs());
      break;
    }
    case "listen":
    case "auto":
      validated = await captureAutoOrListen(opts, {
        nowMs,
        timeoutMs,
        readSecretPrompt,
        openBrowser,
        isTTY,
        log,
      });
      break;
    default: {
      const unhandled: never = opts.mode;
      throw new Error(`Unsupported mode: ${String(unhandled)}`);
    }
  }

  const tokenFile = storeTokenFile(validated.token, env);
  const ttlNote =
    validated.meta.expiresInSeconds !== null && validated.meta.expiresAt
      ? ` (expires ${validated.meta.expiresAt}, in ${formatDuration(validated.meta.expiresInSeconds)})`
      : "";
  log(
    `Stored validated Inhouse token in ${tokenFile} (mode 0600)${ttlNote}.\nTakes effect immediately — no harness or read-hub restart needed.`,
  );

  if (opts.exportEnv) {
    const envFile = setUserEnv(TOKEN_NAME, validated.token, env);
    if (envFile) {
      log(
        `Also wrote ${envFile} (mode 0600). Source it in your shell profile if external processes read ${TOKEN_NAME}.`,
      );
    } else {
      log(`Also exported ${TOKEN_NAME} in your Windows user environment.`);
    }
  }

  return 0;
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
