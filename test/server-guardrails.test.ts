import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import { deepMerge, loadConfig } from "../packages/core/config.ts";
import { callTool, toolsForTier } from "../packages/core/mcp-server.ts";
import { checkPath } from "../packages/core/paths.ts";
import { validate } from "../packages/core/schema.ts";
import { dict, obj, str } from "../packages/core/schema-helpers.ts";
import type { Config, Provider } from "../packages/core/types.ts";
import architecture from "../plugins/ops-architecture/provider.ts";
import aws from "../plugins/ops-aws/provider.ts";
import digitalocean from "../plugins/ops-digitalocean/provider.ts";
import fsProvider from "../plugins/ops-fs/provider.ts";
import github from "../plugins/ops-github/provider.ts";
import google from "../plugins/ops-google/provider.ts";
import { uploadFile } from "../plugins/ops-inhouse/client.ts";
import inhouse from "../plugins/ops-inhouse/provider.ts";
import latex from "../plugins/ops-latex/provider.ts";
import mermaid from "../plugins/ops-mermaid/provider.ts";
import msgraph, { resolveMailAttachments } from "../plugins/ops-msgraph/provider.ts";
import research from "../plugins/ops-research/provider.ts";
import scaffold from "../plugins/ops-scaffold/provider.ts";
import vercel from "../plugins/ops-vercel/provider.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function configWith(override: Record<string, unknown>): Config {
  return deepMerge(loadConfig(), override);
}

