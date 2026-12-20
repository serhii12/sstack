import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkFlaky, dayNumber, main } from "../../skills/land/scripts/flaky-lint.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "..", "skills", "land", "scripts", "flaky-lint.mjs");
const TODAY = "2026-12-10";

function project(files = { "tests/a.test.mjs": "x", "tests/b.test.mjs": "x" }) {
  const dir = mkdtempSync(join(tmpdir(), "flaky-lint-"));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  return dir;
}
const rules = (text, root, today = TODAY) => checkFlaky(text, { root, today }).problems.map((p) => p.rule);
const TABLE = (...rows) => `| Test | Added | Owner | Exit | Reason |\n| --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`;
const GOOD = "| tests/a.test.mjs | 2026-12-01 | @kim | 2026-12-20 | times out on a slow disk |";

test("a clean table passes", () => {
  const root = project();
  try {
    const r = checkFlaky(TABLE(GOOD), { root, today: TODAY });
    assert.equal(r.entries, 1);
    assert.deepEqual(r.problems, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a clean list passes", () => {
  const root = project();
  try {
    assert.deepEqual(rules("# Flaky\n\n- tests/a.test.mjs | 2026-12-01 | @kim | 2026-12-20 | slow disk\n", root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("field: each missing field is reported", () => {
  const root = project();
  try {
    assert.deepEqual(rules("- tests/a.test.mjs | 2026-12-01 | | 2026-12-20 | why\n", root), ["field"]);
    assert.deepEqual(rules("- tests/a.test.mjs | 2026-12-01 | @kim | 2026-12-20\n", root), ["field"]);
    assert.deepEqual(rules("- tests/a.test.mjs\n", root).filter((r) => r === "field").length, 4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("path: missing, absolute and outside paths fail", () => {
  const root = project();
  try {
    assert.deepEqual(rules(TABLE("| tests/none.test.mjs | 2026-12-01 | @kim | 2026-12-20 | r |"), root), ["path"]);
    assert.deepEqual(rules(TABLE("| /etc/hosts | 2026-12-01 | @kim | 2026-12-20 | r |"), root), ["path"]);
    assert.deepEqual(rules(TABLE("| ../x.test.mjs | 2026-12-01 | @kim | 2026-12-20 | r |"), root), ["path"]);
    assert.deepEqual(rules(TABLE("| tests | 2026-12-01 | @kim | 2026-12-20 | r |"), root), ["path"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("date: invalid dates fail", () => {
  const root = project();
  try {
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2026-02-30 | @kim | 2026-12-20 | r |"), root), ["date"]);
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2026-12-01 | @kim | soon | r |"), root), ["date"]);
    assert.equal(dayNumber("2026-13-01"), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("window: exit over 30 days or before added fails, exactly 30 passes", () => {
  const root = project();
  try {
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2026-12-01 | @kim | 2026-12-31 | r |"), root, "2026-12-01"), []);
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2026-12-01 | @kim | 2027-01-01 | r |"), root, "2026-12-01"), ["window"]);
    // An exit before the added date is also expired on the added day.
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2026-12-05 | @kim | 2026-12-04 | r |"), root, "2026-12-05"), ["expired", "window"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("expired: exit date before today fails, today passes", () => {
  const root = project();
  try {
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2026-11-20 | @kim | 2026-12-09 | r |"), root), ["expired"]);
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2026-11-20 | @kim | 2026-12-10 | r |"), root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("date: an added date after today fails, so a far date cannot keep an entry forever", () => {
  const root = project();
  try {
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2099-01-01 | @kim | 2099-01-20 | r |"), root), ["date"]);
    assert.deepEqual(rules(TABLE("| tests/a.test.mjs | 2026-12-10 | @kim | 2026-12-20 | r |"), root), [], "added today passes");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("duplicate: a path twice fails", () => {
  const root = project();
  try {
    assert.deepEqual(rules(TABLE(GOOD, GOOD), root), ["duplicate"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("main: missing file is clean, exit 0", () => {
  const root = project();
  try {
    const out = [];
    assert.equal(main(["--root", root], (l) => out.push(l)), 0);
    assert.match(out[0], /no quarantine file/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("main: exit codes 0, 1 and 2", () => {
  const root = project({ "tests/a.test.mjs": "x", "docs/agents/flaky.md": TABLE(GOOD) });
  try {
    const out = [];
    assert.equal(main(["--root", root, "--today", TODAY], (l) => out.push(l)), 0);
    assert.equal(main(["--root", root, "--today", "2027-02-01"], (l) => out.push(l)), 1);
    assert.match(out.join("\n"), /flaky\.md:3 {2}expired {2}.*\. Fix: /);
    const quiet = () => {};
    assert.equal(main(["--bogus"], quiet, quiet), 2);
    assert.equal(main(["--file"], quiet, quiet), 2);
    assert.equal(main(["--today", "nope"], quiet, quiet), 2);
    assert.equal(main(["--root", join(root, "nope")], quiet, quiet), 2);
    assert.equal(main(["--root", root, "--file", "docs"], quiet, quiet), 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("cli: runs as a script and uses --file", () => {
  const root = project({ "tests/a.test.mjs": "x", "q.md": TABLE(GOOD) });
  try {
    const r = spawnSync("node", [SCRIPT, "--root", root, "--file", "q.md", "--today", TODAY], { encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /1 entry\(ies\), 0 problem\(s\)/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
