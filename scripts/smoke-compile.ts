#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveBinary } from "../packages/core/cli.ts";
import { findSecrets } from "../packages/core/redact.ts";
import { listPlugins, REPO_ROOT } from "./lib.ts";

export const ALL_TARGETS = [
  "cursor",
  "antigravity",
  "claude-code",
  "codex",
  "gemini-cli",
  "opencode",
  "copilot",
] as const;

export const DOCTOR_TARGETS = [
  "cursor",
  "antigravity",
  "claude-code",
  "codex",
  "gemini-cli",
] as const;

export type CompileTarget = (typeof ALL_TARGETS)[number];
export type DoctorTarget = (typeof DOCTOR_TARGETS)[number];

export interface ResolvedCli {
  command: string;
  baseArgs: string[];
  label: string;
}

export interface DoctorCheck {
  id: string;
  status: "pass" | "warn" | "fail";
  message: string;
}

export interface DoctorReport {
  ok: boolean;
  counts: { pass: number; warn: number; fail: number };
  checks: DoctorCheck[];
}

export function splitCommandLine(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? "";
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

export function resolveLitemcpCommand(
  env: NodeJS.ProcessEnv = process.env,
  repoRoot: string = REPO_ROOT,
): ResolvedCli {
  const explicit = env.LITEMCP_BIN?.trim();
  if (explicit) {
    const parts = splitCommandLine(explicit);
    const [head, ...rest] = parts;
    if (!head) throw new Error("LITEMCP_BIN is empty");
    if (head === "node") {
      return {
        command: process.execPath,
        baseArgs: rest,
        label: explicit,
      };
    }
    if (/\.(?:mjs|cjs|js|ts)$/i.test(head)) {
      return {
        command: process.execPath,
        baseArgs: [head, ...rest],
        label: `${process.execPath} ${parts.join(" ")}`,
      };
    }
    try {
      const bin = resolveBinary(head);
      return {
        command: bin.command,
        baseArgs: [...bin.prefixArgs, ...rest],
        label: explicit,
      };
    } catch {
      return {
        command: head,
        baseArgs: rest,
        label: explicit,
      };
    }
  }

  try {
    const bin = resolveBinary("litemcp");
    return {
      command: bin.command,
      baseArgs: bin.prefixArgs,
      label: "litemcp (PATH)",
    };
  } catch {
    // Fall through to local checkout candidates.
  }

  const candidates = [
    join(dirname(repoRoot), "litemcp", "dist", "cli.js"),
    join(dirname(repoRoot), "litemcp", "src", "cli.ts"),
    join(repoRoot, ".ci-litemcp", "dist", "cli.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return {
        command: process.execPath,
        baseArgs: [candidate],
        label: candidate,
      };
    }
  }

  throw new Error(
    `Could not resolve litemcp CLI. Set LITEMCP_BIN, add litemcp to PATH, or check out ${candidates.join(", ")}.`,
  );
}