async function runDirect(
  provider: Provider,
  tier: "read" | "write",
  toolName: string,
  args: unknown,
  override: Record<string, unknown> = {},
): Promise<unknown> {
  const cfg = configWith(override);
  const tools = toolsForTier(provider, tier, cfg);
  return callTool(provider, tools, toolName, args, cfg);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("server-side schema and path checks", () => {
  it("validates dict value types and rejects unknown keys", () => {
    const schema = obj(
      {
        path: str("Path"),
        query: dict("Query strings"),
      },
      ["path"],
    );
    assert.deepEqual(validate(schema, { path: "/ok", query: { a: "1" } }).errors, []);
    const badValue = validate(schema, { path: "/ok", query: { a: 42 } });
    assert.ok(badValue.errors.some((e) => e.includes("query.a must be string")));
    const unknownKey = validate(schema, { path: "/ok", extra: true });
    assert.ok(unknownKey.errors.some((e) => e.includes("extra is not allowed")));
  });

  it("blocks symlink escapes outside allowedRoots via realpathSync", () => {
    const sandbox = makeTempDir("ops-path-guard-");
    const allowed = join(sandbox, "workspace");
    const outside = join(sandbox, "outside");
    mkdirSync(allowed, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "secret");

    const link = join(allowed, "escape");
    symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");

    assert.equal(checkPath(join(allowed, "ok.txt"), [allowed], "test"), join(allowed, "ok.txt"));
    assert.throws(
      () => checkPath(join(link, "secret.txt"), [allowed], "test"),
      /outside providers\.test\.scope\.allowedRoots/,
    );
    assert.throws(
      () => checkPath(join(link, "new-file.txt"), [allowed], "test"),
      /outside providers\.test\.scope\.allowedRoots/,
    );
  });
});

describe("server-side callTool guardrails without client hooks", () => {
  it("enforces typed confirm on privileged tools even without hooks", async () => {
    const privConfig = {
      providers: {
        github: { allowPrivileged: true },
        vercel: { allowPrivileged: true },
        aws: { allowPrivileged: true },
        digitalocean: { allowPrivileged: true },
      },
    };
    await assert.rejects(
      () =>
        runDirect(
          github,
          "write",
          "github_repo_set_visibility",
          { repo: "acme/app", visibility: "public", confirm: "wrong" },
          privConfig,
        ),
      /Confirmation mismatch/,
    );
    await assert.rejects(
      () =>
        runDirect(
          vercel,
          "write",
          "vercel_promote",
          { deployment: "dpl_abcdef123", confirm: "wrong" },
          privConfig,
        ),
      /Confirmation mismatch/,
    );
    await assert.rejects(
      () =>
        runDirect(
          aws,
          "write",
          "aws_ec2_stop_instances",
          { instanceIds: ["i-0123456789abcdef0"], confirm: "wrong" },
          privConfig,
        ),
      /Confirmation mismatch/,
    );
    await assert.rejects(
      () =>
        runDirect(
          digitalocean,
          "write",
          "digitalocean_domain_record_delete",
          { domain: "example.com", recordId: "42", confirm: "wrong" },
          privConfig,
        ),
      /Confirmation mismatch/,
    );
  });

  it("enforces GitHub owner scope and source path checks inside callTool", async () => {
    const root = makeTempDir("ops-gh-scope-");
    const cfg = {
      providers: { github: { scope: { owners: ["acme"], allowedRoots: [root] } } },
    };
    await assert.rejects(
      () =>
        runDirect(
          github,
          "write",
          "github_repo_create",
          { name: "app", visibility: "private" },
          cfg,
        ),
      /Scope policy: owner is required/,
    );
    await assert.rejects(
      () =>
        runDirect(
          github,
          "write",
          "github_repo_create",
          { name: "app", owner: "evil", visibility: "private" },
          cfg,
        ),
      /Scope policy: owner "evil" is not in/,
    );
    await assert.rejects(
      () =>
        runDirect(
          github,
          "write",
          "github_repo_create",
          {
            name: "app",
            owner: "acme",
            visibility: "private",
            source: join(tmpdir(), "outside-gh-root"),
          },
          cfg,
        ),
      /Scope policy:.*allowedRoots/,
    );
    await assert.rejects(
      () => runDirect(github, "read", "github_project_list", { owner: "evil" }, cfg),
      /Scope policy: owner "evil" is not in/,
    );
    await assert.rejects(
      () => runDirect(github, "read", "github_api_get", { path: "repos/evil/app" }, cfg),
      /Scope policy: owner "evil" is not in/,
    );
  });

  it("enforces Vercel team scope, AWS region scope, and Google/MSGraph recipient scope", async () => {
    await assert.rejects(
      () =>
        runDirect(
          vercel,
          "write",
          "vercel_redeploy_preview",
          { deployment: "dpl_abcdef123" },
          {
            providers: { vercel: { scope: { teamId: "team_other", allowedTeams: ["team_acme"] } } },
          },
        ),
      /Scope policy: team "team_other" is not in/,
    );
    await assert.rejects(
      () =>
        runDirect(
          aws,
          "write",
          "aws_ecs_force_deploy",
          { cluster: "prod", service: "api", region: "eu-west-1" },
          { providers: { aws: { scope: { allowedRegions: ["us-east-1"] } } } },
        ),
      /Scope policy: region "eu-west-1" is not in/,
    );
    await assert.rejects(
      () =>
        runDirect(
          msgraph,
          "write",
          "msgraph_mail_draft_create",
          { to: ["outsider@evil.com"], body: "hello" },
          { providers: { msgraph: { scope: { allowedRecipientDomains: ["contoso.com"] } } } },
        ),
      /Scope policy: outsider@evil\.com not in/,
    );
    await assert.rejects(
      () =>
        runDirect(
          google,
          "write",
          "google_mail_send",
          { to: ["outsider@evil.com"], subject: "hi", body: "hello" },
          { providers: { google: { scope: { allowedRecipientDomains: ["example.com"] } } } },
        ),
      /Scope policy: outsider@evil\.com not in/,
    );
    await assert.rejects(
      () => runDirect(msgraph, "write", "msgraph_connection_use", { name: "../bad" }),
      /Invalid arguments/,
    );
    await assert.rejects(
      () =>
        runDirect(google, "write", "google_drive_mkdir", {
          name: "--force",
          account: "me@example.com",
        }),
      /must not start with "-"/,
    );
  });

  it("enforces allowedRoots and opsHome guards across local-file providers", async () => {
    const sandbox = makeTempDir("ops-roots-");
    const allowed = join(sandbox, "allowed");
    const outside = join(sandbox, "outside");
    mkdirSync(allowed, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const outsidePdf = join(outside, "doc.pdf");
    writeFileSync(outsidePdf, "pdf");

    await assert.rejects(
      () =>
        runDirect(
          architecture,
          "write",
          "architecture_render",
          { file: join(outside, "arch.diagram.json") },
          { providers: { architecture: { scope: { allowedRoots: [allowed] } } } },
        ),
      /Scope policy:.*allowedRoots/,
    );
    await assert.rejects(
      () =>
        runDirect(
          latex,
          "write",
          "latex_render",
          { source: "x", output: outsidePdf },
          { providers: { latex: { scope: { allowedRoots: [allowed] } } } },
        ),
      /Scope policy:.*allowedRoots/,
    );
    await assert.rejects(
      () =>
        runDirect(
          mermaid,
          "write",
          "mermaid_render",
          { source: "flowchart LR\nA-->B", output: join(outside, "out.svg") },
          { providers: { mermaid: { scope: { allowedRoots: [allowed] } } } },
        ),
      /Scope policy:.*allowedRoots/,
    );
    await assert.rejects(
      () =>
        runDirect(
          research,
          "write",
          "research_save",
          { file: join(outside, "refs.bib"), ids: ["10.5555/3295222.3295349"] },
          { providers: { research: { scope: { allowedRoots: [allowed] } } } },
        ),
      /Scope policy:.*allowedRoots/,
    );
    await assert.rejects(
      () =>
        runDirect(
          scaffold,
          "write",
          "scaffold_create",
          {
            destination: join(outside, "new-app"),
            language: "python",
            profile: "package",
            project_name: "App",
            license: "none",
          },
          { providers: { scaffold: { scope: { allowedRoots: [allowed] } } } },
        ),
      /outside providers\.scaffold\.scope\.allowedRoots/,
    );
    await assert.rejects(
      () =>
        runDirect(
          fsProvider,
          "read",
          "fs_label",
          { path: outside, label: "root" },
          { providers: { fs: { scope: { allowedRoots: [allowed] } } } },
        ),
      /outside providers\.fs\.scope\.allowedRoots/,
    );
    await assert.rejects(
      () =>
        runDirect(
          inhouse,
          "write",
          "inhouse_upload",
          { path: outsidePdf },
          { providers: { inhouse: { scope: { allowedRoots: [allowed] } } } },
        ),
      /Scope policy:.*allowedRoots/,
    );
    assert.throws(
      () => resolveMailAttachments([{ path: outsidePdf }], [allowed]),
      /outside providers\.msgraph\.scope\.allowedRoots/,
    );

    const prevOpsHome = process.env.OPS_HOME;
    const home = makeTempDir("ops-inhouse-home-");
    process.env.OPS_HOME = home;
    try {
      const tokenFile = join(home, "serve.token");
      writeFileSync(tokenFile, "secret-token");
      await assert.rejects(() => uploadFile(tokenFile, undefined), /ops home directory/);
      await assert.rejects(() => uploadFile(outsidePdf, "../evil.pdf"), /plain filename/);

      const msgraphDir = join(home, "msgraph");
      mkdirSync(msgraphDir, { recursive: true });
      const msgraphStore = join(msgraphDir, "connections.json");
      writeFileSync(msgraphStore, '{"version":1,"connections":[]}');
      assert.throws(
        () => resolveMailAttachments([{ path: msgraphStore }]),
        /must not be under the ops home directory/,
      );
    } finally {
      if (prevOpsHome === undefined) delete process.env.OPS_HOME;
      else process.env.OPS_HOME = prevOpsHome;
    }
  });
});
