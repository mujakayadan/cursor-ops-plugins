import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import {
  enrichDirectory,
  enrichPending,
  getStatus,
  getTree,
  isDefaultSkip,
  isSecretFile,
  openDb,
  scanTree,
  searchNodes,
  setLabel,
} from "../plugins/ops-fs/index.ts";
import fsProvider from "../plugins/ops-fs/provider.ts";

let tempDir: string;
let dbPath: string;
let workspaceDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "ops-fs-test-"));
  dbPath = join(tempDir, "index.sqlite");
  workspaceDir = join(tempDir, "workspace");
  mkdirSync(workspaceDir, { recursive: true });
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("ops-fs secret safety and skip rules", () => {
  it("identifies secret files by pattern", () => {
    for (const name of [
      ".env",
      ".env.local",
      ".env.production",
      "keystore.jks",
      "server.pem",
      "private.key",
      "db_password.txt",
      "my-PASSWORD-backup.json",
      "id_rsa",
    ]) {
      assert.equal(isSecretFile(name), true, name);
    }
    for (const name of ["README.md", "package.json", "pyproject.toml", "index.ts"]) {
      assert.equal(isSecretFile(name), false, name);
    }
  });

  it("identifies default skip/noise directories", () => {
    assert.equal(isDefaultSkip("C:\\repo\\node_modules", "node_modules"), true);
    assert.equal(isDefaultSkip("C:\\repo\\.git", ".git"), true);
    assert.equal(isDefaultSkip("C:\\repo\\.venv", ".venv"), true);
    assert.equal(isDefaultSkip("C:\\$RECYCLE.BIN", "$RECYCLE.BIN"), true);
    assert.equal(isDefaultSkip("C:\\Windows\\System32", "System32"), true);
    assert.equal(isDefaultSkip("X:\\Temp", "Temp"), true);
    assert.equal(isDefaultSkip("X:\\Temp\\work", "work"), false);
    assert.equal(isDefaultSkip("/tmp", "tmp"), true);
    assert.equal(isDefaultSkip("/tmp/ops-fs-test/workspace", "workspace"), false);
    assert.equal(isDefaultSkip("/proc/1", "1"), true);
    assert.equal(isDefaultSkip("C:\\Projects\\my-app", "my-app"), false);
  });
});

