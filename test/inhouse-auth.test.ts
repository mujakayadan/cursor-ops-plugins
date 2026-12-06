import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";
import {
  getMetadata,
  inhouseStatus,
  inhouseTokenPath,
  inspectInhouseToken,
  replyToThread,
  resolveInhouseToken,
} from "../plugins/ops-inhouse/client.ts";
import { ToolError } from "../plugins/ops-inhouse/lib/core/schema-helpers.ts";
import inhouse from "../plugins/ops-inhouse/provider.ts";

function makeJwt(
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: "HS256", typ: "JWT" },
): string {
  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${h}.${p}.sig123`;
}

function withTempOpsHome(fn: (home: string) => void | Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "inhouse-auth-test-"));
  return Promise.resolve(fn(home)).finally(() => {
    rmSync(home, { recursive: true, force: true });
  });
}

describe("inhouseTokenPath", () => {
  it("resolves inhouse.token under OPS_HOME when provided", () => {
    const customHome = join(tmpdir(), "custom-ops-home");
    assert.equal(inhouseTokenPath({ OPS_HOME: customHome }), join(customHome, "inhouse.token"));
  });
});

describe("inspectInhouseToken", () => {
  it("decodes valid JWT metadata without exposing the raw token", () => {
    const nowMs = 1_700_000_000_000;
    const iat = 1_699_999_000;
    const exp = 1_700_003_600;
    const token = makeJwt({ sub: "user_abc", iat, exp, email: "hidden@example.com" });
    const meta = inspectInhouseToken(`  Bearer ${token} \n`, nowMs);

    assert.deepEqual(meta, {
      valid: true,
      expired: false,
      expiresAt: new Date(exp * 1000).toISOString(),
      expiresInSeconds: 3600,
      exp,
      iat,
      sub: "user_abc",
      reason: null,
    });
    const serialized = JSON.stringify(meta);
    assert.equal(serialized.includes(token), false);
    assert.equal(serialized.includes("hidden@example.com"), false);
  });

  it("marks tokens at or past exp as expired", () => {
    const nowMs = 1_700_000_000_000;
    const atBoundary = makeJwt({ exp: 1_700_000_000 });
    const past = makeJwt({ exp: 1_699_999_940 });

    const bMeta = inspectInhouseToken(atBoundary, nowMs);
    assert.equal(bMeta.valid, true);
    assert.equal(bMeta.expired, true);
    assert.equal(bMeta.expiresInSeconds, 0);

    const pMeta = inspectInhouseToken(past, nowMs);
    assert.equal(pMeta.valid, true);
    assert.equal(pMeta.expired, true);
    assert.equal(pMeta.expiresInSeconds, -60);
  });

  it("accepts valid JWTs without an exp claim as non-expired", () => {
    const token = makeJwt({ sub: "user_no_exp" });
    const meta = inspectInhouseToken(token, 1_700_000_000_000);
    assert.equal(meta.valid, true);
    assert.equal(meta.expired, false);
    assert.equal(meta.expiresAt, null);
    assert.equal(meta.expiresInSeconds, null);
    assert.equal(meta.sub, "user_no_exp");
  });

  it("rejects malformed JWTs and invalid claims", () => {
    for (const bad of [
      "",
      "   ",
      "not-a-jwt",
      "a.b",
      "a.b.c.d",
      "!!!.bbb.ccc",
      "a.e30.sig", // 1-char segment (4n+1)
      `${Buffer.from("[]").toString("base64url")}.${Buffer.from("{}").toString("base64url")}.sig`,
      `${Buffer.from("{}").toString("base64url")}.${Buffer.from("[]").toString("base64url")}.sig`,
      makeJwt({ exp: "soon" }),
      makeJwt({ iat: "now" }),
      makeJwt({ exp: 1e20 }),
    ]) {
      const meta = inspectInhouseToken(bad);
      assert.equal(meta.valid, false, `expected invalid for ${bad}`);
      assert.ok(meta.reason);
    }
  });
});

describe("resolveInhouseToken and inhouseStatus", () => {
  it("prefers a valid token file over an expired or malformed parent env token", async () => {
    await withTempOpsHome((home) => {
      const nowMs = 1_700_000_000_000;
      const expiredEnv = makeJwt({ sub: "user_old", iat: 1_699_990_000, exp: 1_699_999_000 });
      const freshFile = makeJwt({ sub: "user_new", iat: 1_700_000_000, exp: 1_700_007_200 });
      writeFileSync(join(home, "inhouse.token"), `${freshFile}\n`, "utf8");

      const res = resolveInhouseToken({ OPS_HOME: home, INHOUSE_ACCESS_TOKEN: expiredEnv }, nowMs);
      assert.equal(res.ready, true);
      assert.equal(res.source, "file");
      assert.equal(res.staleEnvIgnored, true);
      assert.equal(res.expired, false);
      assert.equal(res.sub, "user_new");
      assert.equal(res.expiresInSeconds, 7200);
      assert.equal(JSON.stringify(res).includes(freshFile), false);

      const status = inhouseStatus({ OPS_HOME: home, INHOUSE_ACCESS_TOKEN: expiredEnv }, nowMs);
      assert.deepEqual(status, {
        ready: true,
        host: "api.inhouse.ai",
        source: "file",
        expired: false,
        expiresAt: new Date(1_700_007_200 * 1000).toISOString(),
        expiresInSeconds: 7200,
        staleEnvIgnored: true,
      });

      const malformedStatus = inhouseStatus(
        { OPS_HOME: home, INHOUSE_ACCESS_TOKEN: "stale-garbage" },
        nowMs,
      );
      assert.equal(malformedStatus.ready, true);
      assert.equal(malformedStatus.source, "file");
      assert.equal(malformedStatus.staleEnvIgnored, true);
    });
  });

  it("prefers a newer valid token file over an older valid env token without restart", async () => {
    await withTempOpsHome((home) => {
      const nowMs = 1_700_000_000_000;
      const olderEnv = makeJwt({ sub: "user_1", iat: 1_699_999_000, exp: 1_700_001_000 });
      const newerFile = makeJwt({ sub: "user_1", iat: 1_700_000_000, exp: 1_700_010_000 });
      const env = { OPS_HOME: home, INHOUSE_ACCESS_TOKEN: olderEnv };

      assert.equal(inhouseStatus(env, nowMs).source, "env");
      assert.equal(inhouseStatus(env, nowMs).staleEnvIgnored, false);

      // Simulate `ops inhouse login` writing a fresh token file while process env is unchanged.
      writeFileSync(join(home, "inhouse.token"), newerFile, "utf8");
      const after = inhouseStatus(env, nowMs);
      assert.equal(after.ready, true);
      assert.equal(after.source, "file");
      assert.equal(after.staleEnvIgnored, true);
      assert.equal(after.expiresInSeconds, 10_000);
    });
  });

  it("keeps env when env is valid and newer than file", async () => {
    await withTempOpsHome((home) => {
      const nowMs = 1_700_000_000_000;
      const olderFile = makeJwt({ iat: 1_699_998_000, exp: 1_700_001_000 });
      const newerEnv = makeJwt({ iat: 1_700_000_000, exp: 1_700_005_000 });
      writeFileSync(join(home, "inhouse.token"), olderFile, "utf8");

      const status = inhouseStatus({ OPS_HOME: home, INHOUSE_ACCESS_TOKEN: newerEnv }, nowMs);
      assert.equal(status.ready, true);
      assert.equal(status.source, "env");
      assert.equal(status.staleEnvIgnored, false);
      assert.equal(status.expiresInSeconds, 5000);
    });
  });

  it("reports ready: false when token is missing, expired, or API URL is invalid", async () => {
    await withTempOpsHome((home) => {
      const nowMs = 1_700_000_000_000;
      const expired = makeJwt({ exp: 1_699_999_000 });

      const missing = inhouseStatus({ OPS_HOME: home }, nowMs);
      assert.deepEqual(missing, {
        ready: false,
        host: null,
        source: "none",
        expired: false,
        expiresAt: null,
        expiresInSeconds: null,
        staleEnvIgnored: false,
      });

      writeFileSync(join(home, "inhouse.token"), expired, "utf8");
      const expiredStatus = inhouseStatus({ OPS_HOME: home }, nowMs);
      assert.equal(expiredStatus.ready, false);
      assert.equal(expiredStatus.host, "api.inhouse.ai");
      assert.equal(expiredStatus.source, "file");
      assert.equal(expiredStatus.expired, true);
      assert.equal(expiredStatus.expiresInSeconds, -1000);

      const badUrl = inhouseStatus(
        {
          OPS_HOME: home,
          INHOUSE_ACCESS_TOKEN: makeJwt({ exp: 1_700_005_000 }),
          INHOUSE_API_URL: "http://api.inhouse.ai",
        },
        nowMs,
      );
      assert.equal(badUrl.ready, false);
      assert.equal(badUrl.host, null);
    });
  });
});

describe("api() and replyToThread() auth enforcement and remediation", () => {
  it("fails fast in api() and replyToThread() on missing or expired tokens without network calls", async () => {
    await withTempOpsHome(async (home) => {
      const origFetch = globalThis.fetch;
      const origWs = globalThis.WebSocket;
      let fetchCalls = 0;
      let wsCalls = 0;

      globalThis.fetch = (async () => {
        fetchCalls += 1;
        return new Response("unexpected", { status: 500 });
      }) as typeof fetch;

      globalThis.WebSocket = class {
        constructor() {
          wsCalls += 1;
        }
      } as unknown as typeof WebSocket;

      try {
        await assert.rejects(
          () => getMetadata({ OPS_HOME: home }),
          (err: unknown) =>
            err instanceof ToolError &&
            err.message.includes("ops inhouse login") &&
            err.message.includes("~/.ops/inhouse.token") &&
            err.message.includes("no restart needed") &&
            err.message.includes("Never paste the token into chat"),
        );

        const expiredToken = makeJwt({ exp: Math.floor(Date.now() / 1000) - 60 });
        const env = { OPS_HOME: home, INHOUSE_ACCESS_TOKEN: expiredToken };

        await assert.rejects(
          () => getMetadata(env),
          (err: unknown) =>
            err instanceof ToolError &&
            err.message.includes("expired") &&
            err.message.includes("ops inhouse login") &&
            err.message.includes("INHOUSE_ACCESS_TOKEN") &&
            !err.message.includes(expiredToken),
        );

        await assert.rejects(
          () => replyToThread("12345678-1234-1234-1234-123456789012", "hello", undefined, env),
          (err: unknown) =>
            err instanceof ToolError &&
            err.message.includes("expired") &&
            err.message.includes("ops inhouse login") &&
            !err.message.includes(expiredToken),
        );

        const malformedEnv = { OPS_HOME: home, INHOUSE_ACCESS_TOKEN: "not-a-jwt" };
        await assert.rejects(
          () => getMetadata(malformedEnv),
          (err: unknown) =>
            err instanceof ToolError &&
            err.message.includes("malformed") &&
            err.message.includes("ops inhouse login"),
        );

        assert.equal(fetchCalls, 0);
        assert.equal(wsCalls, 0);
      } finally {
        globalThis.fetch = origFetch;
        globalThis.WebSocket = origWs;
      }
    });
  });

  it("uses the fresh token file when env token is expired, and enriches 401/403 ToolErrors", async () => {
    await withTempOpsHome(async (home) => {
      const nowSec = Math.floor(Date.now() / 1000);
      const staleEnv = makeJwt({ sub: "old", iat: nowSec - 7200, exp: nowSec - 60 });
      const freshFile = makeJwt({ sub: "new", iat: nowSec, exp: nowSec + 3600 });
      writeFileSync(join(home, "inhouse.token"), freshFile, "utf8");

      const origFetch = globalThis.fetch;
      const seenAuth: string[] = [];
      let nextStatus = 200;

      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string> | undefined;
        seenAuth.push(headers?.Authorization ?? "");
        if (nextStatus === 200) {
          return new Response(
            JSON.stringify({ user_id: "u_1", first_name: "Ada", subscription_status: "active" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ message: "token revoked" }), {
          status: nextStatus,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      try {
        const env = { OPS_HOME: home, INHOUSE_ACCESS_TOKEN: staleEnv };
        const profile = await getMetadata(env);
        assert.equal(profile.userId, "u_1");
        assert.equal(seenAuth[0], `Bearer ${freshFile}`);

        for (const status of [401, 403]) {
          nextStatus = status;
          await assert.rejects(
            () => getMetadata(env),
            (err: unknown) =>
              err instanceof ToolError &&
              err.message.includes(String(status)) &&
              err.message.includes("token revoked") &&
              err.message.includes("ops inhouse login") &&
              err.message.includes("~/.ops/inhouse.token") &&
              err.message.includes("no restart needed") &&
              err.message.includes("INHOUSE_ACCESS_TOKEN") &&
              err.message.includes("Never paste the token into chat") &&
              !err.message.includes(freshFile) &&
              !err.message.includes(staleEnv),
          );
        }

        nextStatus = 500;
        await assert.rejects(
          () => getMetadata(env),
          (err: unknown) =>
            err instanceof ToolError &&
            err.message.includes("returned 500") &&
            !err.message.includes("ops inhouse login"),
        );
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it("picks up live token file in replyToThread and enriches auth rejections", async () => {
    await withTempOpsHome(async (home) => {
      const nowSec = Math.floor(Date.now() / 1000);
      const staleEnv = makeJwt({ sub: "old", exp: nowSec - 10 });
      const freshFile = makeJwt({ sub: "new", exp: nowSec + 3600 });
      writeFileSync(join(home, "inhouse.token"), freshFile, "utf8");

      const origWs = globalThis.WebSocket;
      const connectedUrls: string[] = [];
      let rejectAuth = false;

      class FakeWebSocket {
        private listeners = new Map<string, ((ev: { data?: string }) => void)[]>();
        constructor(url: string) {
          connectedUrls.push(url);
          queueMicrotask(() => {
            this.emit("open", {});
          });
        }
        addEventListener(type: string, cb: (ev: { data?: string }) => void): void {
          const list = this.listeners.get(type) ?? [];
          list.push(cb);
          this.listeners.set(type, list);
        }
        send(raw: string): void {
          const frame = JSON.parse(raw) as { trigger_ws_message_id: string };
          queueMicrotask(() => {
            if (rejectAuth) {
              this.emit("message", {
                data: JSON.stringify({
                  action: "chat/add-message",
                  trigger_ws_message_id: frame.trigger_ws_message_id,
                  payload: { error: "401 Unauthorized: expired token" },
                }),
              });
              return;
            }
            this.emit("message", {
              data: JSON.stringify({
                action: "chat/message-added",
                trigger_ws_message_id: frame.trigger_ws_message_id,
              }),
            });
          });
        }
        close(): void {}
        private emit(type: string, ev: { data?: string }): void {
          for (const cb of this.listeners.get(type) ?? []) cb(ev);
        }
      }

      globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;

      try {
        const env = { OPS_HOME: home, INHOUSE_ACCESS_TOKEN: staleEnv };
        const res = await replyToThread(
          "12345678-1234-1234-1234-123456789012",
          "test reply",
          undefined,
          env,
        );
        assert.equal(res.acknowledged, true);
        assert.equal(
          connectedUrls[0],
          `wss://api.inhouse.ai/ws?token=${encodeURIComponent(freshFile)}`,
        );

        rejectAuth = true;
        await assert.rejects(
          () => replyToThread("12345678-1234-1234-1234-123456789012", "test reply", undefined, env),
          (err: unknown) =>
            err instanceof ToolError &&
            err.message.includes("ops inhouse login") &&
            err.message.includes("~/.ops/inhouse.token") &&
            !err.message.includes(freshFile),
        );
      } finally {
        globalThis.WebSocket = origWs;
      }
    });
  });
});

describe("ops-inhouse provider metadata", () => {
  it("uses harness-neutral zero-restart onboarding and live status description", () => {
    assert.equal(inhouse.onboarding?.signIn?.command, "ops inhouse login");
    const note = inhouse.onboarding?.signIn?.note ?? "";
    assert.ok(note.includes("~/.ops/inhouse.token"));
    assert.ok(note.includes("no restart needed"));
    assert.equal(/cursor/i.test(note), false);

    const statusTool = inhouse.tools.find((t) => t.name === "inhouse_status");
    assert.ok(statusTool?.description.includes("~/.ops/inhouse.token"));
    assert.ok(statusTool?.description.includes("Never returns the raw token"));
  });
});
