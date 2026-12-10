import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import { deepMerge, loadConfig } from "../packages/core/config.ts";
import { callTool, toolsForTier } from "../packages/core/mcp-server.ts";
import { evaluateShell } from "../packages/core/policy.ts";
import { normalizeCommand } from "../plugins/ops-core/hooks/guardrails.ts";
import {
  assertBucketUrl,
  assertDepositionId,
  auditPublishedMetadata,
  createZenodoClient,
  MAX_UPLOAD_BYTES,
  resolveZenodoToken,
  updatePublishedMetadata,
  ZENODO_USER_AGENT,
  zenodoStatus,
} from "../plugins/ops-zenodo/client.ts";
import {
  cleanLatexText,
  hasRawLatex,
  sanitizeZenodoMetadata,
} from "../plugins/ops-zenodo/format.ts";
import zenodo from "../plugins/ops-zenodo/provider.ts";

const PROD_TOKEN = "zenodo-prod-secret-token-value";
const SANDBOX_TOKEN = "zenodo-sandbox-secret-token-value";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ops-zenodo token resolution and status hygiene", () => {
  it("reports unconfigured, production, and sandbox readiness without leaking tokens", () => {
    assert.deepEqual(zenodoStatus(false, {}), {
      ready: false,
      target: "production",
      tokenSource: "none",
    });

    const prod = zenodoStatus(false, { ZENODO_TOKEN: `  ${PROD_TOKEN}  ` });
    assert.deepEqual(prod, {
      ready: true,
      target: "production",
      tokenSource: "ZENODO_TOKEN",
    });
    assert.equal(JSON.stringify(prod).includes(PROD_TOKEN), false);

    // Production never falls back to ZENODO_SANDBOX_TOKEN.
    assert.deepEqual(zenodoStatus(false, { ZENODO_SANDBOX_TOKEN: SANDBOX_TOKEN }), {
      ready: false,
      target: "production",
      tokenSource: "none",
    });

    // Sandbox prefers ZENODO_SANDBOX_TOKEN and falls back to ZENODO_TOKEN.
    const sbExplicit = zenodoStatus(true, {
      ZENODO_TOKEN: PROD_TOKEN,
      ZENODO_SANDBOX_TOKEN: SANDBOX_TOKEN,
    });
    assert.deepEqual(sbExplicit, {
      ready: true,
      target: "sandbox",
      tokenSource: "ZENODO_SANDBOX_TOKEN",
    });
    assert.equal(JSON.stringify(sbExplicit).includes(SANDBOX_TOKEN), false);

    const sbFallback = zenodoStatus(true, { ZENODO_TOKEN: PROD_TOKEN });
    assert.deepEqual(sbFallback, {
      ready: true,
      target: "sandbox",
      tokenSource: "ZENODO_TOKEN",
    });
    assert.equal(resolveZenodoToken(true, { ZENODO_TOKEN: PROD_TOKEN }).token, PROD_TOKEN);
  });
});

