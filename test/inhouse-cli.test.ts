import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import { inhouseTokenPath } from "../plugins/ops-inhouse/client.ts";
import {
  buildConsoleSnippet,
  CliUsageError,
  parseLoginArgs,
  runLogin,
  startLoopbackReceiver,
  storeTokenFile,
  validateToken,
} from "../plugins/ops-inhouse/login.ts";
import { inhouseTokenRow } from "../scripts/doctor.ts";
import { REPO_ROOT } from "../scripts/lib.ts";
import { formatInhouseStatusReport } from "../scripts/ops.ts";

const tempDirs: string[] = [];

function makeTempOpsHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "inhouse-cli-"));
  tempDirs.push(dir);
  return dir;
}

function makeFakeJwt(payload: Record<string, unknown>, sig = "fakesig"): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.${sig}`;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("inhouse login CLI args and validation", () => {
  it("parses capture modes, --env, --no-open, and rejects conflicting or unknown flags", () => {
    assert.deepEqual(parseLoginArgs([]), {
      mode: "auto",
      exportEnv: false,
      openBrowser: true,
      help: false,
    });
    assert.deepEqual(parseLoginArgs(["--clipboard", "--env"]), {
      mode: "clipboard",
      exportEnv: true,
      openBrowser: true,
      help: false,
    });
    assert.deepEqual(parseLoginArgs(["--listen", "--no-open"]), {
      mode: "listen",
      exportEnv: false,
      openBrowser: false,
      help: false,
    });
    assert.throws(() => parseLoginArgs(["--clipboard", "--stdin"]), CliUsageError);
    assert.throws(() => parseLoginArgs(["--unknown"]), CliUsageError);
  });

  it("validates future JWTs and rejects malformed or expired JWTs", () => {
    const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const validJwt = makeFakeJwt({ sub: "user-1", iat: nowSec - 10, exp: nowSec + 3600 });
    const expiredJwt = makeFakeJwt({ sub: "user-1", iat: nowSec - 7200, exp: nowSec - 60 });

    const res = validateToken(`  "Bearer ${validJwt}"  `, nowMs);
    assert.equal(res.token, validJwt);
    assert.equal(res.meta.valid, true);
    assert.equal(res.meta.expired, false);
    assert.equal(res.meta.expiresInSeconds, 3600);

    assert.throws(() => validateToken("not-a-jwt", nowMs), /Nothing stored/);
    assert.throws(() => validateToken(expiredJwt, nowMs), /already expired/);
  });

  it("stores ~/.ops/inhouse.token with 0600 permissions", () => {
    const opsHome = makeTempOpsHome();
    const env: NodeJS.ProcessEnv = { OPS_HOME: opsHome };
    const jwt = makeFakeJwt({ exp: Math.floor(Date.now() / 1000) + 600 });
    const file = storeTokenFile(jwt, env);
    assert.equal(file, inhouseTokenPath(env));
    assert.equal(readFileSync(file, "utf8").trim(), jwt);

    if (platform() !== "win32") {
      assert.equal(statSync(file).mode & 0o777, 0o600);
      chmodSync(file, 0o644);
      storeTokenFile(jwt, env);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }
  });
});

describe("inhouse login capture modes", () => {
  it("captures via --clipboard without logging the raw token", async () => {
    const opsHome = makeTempOpsHome();
    const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const jwt = makeFakeJwt({ iat: nowSec, exp: nowSec + 1800 });
    const logs: string[] = [];

    const code = await runLogin(["--clipboard"], {
      env: { OPS_HOME: opsHome },
      nowMs: () => nowMs,
      readClipboard: () => `Bearer ${jwt}`,
      log: (line) => logs.push(line),
    });

    assert.equal(code, 0);
    assert.equal(readFileSync(inhouseTokenPath({ OPS_HOME: opsHome }), "utf8").trim(), jwt);
    const combined = logs.join("\n");
    assert.ok(!combined.includes(jwt));
    assert.match(combined, /no harness or read-hub restart needed/i);
  });

  it("captures via --paste --no-open without launching a browser", async () => {
    const opsHome = makeTempOpsHome();
    const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const jwt = makeFakeJwt({ iat: nowSec, exp: nowSec + 1800 });
    let opened = false;
    const logs: string[] = [];

    const code = await runLogin(["--paste", "--no-open"], {
      env: { OPS_HOME: opsHome },
      nowMs: () => nowMs,
      openBrowser: () => {
        opened = true;
      },
      readSecretPrompt: async () => jwt,
      log: (line) => logs.push(line),
    });

    assert.equal(code, 0);
    assert.equal(opened, false);
    assert.equal(readFileSync(inhouseTokenPath({ OPS_HOME: opsHome }), "utf8").trim(), jwt);
    assert.ok(!logs.join("\n").includes(jwt));
  });

  it("captures via --stdin through runLogin without leaking the token", async () => {
    const opsHome = makeTempOpsHome();
    const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const jwt = makeFakeJwt({ iat: nowSec, exp: nowSec + 1800 });
    const logs: string[] = [];

    const code = await runLogin(["--stdin"], {
      env: { OPS_HOME: opsHome },
      nowMs: () => nowMs,
      readStdin: async () => jwt,
      log: (line) => logs.push(line),
    });

    assert.equal(code, 0);
    assert.equal(readFileSync(inhouseTokenPath({ OPS_HOME: opsHome }), "utf8").trim(), jwt);
    assert.ok(!logs.join("\n").includes(jwt));
  });
});

describe("inhouse loopback HTTP receiver", () => {
  it("builds a single-line DevTools console snippet with no token", () => {
    const snippet = buildConsoleSnippet(54321, "nonce_abc");
    assert.ok(!snippet.includes("\n"));
    assert.ok(snippet.includes("localStorage.getItem('accessToken2')"));
    assert.ok(snippet.includes("http://127.0.0.1:54321/callback?nonce=nonce_abc"));
  });

  it("enforces origin, path, method, nonce, size, and JWT guards before completing", async () => {
    const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const validJwt = makeFakeJwt({ sub: "user-1", iat: nowSec, exp: nowSec + 3600 });
    const expiredJwt = makeFakeJwt({ sub: "user-1", iat: nowSec - 7200, exp: nowSec - 60 });

    const receiver = await startLoopbackReceiver({ timeoutMs: 5000, nowMs: () => nowMs });
    try {
      const baseUrl = `http://127.0.0.1:${receiver.port}`;

      // Preflight CORS + Private Network Access from platform.inhouse.ai
      const preflight = await fetch(receiver.url, {
        method: "OPTIONS",
        headers: {
          Origin: "https://platform.inhouse.ai",
          "Access-Control-Request-Private-Network": "true",
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(
        preflight.headers.get("access-control-allow-origin"),
        "https://platform.inhouse.ai",
      );
      assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");

      // Disallowed origin
      const badOrigin = await fetch(receiver.url, {
        method: "POST",
        headers: { Origin: "https://evil.example" },
        body: validJwt,
      });
      assert.equal(badOrigin.status, 403);

      // Wrong path
      const wrongPath = await fetch(
        `${baseUrl}/other?nonce=${encodeURIComponent(receiver.nonce)}`,
        {
          method: "POST",
          body: validJwt,
        },
      );
      assert.equal(wrongPath.status, 404);

      // Wrong method
      const wrongMethod = await fetch(receiver.url, { method: "GET" });
      assert.equal(wrongMethod.status, 405);

      // Missing / wrong nonce
      const missingNonce = await fetch(`${baseUrl}/callback`, {
        method: "POST",
        body: validJwt,
      });
      assert.equal(missingNonce.status, 403);

      const wrongNonce = await fetch(`${baseUrl}/callback?nonce=wrong`, {
        method: "POST",
        body: validJwt,
      });
      assert.equal(wrongNonce.status, 403);

      // Oversized payload (> 16 KiB)
      const oversized = await fetch(receiver.url, {
        method: "POST",
        body: "a".repeat(17 * 1024),
      });
      assert.equal(oversized.status, 413);

      // Malformed / expired token keeps receiver open
      const malformed = await fetch(receiver.url, {
        method: "POST",
        body: "not.a.jwt",
      });
      assert.equal(malformed.status, 400);

      const expired = await fetch(receiver.url, {
        method: "POST",
        body: expiredJwt,
      });
      assert.equal(expired.status, 400);

      // Valid JSON body + x-ops-nonce header succeeds and settles the one-shot receiver
      const ok = await fetch(`${baseUrl}/callback`, {
        method: "POST",
        headers: {
          Origin: "https://platform.inhouse.app",
          "Content-Type": "application/json",
          "x-ops-nonce": receiver.nonce,
        },
        body: JSON.stringify({ token: validJwt, nonce: receiver.nonce }),
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get("access-control-allow-origin"), "https://platform.inhouse.app");
      const settled = await receiver.waitForToken();
      assert.equal(settled.token, validJwt);
      assert.equal(settled.meta.sub, "user-1");
    } finally {
      receiver.close();
    }
  });

  it("rejects with a timeout error when no valid token arrives in time", async () => {
    const receiver = await startLoopbackReceiver({ timeoutMs: 40 });
    await assert.rejects(receiver.waitForToken(), /Timed out/);
  });

  it("completes runLogin --listen --no-open when the console snippet URL receives a valid POST", async () => {
    const opsHome = makeTempOpsHome();
    const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const jwt = makeFakeJwt({ sub: "user-listen", iat: nowSec, exp: nowSec + 3600 });
    const logs: string[] = [];
    let posted = false;

    const loginPromise = runLogin(["--listen", "--no-open"], {
      env: { OPS_HOME: opsHome },
      nowMs: () => nowMs,
      timeoutMs: 5000,
      log: (line) => {
        logs.push(line);
        const match = line.match(/http:\/\/127\.0\.0\.1:\d+\/callback\?nonce=[^\s'"]+/);
        if (match && !posted) {
          posted = true;
          void fetch(match[0], { method: "POST", body: jwt });
        }
      },
    });

    assert.equal(await loginPromise, 0);
    assert.equal(posted, true);
    assert.equal(readFileSync(inhouseTokenPath({ OPS_HOME: opsHome }), "utf8").trim(), jwt);
    assert.ok(!logs.join("\n").includes(jwt));
  });
});

describe("ops inhouse CLI and doctor check", () => {
  it("documents ops inhouse in ops --help and passes flags through ops inhouse login", () => {
    const help = spawnSync(process.execPath, [join(REPO_ROOT, "scripts", "ops.ts"), "--help"], {
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /ops inhouse login/);
    assert.match(help.stdout, /ops inhouse status/);

    const subHelp = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "scripts", "ops.ts"), "inhouse", "--help"],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(subHelp.status, 0);
    assert.match(subHelp.stdout, /ops inhouse login/);
    assert.match(subHelp.stdout, /ops inhouse status/);

    const loginHelp = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "scripts", "ops.ts"), "inhouse", "login", "--help"],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(loginHelp.status, 0);
    assert.match(loginHelp.stdout, /--clipboard/);
    assert.match(loginHelp.stdout, /--stdin/);
  });

  it("runs ops inhouse login --stdin and ops inhouse status end-to-end", () => {
    const opsHome = makeTempOpsHome();
    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = makeFakeJwt({ sub: "user-e2e", iat: nowSec, exp: nowSec + 3600 });
    const env: NodeJS.ProcessEnv = { ...process.env, OPS_HOME: opsHome };
    delete env.INHOUSE_ACCESS_TOKEN;

    const unconfigured = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "scripts", "ops.ts"), "inhouse", "status", "--json"],
      { env, encoding: "utf8", windowsHide: true },
    );
    assert.equal(unconfigured.status, 0);
    const before = JSON.parse(unconfigured.stdout) as { ready: boolean; source: string };
    assert.equal(before.ready, false);
    assert.equal(before.source, "none");

    const login = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "scripts", "ops.ts"), "inhouse", "login", "--stdin"],
      { env, input: `${jwt}\n`, encoding: "utf8", windowsHide: true },
    );
    assert.equal(login.status, 0, login.stderr);
    assert.ok(!login.stdout.includes(jwt));
    assert.ok(!login.stderr.includes(jwt));
    assert.ok(existsSync(join(opsHome, "inhouse.token")));

    const humanStatus = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "scripts", "ops.ts"), "inhouse", "status"],
      { env, encoding: "utf8", windowsHide: true },
    );
    assert.equal(humanStatus.status, 0);
    assert.ok(!humanStatus.stdout.includes(jwt));
    assert.match(humanStatus.stdout, /status\s+ready/);
    assert.match(humanStatus.stdout, /api\.inhouse\.ai/);

    const configured = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "scripts", "ops.ts"), "inhouse", "status", "--json"],
      { env, encoding: "utf8", windowsHide: true },
    );
    assert.equal(configured.status, 0);
    assert.ok(!configured.stdout.includes(jwt));
    const after = JSON.parse(configured.stdout) as {
      ready: boolean;
      source: string;
      host: string;
      expired: boolean;
    };
    assert.equal(after.ready, true);
    assert.equal(after.source, "file");
    assert.equal(after.host, "api.inhouse.ai");
    assert.equal(after.expired, false);
  });

  it("formats status reports and doctor rows across unconfigured, valid, stale-env, expired, and malformed states", () => {
    const opsHome = makeTempOpsHome();
    const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);

    const noneRow = inhouseTokenRow({ OPS_HOME: opsHome }, nowMs);
    assert.equal(noneRow.area, "inhouse");
    assert.equal(noneRow.check, "inhouse token");
    assert.equal(noneRow.status, "WARN");
    assert.equal(noneRow.fix, "ops inhouse login");

    const staleEnvJwt = makeFakeJwt({ iat: nowSec - 7200, exp: nowSec - 60 });
    const freshFileJwt = makeFakeJwt({ iat: nowSec - 10, exp: nowSec + 5400 });
    storeTokenFile(freshFileJwt, { OPS_HOME: opsHome });

    const validRow = inhouseTokenRow(
      { OPS_HOME: opsHome, INHOUSE_ACCESS_TOKEN: staleEnvJwt },
      nowMs,
    );
    assert.equal(validRow.status, "OK");
    assert.match(validRow.detail, /~\/\.ops\/inhouse\.token/);
    assert.match(validRow.detail, /expires in 1h 30m/);
    assert.match(validRow.detail, /stale INHOUSE_ACCESS_TOKEN ignored/);

    const report = formatInhouseStatusReport(
      { OPS_HOME: opsHome, INHOUSE_ACCESS_TOKEN: staleEnvJwt },
      nowMs,
    );
    assert.equal(report.json.ready, true);
    assert.equal(report.json.staleEnvIgnored, true);
    assert.ok(!report.lines.join("\n").includes(freshFileJwt));

    const expiredFileJwt = makeFakeJwt({ iat: nowSec - 7200, exp: nowSec - 120 });
    storeTokenFile(expiredFileJwt, { OPS_HOME: opsHome });
    const expiredRow = inhouseTokenRow({ OPS_HOME: opsHome }, nowMs);
    assert.equal(expiredRow.status, "FAIL");
    assert.match(expiredRow.detail, /expired/);
    assert.equal(expiredRow.fix, "ops inhouse login");

    const malformedRow = inhouseTokenRow(
      { OPS_HOME: makeTempOpsHome(), INHOUSE_ACCESS_TOKEN: "bad.token" },
      nowMs,
    );
    assert.equal(malformedRow.status, "FAIL");
    assert.match(malformedRow.detail, /malformed/);
    assert.equal(malformedRow.fix, "ops inhouse login");
  });
});
