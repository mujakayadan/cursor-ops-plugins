#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, statSync, truncateSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { opsHome } from "../packages/core/config.ts";
import { enrichPending, fsDbPath, getStatus, openDb, scanTree } from "../plugins/ops-fs/index.ts";

const MAX_LOG_BYTES = 1_000_000;

const USAGE = `ops fs — maintain the local SQLite + FTS5 filesystem tree index

  ops fs status [--json]
                          show indexed node counts, registered roots, and database path
  ops fs refresh [--semantic] [--limit <n>] [--force] [--json]
                          incrementally scan registered roots, enrich pending folders, and log to ~/.ops/fs/refresh.log`;

export const fsRefreshLogPath = (home = opsHome()): string => join(home, "fs", "refresh.log");

function appendRefreshLog(line: string, logPath = fsRefreshLogPath()): void {
  mkdirSync(dirname(logPath), { recursive: true });
  if (existsSync(logPath) && statSync(logPath).size > MAX_LOG_BYTES) {
    truncateSync(logPath, 0);
  }
  appendFileSync(logPath, `${line}\n`, "utf8");
}

export interface FsRefreshOptions {
  semantic?: boolean;
  limit?: number;
  force?: boolean;
  dbPath?: string;
  logPath?: string;
}

export async function runFsRefresh(opts: FsRefreshOptions = {}): Promise<{
  timestamp: string;
  dbPath: string;
  scan: ReturnType<typeof scanTree>;
  enrichedCount: number;
  semantic: boolean;
}> {
  const dbPath = opts.dbPath ?? fsDbPath();
  const db = openDb(dbPath);
  try {
    const scan = scanTree(db);
    const enriched = await enrichPending(db, {
      limit: opts.limit ?? 25,
      force: opts.force === true,
      semantic: opts.semantic === true,
    });
    const timestamp = new Date().toISOString();
    const logLine = `${timestamp} scannedDirs=${scan.scannedDirs} scannedFiles=${scan.scannedFiles} added=${scan.added} updated=${scan.updated} removed=${scan.removed} enriched=${enriched.length} semantic=${opts.semantic === true} durationMs=${scan.durationMs}`;
    appendRefreshLog(logLine, opts.logPath);
    return {
      timestamp,
      dbPath,
      scan,
      enrichedCount: enriched.length,
      semantic: opts.semantic === true,
    };
  } finally {
    db.close();
  }
}

export async function fsCmd(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  switch (sub) {
    case "status": {
      let jsonFlag = false;
      for (const arg of rest) {
        if (arg === "--json") jsonFlag = true;
        else if (arg === "--help" || arg === "-h") {
          console.log(USAGE);
          return 0;
        } else {
          console.error(`Unknown option "${arg}"\n\n${USAGE}`);
          return 64;
        }
      }
      const dbPath = fsDbPath();
      const db = openDb(dbPath);
      try {
        const st = getStatus(db, dbPath);
        if (jsonFlag) {
          console.log(JSON.stringify(st, null, 2));
        } else {
          console.log(`db      ${st.dbPath}`);
          console.log(
            `nodes   ${st.totalNodes} (${st.dirs} dirs, ${st.files} files, ${st.projects} projects, ${st.skipped} skipped, ${st.enriched} enriched)`,
          );
          console.log(`roots   ${st.rootPaths.length ? st.rootPaths.join(", ") : "(none)"}`);
          console.log(`log     ${fsRefreshLogPath()}`);
        }
        return 0;
      } finally {
        db.close();
      }
    }
    case "refresh": {
      let semantic = false;
      let force = false;
      let jsonFlag = false;
      let limit = 25;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === "--semantic") semantic = true;
        else if (arg === "--force") force = true;
        else if (arg === "--json") jsonFlag = true;
        else if (arg === "--limit") {
          const val = Number.parseInt(rest[++i] ?? "", 10);
          if (!Number.isFinite(val) || val < 1 || val > 100) {
            console.error("--limit must be an integer between 1 and 100");
            return 64;
          }
          limit = val;
        } else if (arg === "--help" || arg === "-h") {
          console.log(USAGE);
          return 0;
        } else {
          console.error(`Unknown option "${arg}"\n\n${USAGE}`);
          return 64;
        }
      }
      const result = await runFsRefresh({ semantic, force, limit });
      if (jsonFlag) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `scanned ${result.scan.scannedDirs} dirs, ${result.scan.scannedFiles} files (added ${result.scan.added}, updated ${result.scan.updated}, removed ${result.scan.removed}); enriched ${result.enrichedCount} (semantic=${result.semantic})`,
        );
      }
      return 0;
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;
    default:
      console.error(`Unknown fs subcommand "${sub}"\n\n${USAGE}`);
      return 64;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await fsCmd(process.argv.slice(2));
}