describe("ops-fs scanning, labeling, and pruning", () => {
  it("stops traversal at skip nodes and auto-detects projects", () => {
    const appDir = join(workspaceDir, "my-app");
    const srcDir = join(appDir, "src");
    const nmDir = join(appDir, "node_modules", "pkg");
    const gitDir = join(appDir, ".git", "objects");
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(nmDir, { recursive: true });
    mkdirSync(gitDir, { recursive: true });

    writeFileSync(join(appDir, "package.json"), '{"name":"my-app","version":"1.0.0"}');
    writeFileSync(join(srcDir, "index.ts"), "export const x = 1;\n");
    writeFileSync(join(nmDir, "index.js"), "module.exports = {};\n");
    writeFileSync(join(gitDir, "pack"), "binary");
    writeFileSync(join(appDir, ".env.local"), "API_KEY=super_secret_value\n");

    const db = openDb(dbPath);
    try {
      setLabel(db, workspaceDir, "root");
      const stats = scanTree(db);

      assert.equal(stats.skippedDirs, 2); // node_modules and .git
      assert.equal(stats.unreadableDirs, 0);

      // Children inside node_modules and .git must NOT be indexed
      assert.equal(searchNodes(db, { query: "objects" }).length, 0);
      assert.equal(searchNodes(db, { query: "pkg" }).length, 0);

      // my-app is auto-labeled as project, workspaceDir remains root
      const projects = searchNodes(db, { label: "project" });
      assert.equal(projects.length, 1);
      assert.equal(projects[0]?.name, "my-app");

      const status = getStatus(db, dbPath);
      assert.equal(status.roots, 1);
      assert.equal(status.projects, 1);
      assert.equal(status.skipped, 2);

      // .env.local exists as a file node, never with secret content
      const envHits = searchNodes(db, { query: "env" });
      assert.equal(envHits.length, 1);
      assert.equal(envHits[0]?.summary, null);
    } finally {
      db.close();
    }
  });

  it("performs incremental mtime/size scanning and removes deleted entries", () => {
    const proj = join(workspaceDir, "proj");
    mkdirSync(proj, { recursive: true });
    const fileA = join(proj, "a.ts");
    const fileB = join(proj, "b.ts");
    writeFileSync(fileA, "const a = 1;\n");
    writeFileSync(fileB, "const b = 2;\n");

    const db = openDb(dbPath);
    try {
      setLabel(db, workspaceDir, "root");
      const first = scanTree(db);
      assert.equal(first.added, 3); // proj, a.ts, b.ts (workspaceDir already added by setLabel)

      const second = scanTree(db);
      assert.equal(second.added, 0);
      assert.equal(second.updated, 0);
      assert.equal(second.unchanged, 4);

      // Modify fileA and delete fileB
      writeFileSync(fileA, "const a = 12345;\n");
      const future = new Date(Date.now() + 5000);
      utimesSync(fileA, future, future);
      rmSync(fileB);

      const third = scanTree(db);
      assert.equal(third.updated, 2); // proj dir mtime (due to rmSync) + a.ts
      assert.equal(third.removed, 1);
      assert.equal(searchNodes(db, { query: "b.ts" }).length, 0);
    } finally {
      db.close();
    }
  });

  it("supports noise alias for skip, prunes descendants, and preserves user labels", () => {
    const sub = join(workspaceDir, "noisy");
    const deep = join(sub, "nested");
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "data.txt"), "hello");

    const db = openDb(dbPath);
    try {
      setLabel(db, workspaceDir, "root");
      scanTree(db);
      assert.equal(searchNodes(db, { query: "data.txt" }).length, 1);

      const res = setLabel(db, sub, "noise");
      assert.equal(res.label, "skip");
      assert.equal(res.pruned, 2); // nested dir + data.txt
      assert.equal(searchNodes(db, { query: "data.txt" }).length, 0);

      // Re-scanning preserves user skip label and does not re-index nested
      scanTree(db);
      assert.equal(searchNodes(db, { query: "data.txt" }).length, 0);

      // Clearing reverts to auto
      const cleared = setLabel(db, sub, "clear");
      assert.equal(cleared.label, null);
    } finally {
      db.close();
    }
  });

  it("scans explicit roots under tmpdir without skipping them unless labeled skip", () => {
    const proj = join(workspaceDir, "tmp-proj");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "package.json"), '{"name":"tmp-proj"}');

    const db = openDb(dbPath);
    try {
      const stats = scanTree(db, { roots: [workspaceDir] });
      assert.equal(stats.skippedDirs, 0);
      const projects = searchNodes(db, { label: "project" });
      assert.equal(projects.length, 1);
      assert.equal(projects[0]?.name, "tmp-proj");
    } finally {
      db.close();
    }
  });
});

