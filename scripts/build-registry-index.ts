#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ResolvedBinary, resolveBinary } from "../packages/core/cli.ts";
import { REPO_ROOT } from "./lib.ts";

function findLitemcpBinary(): ResolvedBinary {
  try {
    return resolveBinary("litemcp");
  } catch {
    const siblingCli = resolve(REPO_ROOT, "..", "litemcp", "src", "cli.ts");
    if (existsSync(siblingCli)) return { command: process.execPath, prefixArgs: [siblingCli] };
    throw new Error("Could not locate `litemcp` binary on PATH or at ../litemcp/src/cli.ts.");
  }
}

const bin = findLitemcpBinary();
const outPath = join(REPO_ROOT, "registry", "index.json");
const args = [...bin.prefixArgs, "publish-index", REPO_ROOT, "--out", outPath, "--name", "tickit"];

const gitUrl = process.env.TICKIT_REGISTRY_GIT_URL?.trim();
const gitRef = process.env.TICKIT_REGISTRY_GIT_REF?.trim();
if (gitUrl && gitRef) {
  args.push("--git-url", gitUrl, "--git-ref", gitRef);
}

const res = spawnSync(bin.command, args, { stdio: "inherit" });
if (res.status !== 0) {
  process.exit(res.status ?? 1);
}
