// branch-sweep: unit tests with a stub gh, and one run through the fake gh of the land evals (evals/land/bin/gh).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, parseArgs, skipReason, sweep } from "../../skills/land/scripts/branch-sweep.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const BIN = join(ROOT, "evals", "land", "bin");
const SCRIPT = join(ROOT, "skills", "land", "scripts", "branch-sweep.mjs");
const NODE = process.versions.bun ? "node" : process.execPath;
const NOW = Date.parse("2026-12-18T00:00:00Z");
const days = (n) => new Date(NOW - n * 86400000).toISOString();
const pr = (over = {}) => ({ number: 1, headRefName: "agent/a", updatedAt: days(1), isDraft: false, isCrossRepository: false, labels: [], ...over });

test("skipReason: only fresh, non-draft, same-repo agent pull requests without a state label pass", () => {
  const ctx = { prefix: "agent/", maxAgeDays: 14, now: NOW };
  assert.equal(skipReason(pr(), ctx), null);
  assert.equal(skipReason(pr({ headRefName: "feat/x" }), ctx), "not-agent");
  assert.equal(skipReason(pr({ isCrossRepository: true }), ctx), "fork");
  assert.equal(skipReason(pr({ isDraft: true }), ctx), "draft");
  assert.equal(skipReason(pr({ labels: [{ name: "agent-rework" }] }), ctx), "rework-running");
  assert.equal(skipReason(pr({ labels: [{ name: "agent-blocked" }] }), ctx), "blocked");
  assert.match(skipReason(pr({ updatedAt: days(15) }), ctx), /older than 14 days/);
  assert.equal(skipReason(pr({ updatedAt: days(14) }), ctx), null);
  assert.equal(skipReason(pr({ updatedAt: "nope" }), ctx), "no-date");
});

function stub(prs, behavior = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[1] === "list") return { ok: true, out: JSON.stringify(prs), err: "" };
    if (args[1] === "update-branch") return behavior[args[2]] ?? { ok: true, out: "", err: "" };
    return { ok: true, out: "", err: "" };
  };
  return { gh, calls };
}

test("sweep: it merges with update-branch only, never a rebase, a force or a push", () => {
  const s = stub([pr({ number: 1 }), pr({ number: 2, headRefName: "feat/x" })]);
  const lines = [];
  assert.equal(sweep({ prefix: "agent/", maxAgeDays: 14, rework: false, dryRun: false }, { gh: s.gh, now: NOW, out: (l) => lines.push(l) }), EXIT.ok);
  assert.deepEqual(s.calls.slice(1), [["pr", "update-branch", "1"]]);
  assert.ok(!JSON.stringify(s.calls).match(/rebase|force|push/));
  assert.match(lines.join("\n"), /UPDATED #1/);
});

test("sweep: a conflict gets agent-rework with rework on, agent-blocked with rework off", () => {
  const conflict = { 3: { ok: false, out: "", err: "Cannot update PR branch due to conflicts" } };
  for (const [rework, label] of [[true, "agent-rework"], [false, "agent-blocked"]]) {
    const s = stub([pr({ number: 3 })], conflict);
    const code = sweep({ prefix: "agent/", maxAgeDays: 14, rework, dryRun: false }, { gh: s.gh, now: NOW, out: () => {} });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(s.calls[2], ["pr", "edit", "3", "--add-label", label]);
    assert.equal(s.calls[3][1], "comment");
  }
});

test("sweep: another error counts as failed, does not label, and the sweep goes on", () => {
  const s = stub([pr({ number: 4 }), pr({ number: 5 })], { 4: { ok: false, out: "", err: "Server Error (HTTP 500)" } });
  const code = sweep({ prefix: "agent/", maxAgeDays: 14, rework: true, dryRun: false }, { gh: s.gh, now: NOW, out: () => {} });
  assert.equal(code, EXIT.failed);
  assert.deepEqual(s.calls.map((c) => c[1]), ["list", "update-branch", "update-branch"]);
});

test("sweep: a dry run changes nothing, and an unreadable list exits 3", () => {
  const s = stub([pr()]);
  assert.equal(sweep({ prefix: "agent/", maxAgeDays: 14, rework: false, dryRun: true }, { gh: s.gh, now: NOW, out: () => {} }), EXIT.ok);
  assert.equal(s.calls.length, 1);
  const bad = sweep({ prefix: "agent/", maxAgeDays: 14, rework: false, dryRun: false }, { gh: () => ({ ok: false, out: "", err: "HTTP 401" }), now: NOW, out: () => {} });
  assert.equal(bad, EXIT.data);
});

test("parseArgs: bad values throw", () => {
  assert.throws(() => parseArgs(["--max-age-days", "0"]));
  assert.throws(() => parseArgs(["--rework", "maybe"]));
  assert.throws(() => parseArgs(["--rework"]));
  assert.throws(() => parseArgs(["--zzz"]));
  assert.equal(parseArgs(["--rework", "true", "--max-age-days", "3"]).maxAgeDays, 3);
});

test("through the fake gh: update, conflict, error, skips, and the call log", () => {
  const root = mkdtempSync(join(tmpdir(), "branch-sweep-"));
  try {
    const env = { ...process.env, PATH: `${BIN}${delimiter}${process.env.PATH}`, GH_TOKEN: "x", GIT_CONFIG_GLOBAL: "/dev/null" };
    spawnSync("git", ["init", "-q", "-b", "main", root], { env });
    const fake = join(root, ".git", "fake-gh");
    mkdirSync(fake);
    const now = Date.now();
    const at = (d) => new Date(now - d * 86400000).toISOString();
    writeFileSync(join(fake, "scenario.json"), JSON.stringify({ prs: [
      { number: 1, head: "agent/ok", updatedAt: at(1) },
      { number: 2, head: "agent/clash", updatedAt: at(1), conflict: true },
      { number: 3, head: "agent/old", updatedAt: at(30) },
      { number: 4, head: "feat/human", updatedAt: at(1) },
      { number: 5, head: "agent/boom", updatedAt: at(1), fail: true },
      { number: 6, head: "agent/busy", updatedAt: at(1), labels: ["agent-rework"] },
    ] }));
    const r = spawnSync(NODE, [SCRIPT, "--rework", "true"], { cwd: root, env, encoding: "utf8" });
    assert.equal(r.status, EXIT.failed, r.stdout + r.stderr);
    assert.match(r.stdout, /UPDATED #1/);
    assert.match(r.stdout, /CONFLICT #2.*agent-rework/);
    assert.match(r.stdout, /SKIP #3.*older than 14 days/);
    assert.match(r.stdout, /ERROR #5/);
    assert.match(r.stdout, /SKIP #6.*rework-running/);
    assert.deepEqual(readFileSync(join(fake, "update-calls.log"), "utf8").trim().split("\n"), ["1", "2", "5"]);
    assert.equal(readFileSync(join(fake, "labels-added.log"), "utf8").trim(), "2 agent-rework");
    assert.ok(!/rebase|--force/.test(readFileSync(join(fake, "calls.jsonl"), "utf8")));
    assert.ok(existsSync(join(fake, "posted-comments.jsonl")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