describe("ops-fs lazy enrichment and FTS5 search", () => {
  it("lazily enriches package.json, pyproject.toml, and README.md and caches results", async () => {
    const nodeProj = join(workspaceDir, "node-svc");
    const pyProj = join(workspaceDir, "py-svc");
    mkdirSync(nodeProj, { recursive: true });
    mkdirSync(pyProj, { recursive: true });

    writeFileSync(
      join(nodeProj, "package.json"),
      JSON.stringify({
        name: "billing-service",
        version: "2.1.0",
        description: "Handles invoice generation and webhooks",
      }),
    );
    writeFileSync(
      join(nodeProj, "README.md"),
      "# Billing Service\n\nProcesses recurring subscriptions.\n",
    );
    writeFileSync(
      join(pyProj, "pyproject.toml"),
      '[project]\nname = "etl-worker"\nversion = "0.4.0"\ndescription = "Nightly warehouse loader"\n',
    );

    const db = openDb(dbPath);
    try {
      setLabel(db, workspaceDir, "root");
      scanTree(db);

      const enriched = await enrichPending(db, { limit: 10 });
      assert.equal(enriched.length, 3); // workspaceDir (root) + 2 projects

      // Cached on subsequent call
      const cached = await enrichDirectory(db, nodeProj);
      assert.equal(cached.cached, true);
      assert.match(cached.summary ?? "", /billing-service@2\.1\.0/);
      assert.match(cached.summary ?? "", /invoice generation/);

      // FTS5 finds projects by enriched summary
      const hits = searchNodes(db, { query: "warehouse", label: "project" });
      assert.equal(hits.length, 1);
      assert.equal(hits[0]?.name, "py-svc");

      // Tree browsing
      const tree = getTree(db, { depth: 2 });
      assert.equal(tree.length, 1);
      assert.equal(tree[0]?.children?.length, 2);
    } finally {
      db.close();
    }
  });

  it("redacts secrets if accidentally present in package.json description", async () => {
    const proj = join(workspaceDir, "leaky-proj");
    mkdirSync(proj, { recursive: true });
    writeFileSync(
      join(proj, "package.json"),
      JSON.stringify({
        name: "leaky",
        description: "Uses token ghp_1234567890abcdef1234567890abcdef1234",
      }),
    );

    const db = openDb(dbPath);
    try {
      const res = await enrichDirectory(db, proj);
      assert.ok(!JSON.stringify(res).includes("ghp_1234567890"));
      assert.match(res.summary ?? "", /redacted/i);
    } finally {
      db.close();
    }
  });

  it("supports manual summary and tags annotation on folders without README/package.json", async () => {
    const courseDir = join(workspaceDir, "cs410-spring");
    mkdirSync(courseDir, { recursive: true });
    writeFileSync(join(courseDir, "lecture1.pdf"), "pdf-placeholder");

    const db = openDb(dbPath);
    try {
      const res = await enrichDirectory(db, courseDir, {
        summary: "Distributed Systems course notes and homework",
        tags: ["coursework", "distributed-systems", "coursework"],
      });
      assert.equal(res.cached, false);
      assert.match(res.summary ?? "", /Distributed Systems course notes/);
      assert.match(res.summary ?? "", /\[tags: coursework, distributed-systems\]/);
      assert.deepEqual(res.meta?.tags, ["coursework", "distributed-systems"]);
      assert.equal(res.meta?.manual, true);

      const hits = searchNodes(db, { query: "distributed-systems" });
      assert.equal(hits.length, 1);
      assert.equal(hits[0]?.name, "cs410-spring");
    } finally {
      db.close();
    }
  });

  it("supports semantic enrichment while excluding secret files and redacting secrets", async () => {
    const notesDir = join(workspaceDir, "research-notes");
    mkdirSync(notesDir, { recursive: true });
    writeFileSync(join(notesDir, "syllabus.md"), "# Compilers\n\nParsing and SSA optimization.\n");
    writeFileSync(
      join(notesDir, ".env.local"),
      "SECRET_TOKEN=ghp_1234567890abcdef1234567890abcdef1234\n",
    );
    writeFileSync(
      join(notesDir, "notes.txt"),
      "Leak check: ghp_1234567890abcdef1234567890abcdef1234\n",
    );

    const seenContents: string[] = [];
    const db = openDb(dbPath);
    try {
      const res = await enrichDirectory(db, notesDir, {
        semantic: true,
        enrichOpts: {
          cacheDir: join(tempDir, "enrich-cache"),
          backend: {
            kind: "none",
            isAvailable: () => true,
            async enrich(items) {
              for (const item of items) seenContents.push(item.content);
              return Object.fromEntries(
                items.map((item) => [
                  item.id,
                  {
                    summary: "Compiler design notes covering parsing and SSA.",
                    tags: ["compilers", "ssa"],
                  },
                ]),
              );
            },
          },
        },
      });

      assert.equal(seenContents.length, 1);
      assert.ok(!seenContents[0]?.includes(".env.local"));
      assert.ok(!seenContents[0]?.includes("ghp_1234567890"));
      assert.match(res.summary ?? "", /Compiler design notes/);
      assert.deepEqual(res.meta?.tags, ["compilers", "ssa"]);
      assert.equal((res.meta?.semantic as { backend?: string } | undefined)?.backend, "none");
    } finally {
      db.close();
    }
  });
});

describe("ops-fs provider contract", () => {
  it("exposes only read-tier tools", () => {
    assert.equal(fsProvider.id, "fs");
    assert.ok(fsProvider.tools.length >= 6);
    assert.ok(fsProvider.tools.every((t) => t.tier === "read"));
  });
});
