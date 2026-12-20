import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "improve-codebase", "scripts", "finding-repeats.mjs");
const BASE = mkdtempSync(join(tmpdir(), "finding-repeats-"));
after(() => rmSync(BASE, { recursive: true, force: true }));

function finding(n, title, cite, severity = "medium") {
  return `### S${n}: ${title}\nStatus: fixed\nSeverity: ${severity}\nWhere: src/a.ts:1\nFinding: x\nCite: ${cite}\nResolution: done\n`;
}

/** Make a folder with one review per task. `tasks` maps a task name to an array of finding texts. */
function fixture(tasks, file = "review.md") {
  const dir = mkdtempSync(join(BASE, "d-"));
  for (const [task, items] of Object.entries(tasks)) {
    mkdirSync(join(dir, task));
    writeFileSync(join(dir, task, file), `# Review: ${task}\n\n## Standards\n${items.join("\n")}\n## Spec\nNo findings.\n`);
  }
  return dir;
}

function run(args) {
  const r = spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("groups by Cite rule, ignoring case and punctuation", () => {
  const dir = fixture({
    t1: [finding(1, "Comment restates code", "RULES.md: No-Restating-Comments")],
    t2: [finding(1, "Another title", "rules.md no restating comments.")],
    t3: [finding(1, "Third title", "RULES.md - no restating comments")],
  });
  const r = run(["--dir", dir, "--json"]);
  assert.equal(r.code, 0);
  const { groups } = JSON.parse(r.out);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, "rules md no restating comments");
  assert.equal(groups[0].tasks, 3);
  assert.equal(groups[0].findings, 3);
  assert.equal(groups[0].examples.length, 2);
});

test("groups by title words when Cite names no rule", () => {
  const dir = fixture({
    t1: [finding(1, "Money is handled as a float", "none")],
    t2: [finding(1, "Money handled as float", "")],
    t3: [finding(1, "The money is handled as a Float!", "n/a")],
  });
  const { groups } = JSON.parse(run(["--dir", dir, "--json"]).out);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, "money handled float");
  assert.equal(groups[0].tasks, 3);
});

test("min-tasks threshold filters groups and counts tasks, not findings", () => {
  const dir = fixture({
    t1: [finding(1, "Weak test", "R1"), finding(2, "Weak test again", "R1")],
    t2: [finding(1, "Weak test", "R1")],
    t3: [finding(1, "Other", "R2")],
  });
  assert.equal(JSON.parse(run(["--dir", dir, "--json"]).out).groups.length, 0);
  const two = JSON.parse(run(["--dir", dir, "--json", "--min-tasks", "2"]).out).groups;
  assert.equal(two.length, 1);
  assert.equal(two[0].tasks, 2);
  assert.equal(two[0].findings, 3);
  const r = run(["--dir", dir]);
  assert.equal(r.code, 0);
  assert.match(r.out, /No finding kind repeats/);
});

test("text output sorts by task count and shows the suggestion", () => {
  const dir = fixture({
    t1: [finding(1, "A", "R1", "high"), finding(2, "B", "R2")],
    t2: [finding(1, "A", "R1", "low"), finding(2, "B", "R2")],
    t3: [finding(1, "A", "R1")],
  });
  const r = run(["--dir", dir, "--min-tasks", "2"]);
  assert.equal(r.code, 0);
  assert.ok(r.out.indexOf("1. r1") !== -1 && r.out.indexOf("1. r1") < r.out.indexOf("2. r2"));
  assert.match(r.out, /tasks: 3, findings: 3, severities: high 1, low 1, medium 1/);
  assert.match(r.out, /suggestion: make this a lint rule or a test, then delete the review rule/);
});

test("reads extra review*.md files in a task folder", () => {
  const dir = fixture({ t1: [finding(1, "X", "R9")], t2: [finding(1, "X", "R9")] });
  writeFileSync(join(dir, "t3-extra.md"), "ignored");
  mkdirSync(join(dir, "t3"));
  writeFileSync(join(dir, "t3", "review-2.md"), `# Review: t3\n\n## Standards\n${finding(1, "X", "R9")}`);
  const { groups } = JSON.parse(run(["--dir", dir, "--json"]).out);
  assert.equal(groups[0].tasks, 3);
});

test("control characters are stripped from output", () => {
  const evil = "Bad\u001b[31m title\u0007 \u0000with\u001b]0;pwn\u0007 codes";
  const dir = fixture({
    t1: [finding(1, evil, "none")],
    t2: [finding(1, evil, "none")],
    t3: [finding(1, evil, "none")],
  });
  for (const args of [[], ["--json"]]) {
    const r = run(["--dir", dir, ...args]);
    assert.equal(r.code, 0);
    assert.doesNotMatch(r.out, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  }
});

test("missing folder and bad usage give exit 2", () => {
  assert.equal(run(["--dir", join(BASE, "nope")]).code, 2);
  assert.equal(run(["--min-tasks", "x"]).code, 2);
  assert.equal(run(["--bogus"]).code, 2);
});

test("keyOf: cites of one rule in other words share one key", async () => {
  const { keyOf } = await import("../../skills/improve-codebase/scripts/finding-repeats.mjs");
  const k = (cite) => keyOf({ cite, title: "x" }).key;
  assert.equal(k("CLAUDE.md rule 11"), "claude md rule 11");
  assert.equal(k("CLAUDE.md, rules for every change, 11; rules/code.md R18"), "claude md rule 11");
  assert.equal(k("CLAUDE.md project rule 2"), "claude md project rule 2");
  assert.equal(k("test-craft section 5"), "test-craft section 5".replace("-", " "));
});

test("cli: a run through a symlinked skill folder still prints the report", () => {
  const link = mkdtempSync(join(tmpdir(), "finding-repeats-link-"));
  const dir = mkdtempSync(join(tmpdir(), "finding-repeats-data-"));
  try {
    symlinkSync(dirname(SCRIPT), join(link, "scripts"));
    const r = spawnSync("node", [join(link, "scripts", "finding-repeats.mjs"), "--dir", dir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.notEqual(r.stdout, "", "main() ran and printed the report");
  } finally {
    rmSync(link, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