function runCli(
  cli: ResolvedCli,
  args: string[],
  cwd: string,
): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(cli.command, [...cli.baseArgs, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 120000,
  });
  if (res.error) throw res.error;
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function collectFiles(root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function collectLiteralTokens(env: NodeJS.ProcessEnv = process.env): string[] {
  const tokens = new Set<string>();
  for (const key of ["OPS_MCP_TOKEN", "OPS_SERVE_TOKEN"]) {
    const val = env[key]?.trim();
    if (val && val.length >= 8) tokens.add(val);
  }
  const tokenFile = join(env.OPS_HOME || join(homedir(), ".ops"), "serve.token");
  if (existsSync(tokenFile)) {
    const val = readFileSync(tokenFile, "utf8").trim();
    if (val.length >= 8) tokens.add(val);
  }
  return [...tokens];
}

export function scanCompiledOutput(
  target: CompileTarget,
  outDir: string,
  literalTokens: readonly string[],
): { fileCount: number; errors: string[] } {
  const files = collectFiles(outDir);
  const errors: string[] = [];
  if (files.length === 0) {
    errors.push(`${target}: no files emitted into ${outDir}`);
    return { fileCount: 0, errors };
  }

  const rootResolved = resolve(outDir);
  for (const file of files) {
    const rel = resolve(file)
      .slice(rootResolved.length + 1)
      .replaceAll("\\", "/");
    const content = readFileSync(file, "utf8");

    if (rel.includes("CURSOR_PLUGIN_ROOT") || content.includes("CURSOR_PLUGIN_ROOT")) {
      errors.push(`${target}: leaked CURSOR_PLUGIN_ROOT in ${rel}`);
    }
    const isCursorManifest =
      target === "cursor" && /(?:^|\/)\.cursor-plugin\/plugin\.json$/.test(rel);
    if (
      content.includes(".cursor-plugin") ||
      (rel.includes(".cursor-plugin") && !isCursorManifest)
    ) {
      errors.push(`${target}: leaked .cursor-plugin reference in ${rel}`);
    }
    if (content.includes("${PLUGIN_ROOT}")) {
      errors.push(`${target}: unresolved \${PLUGIN_ROOT} in ${rel}`);
    }
    const secretKinds = findSecrets(content);
    if (secretKinds.length > 0) {
      errors.push(`${target}: leaked secret pattern (${secretKinds.join(", ")}) in ${rel}`);
    }
    for (const tok of literalTokens) {
      if (content.includes(tok)) {
        errors.push(`${target}: leaked literal token in ${rel}`);
      }
    }
  }
  return { fileCount: files.length, errors };
}

export function validateDoctorReport(target: DoctorTarget, report: DoctorReport): string[] {
  const errors: string[] = [];
  const fails = report.checks.filter((c) => c.status === "fail");
  if (!report.ok || report.counts.fail > 0 || fails.length > 0) {
    errors.push(
      `${target}: doctor reported failures: ${fails.map((f) => `${f.id} (${f.message})`).join("; ") || "ok=false"}`,
    );
  }
  if (target === "cursor" || target === "antigravity") {
    const pluginsCheck = report.checks.find((c) => c.id === "bundles:plugins");
    if (pluginsCheck?.status !== "pass") {
      errors.push(
        `${target}: expected bundles:plugins=pass, got ${pluginsCheck?.status ?? "missing"}`,
      );
    }
    const dispatchCheck = report.checks.find((c) => c.id === "dispatch:targets");
    if (dispatchCheck?.status !== "pass") {
      errors.push(
        `${target}: expected dispatch:targets=pass, got ${dispatchCheck?.status ?? "missing"}`,
      );
    }
  }
  if (target === "antigravity") {
    const varsCheck = report.checks.find((c) => c.id === "antigravity:variables");
    if (varsCheck?.status !== "pass") {
      errors.push(
        `${target}: expected antigravity:variables=pass, got ${varsCheck?.status ?? "missing"}`,
      );
    }
  }
  return errors;
}

export function runSmokeCompile(repoRoot: string = REPO_ROOT): void {
  const cli = resolveLitemcpCommand(process.env, repoRoot);
  process.stdout.write(`Using litemcp: ${cli.label}\n`);

  const inspectHuman = runCli(cli, ["inspect", "."], repoRoot);
  if (inspectHuman.status !== 0) {
    throw new Error(
      `litemcp inspect . failed (exit ${inspectHuman.status}):\n${inspectHuman.stderr}`,
    );
  }
  const inspectJson = runCli(cli, ["inspect", ".", "--json"], repoRoot);
  if (inspectJson.status !== 0) {
    throw new Error(
      `litemcp inspect . --json failed (exit ${inspectJson.status}):\n${inspectJson.stderr}`,
    );
  }
  const inspected = JSON.parse(inspectJson.stdout) as Array<{
    name: string;
    sourceHarness: string;
  }>;
  const expectedPlugins = listPlugins();
  const inspectedNames = new Set(inspected.map((p) => p.name));
  const missing = expectedPlugins.filter((p) => !inspectedNames.has(p));
  if (missing.length > 0) {
    throw new Error(`litemcp inspect missed canonical plugin(s): ${missing.join(", ")}`);
  }
  const nonCanonical = inspected.filter((p) => p.sourceHarness !== "canonical");
  if (nonCanonical.length > 0) {
    throw new Error(
      `Expected canonical sourceHarness for all plugins, got: ${nonCanonical.map((p) => `${p.name}=${p.sourceHarness}`).join(", ")}`,
    );
  }
  process.stdout.write(`Verified inspect: ${inspected.length} canonical plugins\n`);

  const tmpRoot = mkdtempSync(join(tmpdir(), "tickit-smoke-compile-"));
  const literalTokens = collectLiteralTokens();
  const failures: string[] = [];

  try {
    for (const target of ALL_TARGETS) {
      const outDir = join(tmpRoot, target);
      const compiled = runCli(
        cli,
        [
          "compile",
          ".",
          "--to",
          target,
          "--out",
          outDir,
          "--bridge-self",
          "--multiplex",
          "--stdio-env-proxy",
          "--token-file",
          "~/.ops/serve.token",
        ],
        repoRoot,
      );
      const combinedLogs = `${compiled.stdout}\n${compiled.stderr}`;
      if (compiled.status !== 0) {
        failures.push(
          `${target}: compile failed (exit ${compiled.status}): ${compiled.stderr.trim()}`,
        );
        continue;
      }
      if (/\[ERROR\]/i.test(combinedLogs)) {
        failures.push(`${target}: compile emitted [ERROR] log:\n${combinedLogs.trim()}`);
      }

      const scan = scanCompiledOutput(target, outDir, literalTokens);
      failures.push(...scan.errors);

      let doctorNote = "";
      if ((DOCTOR_TARGETS as readonly string[]).includes(target)) {
        // Offline CI does not run the loopback serve hub; omit --probe-url so unreachable probes warn instead of failing.
        const doc = runCli(cli, ["doctor", "--dir", outDir, "--json"], repoRoot);
        if (doc.status !== 0) {
          failures.push(
            `${target}: doctor exited ${doc.status}: ${doc.stderr.trim() || doc.stdout.trim()}`,
          );
        } else {
          const report = JSON.parse(doc.stdout) as DoctorReport;
          failures.push(...validateDoctorReport(target as DoctorTarget, report));
          doctorNote = ` | doctor: ${report.counts.pass} pass, ${report.counts.warn} warn, ${report.counts.fail} fail`;
        }
      }
      process.stdout.write(
        `OK  ${target.padEnd(12)} ${String(scan.fileCount).padStart(4)} files${doctorNote}\n`,
      );
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    throw new Error(`Smoke compile failures:\n- ${failures.join("\n- ")}`);
  }
}

const isDirectRun = process.argv[1]?.replaceAll("\\", "/").endsWith("scripts/smoke-compile.ts");
if (isDirectRun) {
  runSmokeCompile();
}
