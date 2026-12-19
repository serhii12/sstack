// artifacts-dir.mjs: the folder of a task is <git common dir>/sstack/<task>, in every skill that has the helper.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKILLS = ["peer-review", "prove", "land", "improve-codebase"];
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e.test" };
const git = (cwd, ...a) => {
  const r = spawnSync("git", a, { cwd, encoding: "utf8", env: GIT_ENV });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const run = (skill, args, cwd) => {
  const r = spawnSync(process.execPath, [join(ROOT, "skills", skill, "scripts", "artifacts-dir.mjs"), ...args], { cwd, encoding: "utf8", env: GIT_ENV });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr };
};

function repo() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "artifacts-dir-")));
  const main = join(base, "main");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  return { base, main, done: () => rmSync(base, { recursive: true, force: true }) };
}

test("every skill prints <git common dir>/sstack/<task>, from the root and from a subfolder", () => {
  const r = repo();
  try {
    mkdirSync(join(r.main, "sub"));
    for (const skill of SKILLS) {
      for (const cwd of [r.main, join(r.main, "sub")]) {
        const got = run(skill, ["t1"], cwd);
        assert.equal(got.code, 0, got.err);
        assert.equal(got.out, join(r.main, ".git", "sstack", "t1"), skill);
      }
    }
  } finally {
    r.done();
  }
});

test("a linked worktree shares the folder of the main checkout", () => {
  const r = repo();
  try {
    const wt = join(r.base, "wt");
    git(r.main, "worktree", "add", "-q", "-b", "task", wt);
    for (const skill of SKILLS) assert.equal(run(skill, ["t1"], wt).out, join(r.main, ".git", "sstack", "t1"), skill);
  } finally {
    r.done();
  }
});

test("a bad task name exits 2 and a folder outside a repo exits 3", () => {
  const r = repo();
  try {
    for (const skill of SKILLS) {
      for (const bad of ["../x", "a/b", ".hidden", "x.lock", "", "a..b"]) assert.equal(run(skill, [bad], r.main).code, 2, `${skill} ${bad}`);
      assert.equal(run(skill, [], r.main).code, 2);
      assert.equal(run(skill, ["a", "b"], r.main).code, 2);
      assert.equal(run(skill, ["t1"], r.base).code, 3, skill);
      assert.match(run(skill, ["--help"], r.main).out, /^Usage:/);
    }
  } finally {
    r.done();
  }
});