describe("ops-zenodo rate limiter, backoff, and WAF fail-fast", () => {
  it("serializes requests, enforces inter-request spacing, and sends User-Agent", async () => {
    let clock = 10_000;
    const sleeps: number[] = [];
    const seen: { url: string; ua: string | null; auth: string | null }[] = [];

    const client = createZenodoClient({
      env: { ZENODO_TOKEN: PROD_TOKEN },
      minDelayMs: 1_500,
      nowImpl: () => clock,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const headers = new Headers(init?.headers);
        seen.push({
          url,
          ua: headers.get("user-agent"),
          auth: headers.get("authorization"),
        });
        clock += 20;
        return new Response(JSON.stringify([{ id: seen.length }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const [a, b, c] = await Promise.all([
      client.listDepositions({ page: 1 }),
      client.listDepositions({ page: 2 }),
      client.listDepositions({ page: 3 }),
    ]);

    assert.deepEqual(a, [{ id: 1 }]);
    assert.deepEqual(b, [{ id: 2 }]);
    assert.deepEqual(c, [{ id: 3 }]);
    assert.equal(seen.length, 3);
    for (const req of seen) {
      assert.equal(req.ua, ZENODO_USER_AGENT);
      assert.equal(req.auth, `Bearer ${PROD_TOKEN}`);
    }
    assert.deepEqual(sleeps, [1_500, 1_500]);
  });

  it("respects X-RateLimit-Remaining=0 and X-RateLimit-Reset on subsequent calls", async () => {
    let clock = 1_700_000_000_000;
    const sleeps: number[] = [];

    const client = createZenodoClient({
      env: { ZENODO_TOKEN: PROD_TOKEN },
      minDelayMs: 1_500,
      maxBackoffMs: 30_000,
      nowImpl: () => clock,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      fetchImpl: (async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor(clock / 1000) + 5),
          },
        })) as typeof fetch,
    });

    await client.listDepositions();
    await client.listDepositions();
    assert.equal(sleeps.length, 1);
    assert.equal(sleeps[0], 5_000);
  });

  it("retries 429 using Retry-After and bounded jittered backoff on 503", async () => {
    let clock = 100_000;
    const sleeps: number[] = [];
    let attempt = 0;

    const client = createZenodoClient({
      env: { ZENODO_TOKEN: PROD_TOKEN },
      minDelayMs: 1_500,
      baseBackoffMs: 1_500,
      maxBackoffMs: 30_000,
      maxRetries: 3,
      jitterFn: () => 0.5,
      nowImpl: () => clock,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      fetchImpl: (async () => {
        attempt++;
        if (attempt === 1) {
          return new Response("rate limited", {
            status: 429,
            headers: { "retry-after": "4" },
          });
        }
        if (attempt === 2) {
          return new Response("gateway unavailable", { status: 503 });
        }
        return new Response(JSON.stringify({ id: 42 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const out = await client.getDeposition("42");
    assert.deepEqual(out, { id: 42 });
    assert.equal(attempt, 3);
    // Attempt 1 (429 Retry-After: 4s, exp 1.5s, jitter 0.5 * 375 = 188) -> 4188ms
    // Attempt 2 (503, exp 3s, jitter 0.5 * 750 = 375) -> 3375ms
    assert.deepEqual(sleeps, [4_188, 3_375]);
  });

  it("fails immediately with zero retries on WAF HTML 403 and scrubs tokens from errors", async () => {
    let calls = 0;
    const sleeps: number[] = [];

    const wafClient = createZenodoClient({
      env: { ZENODO_TOKEN: PROD_TOKEN },
      minDelayMs: 1_500,
      maxRetries: 3,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: (async () => {
        calls++;
        return new Response(
          "<!doctype html><html><body>Your request looks like unusual traffic</body></html>",
          {
            status: 403,
            headers: { "content-type": "text/html; charset=utf-8" },
          },
        );
      }) as typeof fetch,
    });

    await assert.rejects(
      () => wafClient.listDepositions(),
      (err: Error) => {
        assert.match(err.message, /WAF blocked/i);
        assert.match(err.message, /publish-zenodo\.yml/);
        assert.match(err.message, /manual/i);
        assert.equal(err.message.includes(PROD_TOKEN), false);
        return true;
      },
    );
    assert.equal(calls, 1);
    assert.deepEqual(sleeps, []);

    // Also fast-fails on "unusual traffic" text even without HTML content-type, and scrubs token.
    let unusualCalls = 0;
    const textWafClient = createZenodoClient({
      env: { ZENODO_TOKEN: PROD_TOKEN },
      maxRetries: 3,
      fetchImpl: (async () => {
        unusualCalls++;
        return new Response(`Blocked unusual traffic for ${PROD_TOKEN}`, {
          status: 403,
          headers: { "content-type": "text/plain" },
        });
      }) as typeof fetch,
    });
    await assert.rejects(() => textWafClient.listDepositions(), /WAF blocked/i);
    assert.equal(unusualCalls, 1);

    // Also scrubs raw token from non-WAF error bodies.
    const apiErrClient = createZenodoClient({
      env: { ZENODO_TOKEN: PROD_TOKEN },
      maxRetries: 0,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ message: `bad token ${PROD_TOKEN}` }), {
          status: 401,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
    });
    await assert.rejects(
      () => apiErrClient.listDepositions(),
      (err: Error) => {
        assert.match(err.message, /returned 401/);
        assert.equal(err.message.includes(PROD_TOKEN), false);
        return true;
      },
    );
  });
});

describe("ops-zenodo validation, uploads, and deposition lifecycle", () => {
  it("validates depositionId and bucketUrl strictly", () => {
    assert.equal(assertDepositionId("123456"), "123456");
    assert.throws(() => assertDepositionId("abc"), /numeric/);
    assert.throws(() => assertDepositionId("../1"), /numeric/);
    assert.throws(() => assertDepositionId("1".repeat(21)), /numeric/);

    assert.equal(
      assertBucketUrl("https://zenodo.org/api/files/568377dd-5a32-49d0-942a-e65b2964f0c0/", false),
      "https://zenodo.org/api/files/568377dd-5a32-49d0-942a-e65b2964f0c0",
    );
    assert.equal(
      assertBucketUrl("https://sandbox.zenodo.org/api/files/bucket-1", true),
      "https://sandbox.zenodo.org/api/files/bucket-1",
    );
    assert.throws(() => assertBucketUrl("http://zenodo.org/api/files/b1", false), /https/);
    assert.throws(() => assertBucketUrl("https://evil.example/api/files/b1", false), /zenodo\.org/);
    assert.throws(
      () => assertBucketUrl("https://sandbox.zenodo.org/api/files/b1", false),
      /does not match target/,
    );
    assert.throws(() => assertBucketUrl("https://zenodo.org/api/files/b1?x=1", false), /query/);
  });

  it("enforces allowedRoots, symlink containment, opsHome exclusion, and 50 MB limit on uploads", async () => {
    const sandboxDir = makeTempDir("ops-zenodo-upload-");
    const allowed = join(sandboxDir, "allowed");
    const outside = join(sandboxDir, "outside");
    const fakeOpsHome = join(sandboxDir, "ops-home");
    mkdirSync(allowed, { recursive: true });
    mkdirSync(outside, { recursive: true });
    mkdirSync(fakeOpsHome, { recursive: true });

    const allowedFile = join(allowed, "paper.pdf");
    writeFileSync(allowedFile, "pdf-bytes");
    const outsideFile = join(outside, "other.pdf");
    writeFileSync(outsideFile, "outside-bytes");
    const secretFile = join(fakeOpsHome, "serve.token");
    writeFileSync(secretFile, "secret");
    const bigFile = join(allowed, "huge.bin");
    writeFileSync(bigFile, "");
    truncateSync(bigFile, MAX_UPLOAD_BYTES + 1);

    const escapeLink = join(allowed, "escape");
    symlinkSync(outside, escapeLink, process.platform === "win32" ? "junction" : "dir");

    const requests: { url: string; method: string; contentType: string | null; bodyLen: number }[] =
      [];
    const client = createZenodoClient({
      sandbox: true,
      env: { ZENODO_SANDBOX_TOKEN: SANDBOX_TOKEN, OPS_HOME: fakeOpsHome },
      minDelayMs: 0,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const headers = new Headers(init?.headers);
        const bodyLen = init?.body instanceof Uint8Array ? init.body.byteLength : 0;
        requests.push({
          url,
          method: init?.method ?? "GET",
          contentType: headers.get("content-type"),
          bodyLen,
        });
        return new Response(JSON.stringify({ key: "paper.pdf", size: bodyLen }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const bucketUrl = "https://sandbox.zenodo.org/api/files/bucket-123";

    await assert.rejects(
      () =>
        client.uploadFile({ bucketUrl, filePath: "relative/paper.pdf", allowedRoots: [allowed] }),
      /must be absolute/,
    );
    await assert.rejects(
      () => client.uploadFile({ bucketUrl, filePath: outsideFile, allowedRoots: [allowed] }),
      /outside providers\.zenodo\.scope\.allowedRoots/,
    );
    await assert.rejects(
      () =>
        client.uploadFile({
          bucketUrl,
          filePath: join(escapeLink, "other.pdf"),
          allowedRoots: [allowed],
        }),
      /outside providers\.zenodo\.scope\.allowedRoots/,
    );
    await assert.rejects(
      () => client.uploadFile({ bucketUrl, filePath: secretFile }),
      /ops home directory/,
    );
    await assert.rejects(
      () => client.uploadFile({ bucketUrl, filePath: bigFile, allowedRoots: [allowed] }),
      /50 MB/,
    );

    const uploaded = await client.uploadFile({
      bucketUrl,
      filePath: allowedFile,
      filename: "camera ready.pdf",
      allowedRoots: [allowed],
    });
    assert.deepEqual(uploaded, { key: "paper.pdf", size: 9 });
    assert.deepEqual(requests, [
      {
        url: "https://sandbox.zenodo.org/api/files/bucket-123/camera%20ready.pdf",
        method: "PUT",
        contentType: "application/octet-stream",
        bodyLen: 9,
      },
    ]);

    // Server-side callTool scope check blocks out-of-root uploads without client hooks.
    const cfg = deepMerge(loadConfig(), {
      providers: { zenodo: { scope: { allowedRoots: [allowed] } } },
    });
    const writeTools = toolsForTier(zenodo, "write", cfg);
    await assert.rejects(
      () =>
        callTool(
          zenodo,
          writeTools,
          "zenodo_file_upload",
          {
            bucketUrl: "https://zenodo.org/api/files/bucket-123",
            filePath: outsideFile,
          },
          cfg,
        ),
      /Scope policy:.*allowedRoots/,
    );
  });

  it("supports create, update, publish, and newversion with permanent DOI warning in summarize", async () => {
    const calls: { url: string; method: string; body: string | undefined }[] = [];
    const client = createZenodoClient({
      env: { ZENODO_TOKEN: PROD_TOKEN },
      minDelayMs: 0,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        calls.push({
          url,
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        return new Response(JSON.stringify({ id: 987, state: "done" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    await client.listDepositions({ q: "litemcp", status: "published", page: 2, size: 10 });
    await client.createDeposition({ title: "My Artifact", upload_type: "software" });
    await client.updateDeposition("987", { title: "My Artifact v1", upload_type: "software" });
    await client.publishDeposition("987");
    await client.newVersionDeposition("987");

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [
        "GET https://zenodo.org/api/deposit/depositions?q=litemcp&status=published&page=2&size=10",
        "POST https://zenodo.org/api/deposit/depositions",
        "PUT https://zenodo.org/api/deposit/depositions/987",
        "POST https://zenodo.org/api/deposit/depositions/987/actions/publish",
        "POST https://zenodo.org/api/deposit/depositions/987/actions/newversion",
      ],
    );
    assert.equal(
      calls[1]?.body,
      JSON.stringify({ metadata: { title: "My Artifact", upload_type: "software" } }),
    );
    assert.equal(
      calls[2]?.body,
      JSON.stringify({ metadata: { title: "My Artifact v1", upload_type: "software" } }),
    );

    const publishTool = zenodo.tools.find((t) => t.name === "zenodo_deposition_publish");
    assert.ok(publishTool?.summarize);
    const summary = publishTool.summarize({ depositionId: "987", sandbox: false });
    assert.match(summary, /PERMANENT/i);
    assert.match(summary, /immutable.*DOI/i);
  });
});

describe("ops-zenodo shellRules and hooks.json", () => {
  const rules = zenodo.shellRules ?? [];
  const evaluate = (cmd: string) => evaluateShell(normalizeCommand(cmd), rules);

  it("steers direct curl/PowerShell/node Zenodo API commands to ask via zenodo-use-mcp", () => {
    for (const cmd of [
      "curl -s https://zenodo.org/api/deposit/depositions",
      "curl.exe -X POST https://sandbox.zenodo.org/api/deposit/depositions",
      "Invoke-WebRequest -Uri https://zenodo.org/api/deposit/depositions/123",
      "Invoke-RestMethod https://sandbox.zenodo.org/api/files/abc/file.pdf",
      "iwr https://zenodo.org/api/deposit/depositions",
      "irm https://sandbox.zenodo.org/api/deposit/depositions",
      "node -e \"fetch('https://zenodo.org/api/deposit/depositions')\"",
    ]) {
      const res = evaluate(cmd);
      assert.equal(res.permission, "ask", cmd);
      assert.deepEqual(
        res.matches.map((m) => m.id),
        ["zenodo-use-mcp"],
        cmd,
      );
    }

    for (const cmd of [
      "curl -s https://api.github.com/zen",
      "node scripts/publish-zenodo.mjs",
      "echo https://zenodo.org/api/deposit/depositions",
    ]) {
      assert.equal(evaluate(cmd).permission, "allow", cmd);
    }
  });

  it("wires hooks.json beforeMcp and beforeShell commandMatcher", () => {
    const hooksPath = join(
      import.meta.dirname,
      "..",
      "plugins",
      "ops-zenodo",
      "hooks",
      "hooks.json",
    );
    const parsed = JSON.parse(readFileSync(hooksPath, "utf8")) as {
      hooks: {
        beforeMcp?: Array<{ command: string }>;
        beforeShell?: Array<{ command: string; commandMatcher?: string }>;
      };
    };
    assert.ok(parsed.hooks.beforeMcp?.length);
    const matcherSrc = parsed.hooks.beforeShell?.[0]?.commandMatcher;
    assert.ok(matcherSrc);
    const matcher = new RegExp(matcherSrc);
    assert.equal(matcher.test("curl https://zenodo.org/api/deposit/depositions"), true);
    assert.equal(matcher.test("Invoke-WebRequest https://zenodo.org/api/"), true);
    assert.equal(matcher.test("Invoke-RestMethod https://zenodo.org/api/"), true);
    assert.equal(matcher.test("iwr https://zenodo.org/api/"), true);
    assert.equal(matcher.test("irm https://zenodo.org/api/"), true);
    assert.equal(matcher.test("node script.mjs"), true);
    assert.equal(matcher.test("echo hi"), false);
  });

  it("detects and converts raw LaTeX in Zenodo titles and descriptions while preserving URLs", () => {
    assert.equal(hasRawLatex("Plain English abstract with α = 0.05."), false);
    assert.equal(hasRawLatex("We show $\\alpha_1 \\approx \\frac{1}{2}$ in \\emph{detail}."), true);

    const title = cleanLatexText("The $\\mu$-Hypothesis in 5D \\textbf{SFED}", { html: false });
    assert.equal(title, "The μ-Hypothesis in 5D SFED");

    const desc = cleanLatexText(
      "See https://example.com/my_file_v1 and $\\alpha_0^2 \\leq \\infty$ with \\emph{proof} (\\$100).",
      { html: true },
    );
    assert.equal(
      desc,
      "See https://example.com/my_file_v1 and α<sub>0</sub><sup>2</sup> ≤ ∞ with <em>proof</em> ($100).",
    );

    const sanitized = sanitizeZenodoMetadata({
      title: "Model $\\Lambda$",
      description: "\\textbf{Result}: $x_i \\to 0$",
      upload_type: "publication",
    });
    assert.equal(sanitized.title, "Model Λ");
    assert.equal(sanitized.description, "<strong>Result</strong>: x<sub>i</sub> → 0");
    assert.equal(sanitized.upload_type, "publication");
  });

  it("audits published depositions and runs edit -> PUT -> publish metadata updates", async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const depositions: Record<string, Record<string, unknown>> = {
      "101": {
        id: 101,
        doi: "10.5281/zenodo.101",
        submitted: true,
        state: "done",
        metadata: {
          title: "The $\\mu$ Paper",
          description: "Abstract with $\\alpha \\approx 1$ and \\emph{emphasis}.",
          upload_type: "publication",
        },
      },
      "102": {
        id: 102,
        doi: "10.5281/zenodo.102",
        submitted: true,
        state: "done",
        metadata: {
          title: "Already Clean Title",
          description: "Already clean HTML <em>abstract</em>.",
          upload_type: "publication",
        },
      },
    };

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const method = init?.method ?? "GET";
      const parsedBody =
        typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: url.pathname + url.search, body: parsedBody });

      if (method === "GET" && url.pathname === "/api/deposit/depositions") {
        return new Response(JSON.stringify(Object.values(depositions)), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const idMatch =
        /^\/api\/deposit\/depositions\/(\d+)(?:\/actions\/(edit|publish|discard))?$/.exec(
          url.pathname,
        );
      if (idMatch?.[1]) {
        const dep = depositions[idMatch[1]];
        if (!dep) return new Response("not found", { status: 404 });
        if (method === "PUT" && parsedBody?.metadata) {
          dep.metadata = parsedBody.metadata;
        }
        return new Response(JSON.stringify(dep), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const opts = {
      env: { ZENODO_TOKEN: "test-token" },
      minDelayMs: 0,
      fetchImpl,
    };

    const audit = await auditPublishedMetadata({}, opts);
    assert.equal(audit.totalScanned, 2);
    assert.equal(audit.flaggedCount, 1);
    assert.equal(audit.flagged[0]?.id, "101");
    assert.equal(audit.flagged[0]?.proposedTitle, "The μ Paper");
    assert.equal(
      audit.flagged[0]?.proposedDescription,
      "Abstract with α ≈ 1 and <em>emphasis</em>.",
    );

    const dry = await updatePublishedMetadata(
      { depositionIds: ["101", "102"], dryRun: true },
      opts,
    );
    assert.equal(dry.dryRun, true);
    assert.equal(dry.results[0]?.status, "dry_run");
    assert.equal(dry.results[1]?.status, "unchanged");

    calls.length = 0;
    const applied = await updatePublishedMetadata({ depositionIds: ["101", "102"] }, opts);
    assert.equal(applied.results[0]?.status, "updated");
    assert.equal(applied.results[0]?.title, "The μ Paper");
    assert.equal(applied.results[1]?.status, "unchanged");
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        "GET /api/deposit/depositions/101",
        "POST /api/deposit/depositions/101/actions/edit",
        "PUT /api/deposit/depositions/101",
        "POST /api/deposit/depositions/101/actions/publish",
        "GET /api/deposit/depositions/102",
      ],
    );

    const client = createZenodoClient(opts);
    await client.discardDeposition("101");
    assert.equal(calls.at(-1)?.path, "/api/deposit/depositions/101/actions/discard");
  });
});
