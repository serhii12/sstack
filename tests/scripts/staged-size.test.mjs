import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "setup", "scripts", "staged-size.mjs");
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
delete GIT_ENV.SSTACK_MAX_FILE_TOKENS;

function repoWith(files) {
  const repo = mkdtempSync(join(tmpdir(), "staged-size-"));
  spawnSync("git", ["init", "-q"], { cwd: repo, env: GIT_ENV });
  for (const [name, data] of Object.entries(files)) writeFileSync(join(repo, name), data);
  spawnSync("git", ["add", "-A"], { cwd: repo, env: GIT_ENV });
  return repo;
}

function run(repo, args = [], env = {}) {
  return spawnSync("node", [SCRIPT, ...args, repo], { encoding: "utf8", env: { ...GIT_ENV, ...env } });
}

test("a staged file over the cap fails with a Fix line", () => {
  const repo = repoWith({ "big.txt": "x".repeat(404) });
  const r = run(repo, ["--max-tokens", "100"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /big\.txt: about 101 tokens, the cap is 100\. Fix: split the file, or raise the cap\./);
  rmSync(repo, { recursive: true });
});

test("a staged file at the cap passes", () => {
  const repo = repoWith({ "ok.txt": "x".repeat(400) });
  assert.equal(run(repo, ["--max-tokens", "100"]).status, 0);
  rmSync(repo, { recursive: true });
});

test("no cap set means off: exit 0 and no output", () => {
  const repo = repoWith({ "big.txt": "x".repeat(100000) });
  const r = run(repo);
  assert.equal(r.status, 0);
  assert.equal(r.stdout + r.stderr, "");
  rmSync(repo, { recursive: true });
});

test("a binary file is skipped", () => {
  const repo = repoWith({ "bin.dat": Buffer.concat([Buffer.from([0]), Buffer.alloc(10000, 65)]) });
  assert.equal(run(repo, ["--max-tokens", "10"]).status, 0);
  rmSync(repo, { recursive: true });
});

test("the env var sets the cap, and the flag wins", () => {
  const repo = repoWith({ "big.txt": "x".repeat(404) });
  assert.equal(run(repo, [], { SSTACK_MAX_FILE_TOKENS: "100" }).status, 1);
  assert.equal(run(repo, ["--max-tokens", "500"], { SSTACK_MAX_FILE_TOKENS: "100" }).status, 0);
  rmSync(repo, { recursive: true });
});

test("the size comes from the staged blob, not the working tree", () => {
  const repo = repoWith({ "f.txt": "x".repeat(404) });
  writeFileSync(join(repo, "f.txt"), "small");
  assert.equal(run(repo, ["--max-tokens", "100"]).status, 1);
  rmSync(repo, { recursive: true });
});

test("a bad number is a usage error with Fix", () => {
  const repo = repoWith({ "a.txt": "a" });
  for (const bad of ["abc", "0", "-5", "1.5"]) {
    const r = run(repo, ["--max-tokens", bad]);
    assert.equal(r.status, 2, bad);
    assert.match(r.stderr, /Fix:/);
  }
  const e = run(repo, [], { SSTACK_MAX_FILE_TOKENS: "abc" });
  assert.equal(e.status, 2);
  assert.match(e.stderr, /Fix:/);
  rmSync(repo, { recursive: true });
});

test("--help exits 0 with a Usage line", () => {
  const r = spawnSync("node", [SCRIPT, "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage:/);
});
