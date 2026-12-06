// GENERATED from packages/core/paths.ts by scripts/sync-core.ts. Edit the source, then run `pnpm run sync`.
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { str, ToolError } from "./schema-helpers.ts";

const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;

/** Absolute Windows or POSIX path without shell metacharacters. */
export const absPath = (description: string) =>
  str(description, { pattern: '^([A-Za-z]:[\\\\/]|/)[^\\u0000<>|"?*]{0,400}$' });

/** True when `candidate` is equal to or nested inside `root`. */
export function isWithinRoot(candidate: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function resolveRealPath(target: string): string {
  const abs = resolve(target);
  const missing: string[] = [];
  let cursor = abs;
  while (true) {
    try {
      lstatSync(cursor);
      break;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) return abs;
      missing.unshift(basename(cursor));
      cursor = parent;
    }
  }
  try {
    const realBase = realpathSync(cursor);
    return missing.length ? join(realBase, ...missing) : realBase;
  } catch {
    throw new ToolError(`path contains a broken symlink: ${cursor}`);
  }
}

/**
 * Normalize an absolute path, reject `..` segments and enforce
 * `providers.<id>.scope.allowedRoots` (resolving symlinks) when configured.
 */
export function checkPath(
  raw: string,
  allowedRoots: string[] | undefined,
  providerId: string,
): string {
  const path = normalize(raw);
  if (!isAbsolute(path) || raw.split(/[\\/]/).includes("..")) {
    throw new ToolError("path must be absolute and must not contain '..'");
  }
  const roots = allowedRoots ?? [];
  if (roots.length) {
    const realTarget = resolveRealPath(path);
    if (!roots.some((root) => isWithinRoot(realTarget, resolveRealPath(root)))) {
      throw new ToolError(
        `${path} is outside providers.${providerId}.scope.allowedRoots (${roots.join(", ")})`,
      );
    }
  }
  return path;
}

/** Fresh directory for throwaway renders; directories older than a day are pruned. */
export function previewDir(providerId: string): string {
  const base = join(tmpdir(), `ops-${providerId}-preview`);
  mkdirSync(base, { recursive: true });
  const now = Date.now();
  for (const name of readdirSync(base)) {
    const path = join(base, name);
    try {
      if (now - statSync(path).mtimeMs > PREVIEW_TTL_MS)
        rmSync(path, { recursive: true, force: true });
    } catch {
      // Removed concurrently by another server.
    }
  }
  return mkdtempSync(join(base, "r-"));
}
