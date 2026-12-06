import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, it } from "vitest";
import { assertWorkBranch, worktreeBaseDir, worktreePath } from "../scripts/worktree.ts";

describe("ops worktree paths", () => {
  it("places linked checkouts under the configured worktree root", () => {
    const root = join("C:", "code", "app");
    const wtRoot = join("C:", "temp", "worktrees");
    assert.equal(
      worktreePath(root, "octocat/feat/health-check", wtRoot),
      join(resolve(wtRoot), basename(root), "octocat", "feat", "health-check"),
    );
  });
  it("defaults to <tmpdir>/ops-worktrees outside the projects parent directory", () => {
    const root = join("C:", "code", "app");
    const prev = process.env.OPS_WORKTREE_ROOT;
    delete process.env.OPS_WORKTREE_ROOT;
    try {
      const target = worktreePath(root, "octocat/feat/health-check");
      assert.equal(
        target,
        join(tmpdir(), "ops-worktrees", basename(root), "octocat", "feat", "health-check"),
      );
      assert.ok(!target.startsWith(dirname(root)));
      assert.equal(worktreeBaseDir(), join(tmpdir(), "ops-worktrees"));
    } finally {
      if (prev !== undefined) process.env.OPS_WORKTREE_ROOT = prev;
    }
  });
  it("keeps distinct users from colliding on the same kebab name", () => {
    const root = join("C:", "code", "app");
    const wtRoot = join("C:", "temp", "worktrees");
    assert.notEqual(
      worktreePath(root, "octocat/feat/health-check", wtRoot),
      worktreePath(root, "alice/feat/health-check", wtRoot),
    );
  });
  it("accepts GitOps work branch names and rejects the rest", () => {
    assertWorkBranch("octocat/fix/login-timeout");
    assert.throws(() => assertWorkBranch("dev"), /must be/);
    assert.throws(() => assertWorkBranch("octocat/feature/x"), /must be/);
    assert.throws(() => assertWorkBranch("octocat/feat/Health"), /must be/);
  });
});
