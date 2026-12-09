import { basename } from "node:path";
import {
  createDeposition,
  getDeposition,
  listDepositions,
  newVersionDeposition,
  publishDeposition,
  updateDeposition,
  uploadZenodoFile,
  zenodoStatus,
} from "./client.ts";
import { absPath, checkPath } from "./lib/core/paths.ts";
import { bool, freeform, int, obj, oneOf, PATTERNS, str, tool } from "./lib/core/schema-helpers.ts";
import type { Provider, ProviderConfig, ShellRule } from "./lib/core/types.ts";

const DEPOSITION_ID = str("Numeric Zenodo deposition id.", {
  pattern: PATTERNS.numericId,
});

const BUCKET_URL = str(
  "Zenodo deposition links.bucket URL (https://zenodo.org/api/files/<bucketId> or https://sandbox.zenodo.org/api/files/<bucketId>).",
  {
    pattern: "^https://(sandbox\\.)?zenodo\\.org/api/files/[A-Za-z0-9._-]+/?$",
  },
);

const SANDBOX_FLAG = bool(
  "Use Zenodo sandbox (sandbox.zenodo.org) instead of production (zenodo.org).",
  false,
);

function scopeUploadPath(rawPath: string, pcfg: ProviderConfig): string | undefined {
  try {
    checkPath(rawPath, pcfg.scope.allowedRoots, "zenodo");
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

function targetLabel(sandbox: boolean | undefined): string {
  return sandbox ? "sandbox.zenodo.org" : "zenodo.org";
}

const tools = [
  tool({
    name: "zenodo_status",
    title: "Zenodo token readiness",
    tier: "read",
    description:
      "Check Zenodo API token readiness for production (ZENODO_TOKEN) or sandbox (ZENODO_SANDBOX_TOKEN || ZENODO_TOKEN). Returns { ready, target, tokenSource } without leaking secrets.",
    input: obj({ sandbox: SANDBOX_FLAG }),
    run: (a) => zenodoStatus(a?.sandbox ?? false),
  }),
  tool({
    name: "zenodo_deposition_list",
    title: "List Zenodo depositions",
    tier: "read",
    description:
      "List Zenodo depositions for the configured account with optional query, status (draft/published), and pagination. Rate-limited with User-Agent and WAF fail-fast handling.",
    input: obj({
      q: str("Optional Elasticsearch search query.", { minLength: 1, maxLength: 500 }),
      status: oneOf(["draft", "published"], "Optional deposition status filter."),
      page: int("1-based page number.", { minimum: 1, maximum: 10000 }),
      size: int("Items per page (1 to 100).", { minimum: 1, maximum: 100 }),
      sandbox: SANDBOX_FLAG,
    }),
    run: (a) => listDepositions(a),
  }),
  tool({
    name: "zenodo_deposition_get",
    title: "Get Zenodo deposition",
    tier: "read",
    description:
      "Fetch full metadata, links (including links.bucket), and files for one Zenodo deposition by numeric id.",
    input: obj(
      {
        depositionId: DEPOSITION_ID,
        sandbox: SANDBOX_FLAG,
      },
      ["depositionId"],
    ),
    run: (a) => getDeposition(a.depositionId, a.sandbox),
  }),
  tool({
    name: "zenodo_deposition_create",
    title: "Create Zenodo draft deposition",
    tier: "write",
    description:
      "Create a new draft Zenodo deposition (optionally with initial metadata) to obtain a deposition id and links.bucket URL. Requires user approval.",
    input: obj({
      metadata: freeform(
        "Optional Zenodo metadata object (title, upload_type, description, creators, etc.).",
      ),
      sandbox: SANDBOX_FLAG,
    }),
    summarize: (a) => {
      const title =
        a.metadata && typeof a.metadata.title === "string" && a.metadata.title.trim()
          ? ` "${a.metadata.title.trim()}"`
          : "";
      return `create draft Zenodo deposition${title} on ${targetLabel(a.sandbox)}`;
    },
    run: (a) => createDeposition(a.metadata, a.sandbox),
  }),
  tool({
    name: "zenodo_deposition_update",
    title: "Update Zenodo deposition metadata",
    tier: "write",
    description:
      "Replace metadata on an existing Zenodo deposition (PUT /api/deposit/depositions/{id}). Requires user approval.",
    input: obj(
      {
        depositionId: DEPOSITION_ID,
        metadata: freeform(
          "Full Zenodo metadata object (title, upload_type, description, creators, etc.).",
        ),
        sandbox: SANDBOX_FLAG,
      },
      ["depositionId", "metadata"],
    ),
    summarize: (a) =>
      `update metadata on Zenodo deposition ${a.depositionId} (${targetLabel(a.sandbox)})`,
    run: (a) => updateDeposition(a.depositionId, a.metadata, a.sandbox),
  }),
  tool({
    name: "zenodo_file_upload",
    title: "Upload file to Zenodo bucket",
    tier: "write",
    description:
      "Upload a local file (<= 50 MB) to a Zenodo deposition bucket URL via PUT. Enforces allowedRoots and excludes ~/.ops/. Requires user approval.",
    input: obj(
      {
        bucketUrl: BUCKET_URL,
        filePath: absPath("Absolute path to the local file to upload (<= 50 MB)."),
        filename: str("Optional filename inside the bucket. Defaults to the filePath basename.", {
          minLength: 1,
          maxLength: 255,
        }),
        sandbox: SANDBOX_FLAG,
      },
      ["bucketUrl", "filePath"],
    ),
    scope: (a, pcfg) => scopeUploadPath(a.filePath, pcfg),
    summarize: (a) =>
      `upload ${a.filename?.trim() || basename(a.filePath)} to Zenodo bucket on ${targetLabel(a.sandbox)}`,
    run: (a, ctx) => {
      const checked = checkPath(a.filePath, ctx.provider.scope.allowedRoots, "zenodo");
      return uploadZenodoFile({
        bucketUrl: a.bucketUrl,
        filePath: checked,
        filename: a.filename,
        sandbox: a.sandbox,
        allowedRoots: ctx.provider.scope.allowedRoots,
      });
    },
  }),
  tool({
    name: "zenodo_deposition_publish",
    title: "Publish Zenodo deposition",
    tier: "write",
    description:
      "Publish a draft Zenodo deposition (POST .../actions/publish). PERMANENT: mints an immutable public DOI and locks files against deletion. Requires explicit user approval.",
    input: obj(
      {
        depositionId: DEPOSITION_ID,
        sandbox: SANDBOX_FLAG,
      },
      ["depositionId"],
    ),
    summarize: (a) =>
      `PUBLISH Zenodo deposition ${a.depositionId} on ${targetLabel(a.sandbox)} (PERMANENT: mints immutable public DOI; files cannot be removed afterward)`,
    run: (a) => publishDeposition(a.depositionId, a.sandbox),
  }),
  tool({
    name: "zenodo_deposition_newversion",
    title: "Create new Zenodo deposition version",
    tier: "write",
    description:
      "Create a new draft version of a published Zenodo deposition (POST .../actions/newversion). Requires user approval.",
    input: obj(
      {
        depositionId: DEPOSITION_ID,
        sandbox: SANDBOX_FLAG,
      },
      ["depositionId"],
    ),
    summarize: (a) =>
      `create new draft version of Zenodo deposition ${a.depositionId} on ${targetLabel(a.sandbox)}`,
    run: (a) => newVersionDeposition(a.depositionId, a.sandbox),
  }),
];

const shellRules: ShellRule[] = [
  {
    id: "zenodo-use-mcp",
    decision: "ask",
    re: /\b(?:curl(?:\.exe)?|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|node(?:\.exe)?)\b[^;&|\n]*https?:\/\/(?:sandbox\.)?zenodo\.org\/api\b/i,
    reason:
      "Direct Zenodo API calls from the shell bypass rate-limiting and WAF protection. Use ops-zenodo MCP tools (or publish-zenodo.mjs / .github/workflows/publish-zenodo.yml) instead.",
  },
];

const provider: Provider = {
  id: "zenodo",
  displayName: "Zenodo",
  version: "1.0.0",
  bin: "node",
  onboarding: {
    status: "zenodo_status",
    skill: "zenodo-archival",
  },
  instructions: {
    read: "Read Zenodo deposition status, list depositions, and inspect depositions on zenodo.org or sandbox.zenodo.org using ZENODO_TOKEN / ZENODO_SANDBOX_TOKEN with built-in 1.5s rate-limit spacing, 429/5xx backoff, and immediate zero-retry fail-fast on WAF HTML 403 blocks.",
    write:
      "Create and update draft depositions, upload artifacts (<= 50 MB, scoped to allowedRoots), create new versions, and publish Zenodo depositions (PERMANENT immutable DOI minting). Every write call requires user approval. If Zenodo's WAF returns a 403 HTML block, do not retry; fall back to .github/workflows/publish-zenodo.yml or manual upload.",
  },
  tools,
  shellRules,
};

export default provider;
