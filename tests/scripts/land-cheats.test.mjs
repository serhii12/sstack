import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RULES, filesFromGit, main, openHits, parseAllowed, scanFile, scanFiles, walkPatch } from "../../skills/land/scripts/land-cheats.mjs";
import { EXIT, cheatsOf, decide, reviewEvidence, simulatedGit, testWarning } from "../../skills/land/scripts/land-check.mjs";
import { levelOf, readConfig } from "../../skills/land/scripts/land-lib.mjs";
import { stateWith } from "./fixtures/land/helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "..", "skills", "land", "scripts", "land-cheats.mjs");
const patchOf = (added, start = 10) => `@@ -${start},0 +${start},${added.length} @@\n${added.map((l) => `+${l}`).join("\n")}\n`;
const one = (filename, added) => scanFile({ filename, patch: patchOf(added), additions: added.length });

test("walkPatch: numbers added lines from the new start, and gives a removed line the number of the next new line", () => {
  const p = "@@ -3,3 +3,3 @@\n a\n-old\n+new\n c\n@@ -20,1 +20,0 @@\n-gone\n";
  const w = walkPatch(p);
  assert.deepEqual(w.added, [{ line: 4, text: "new" }]);
  assert.deepEqual(w.removed, [{ line: 4, text: "old" }, { line: 21, text: "gone" }]);
  // A -U0 hunk of zero new lines starts after the named line, so the number is the same as with context.
  assert.deepEqual(walkPatch("@@ -4,1 +3,0 @@\n-old\n").removed, [{ line: 4, text: "old" }]);
});

test("each added-line cheat is found with its file and line", () => {
  const want = {
    "// eslint-disable-next-line no-unused-vars": "lint-disable", "/* oxlint-disable */": "lint-disable", "// biome-ignore lint: x": "lint-disable",
    "// prettier-ignore": "lint-disable", "x = 1  # noqa: E501": "lint-disable", "# pylint: disable=C0114": "lint-disable",
    "# rubocop:disable Style/X": "lint-disable", "x = f()  # nosec": "lint-disable",
    "// @ts-ignore": "ts-suppress", "// @ts-expect-error": "ts-suppress", "// @ts-nocheck": "ts-suppress",
    "it.skip('a', () => {})": "test-skip", "describe.only('a', f)": "test-skip", "xit('a', f)": "test-skip", "xdescribe('a', f)": "test-skip",
    "test.todo('a')": "test-skip", "@pytest.mark.skip(reason='x')": "test-skip",
  };
  for (const [text, rule] of Object.entries(want)) {
    const hits = one("src/a.mjs", ["ok", text]);
    assert.deepEqual(hits.map((h) => [h.file, h.line, h.rule]), [["src/a.mjs", 11, rule]], text);
  }
  for (const clean of ["const skipped = 1;", "expect(a).toBe(1)", "// a note about eslint", "it('skips nothing', f)", "fit = 3"]) assert.deepEqual(one("src/a.mjs", [clean]), [], clean);
});

test("only added lines count: a removed cheat and a context cheat are no hit", () => {
  const patch = "@@ -1,3 +1,2 @@\n // eslint-disable-next-line\n-// @ts-ignore\n it.skip('kept', f)\n";
  assert.deepEqual(scanFile({ filename: "a.mjs", patch, additions: 0 }), []);
});

test("a snapshot file is a hit, and so is a changed *.snap", () => {
  for (const f of ["src/__snapshots__/a.test.js.snap", "a/b.snap", "__snapshots__/x.txt"]) assert.deepEqual(scanFile({ filename: f, patch: patchOf(["x"]), additions: 1 }).map((h) => h.rule), ["snapshot"], f);
  assert.deepEqual(scanFile({ filename: "src/snap.mjs", patch: patchOf(["x"]), additions: 1 }), []);
});

test("an exemption or baseline file is a hit only when it grows", () => {
  const grow = { filename: ".eslintignore", patch: "@@ -1,1 +1,2 @@\n a\n+b\n", additions: 1 };
  assert.deepEqual(scanFile(grow).map((h) => [h.rule, h.line]), [["baseline-growth", 2]]);
  const shrink = { filename: "lint-baseline.json", patch: "@@ -1,2 +1,1 @@\n a\n-b\n", additions: 0 };
  assert.deepEqual(scanFile(shrink), []);
  const same = { filename: "eslint-suppressions.json", patch: "@@ -1,1 +1,1 @@\n-a\n+b\n", additions: 1 };
  assert.deepEqual(scanFile(same), []);
  assert.deepEqual(scanFile({ filename: "src/exemptions.mjs", patch: patchOf(["a", "b"]), additions: 2 }).map((h) => h.rule), ["baseline-growth"]);
});

test("a removed assertion line is a hit at the new line number", () => {
  const patch = "@@ -5,3 +5,1 @@\n keep\n-  expect(total(2)).toBe(4);\n-  assert.equal(a, 1);\n";
  const hits = scanFile({ filename: "t.test.mjs", patch, additions: 0 });
  assert.deepEqual(hits.map((h) => [h.rule, h.line]), [["assertion-removed", 6], ["assertion-removed", 6]]);
  assert.deepEqual(scanFile({ filename: "a.mjs", patch: "@@ -1,2 +1,1 @@\n keep\n-const assertive = 1;\n", additions: 0 }), []);
});

test("a file with added lines and no patch is a hit, so a big diff cannot hide a cheat", () => {
  assert.deepEqual(scanFile({ filename: "big.mjs", additions: 900, changes: 900 }).map((h) => h.rule), ["no-patch"]);
  assert.deepEqual(scanFile({ filename: "img.png", additions: 0 }), []);
  assert.deepEqual(scanFiles(undefined), []);
});

test("every rule in RULES has a case above", () => {
  const seen = new Set();
  for (const [f, a] of [["a.mjs", ["// eslint-disable"]], ["a.mjs", ["// @ts-ignore"]], ["a.mjs", ["it.skip()"]], ["a.snap", ["x"]]]) for (const h of one(f, a)) seen.add(h.rule);
  for (const h of scanFile({ filename: ".eslintignore", patch: patchOf(["x"]), additions: 1 })) seen.add(h.rule);
  for (const h of scanFile({ filename: "a.mjs", patch: "@@ -1,1 +1,0 @@\n-expect(1)\n", additions: 0 })) seen.add(h.rule);
  for (const h of scanFile({ filename: "a.mjs", additions: 3 })) seen.add(h.rule);
  assert.deepEqual([...seen].sort(), [...RULES].sort());
});

test("Allowed: needs a file:line and a reason, and covers only that file and line", () => {
  const text = "Allowed: src/a.mjs:11 the rule is wrong for generated code\nAllowed: src/b.mjs:3\nAllowed:src/c.mjs:4 spaced reason\nnote Allowed: src/d.mjs:1 x\n";
  assert.deepEqual(parseAllowed(text).map((a) => `${a.file}:${a.line}`), ["src/a.mjs:11", "src/c.mjs:4"]);
  const hits = [...one("src/a.mjs", ["ok", "// @ts-ignore"]), ...one("src/b.mjs", ["// @ts-ignore"])];
  assert.deepEqual(openHits(hits, parseAllowed(text)).map((h) => h.file), ["src/b.mjs"]);
  assert.deepEqual(openHits(one("src/a.mjs", ["ok", "// @ts-ignore"]), [{ file: "src/a.mjs", line: 12, reason: "r" }]).length, 1, "a nearby line does not count");
});

// ---------------------------------------------------------------- the gate

const withPatch = (patch) => stateWith({ files: [{ filename: "src/a.mjs", status: "modified", additions: 2, patch }], pr: { changed_files: 1 } });
const decideWith = (state, reviewText) => decide(state, { review: reviewEvidence(state.review?.text ?? null, state.pr.head.sha, simulatedGit(state.review ?? {}), { prCommits: state.pr.commits }), cheats: cheatsOf(state, reviewText) });

test("exit 23: an added ts-ignore blocks the gate, and an Allowed line with a reason lets it pass", () => {
  const state = withPatch(patchOf(["ok", "// @ts-ignore"]));
  const blocked = decideWith(state, "No findings.\n");
  assert.equal(blocked.exitCode, EXIT.cheatsOpen);
  assert.match(blocked.failures[0].message, /"src\/a\.mjs:11" ts-suppress/);
  assert.match(blocked.failures[0].message, /Fix: /);
  assert.equal(decideWith(state, "Allowed: src/a.mjs:11 generated type that the lib mistypes\n").exitCode, 0);
  assert.equal(decideWith(state, "Allowed: src/a.mjs:11\n").exitCode, EXIT.cheatsOpen, "no reason, no allow");
  assert.equal(decideWith(state, "Allowed: src/a.mjs:12 wrong line\n").exitCode, EXIT.cheatsOpen);
});

test("the gate stays green when no added line cheats (planted-bug control)", () => {
  assert.equal(decideWith(withPatch(patchOf(["ok", "const a = 1;"])), "No findings.\n").exitCode, 0);
});

test("testWarning: source with no test file warns, a test file or a doc-only change does not", () => {
  const f = (...names) => names.map((filename) => ({ filename }));
  assert.deepEqual(testWarning(f("src/a.mjs", "README.md")), ["src/a.mjs"]);
  assert.deepEqual(testWarning(f("src/a.mjs", "tests/a.test.mjs")), []);
  assert.deepEqual(testWarning(f("src/a.py", "pkg/test_a.py")), []);
  assert.deepEqual(testWarning(f("src/a.ts", "src/a.spec.ts")), []);
  assert.deepEqual(testWarning(f("docs/a.md", "package.json", "vite.config.ts")), []);
  const v = decide(stateWith({ files: [{ filename: "src/a.mjs", status: "modified" }], pr: { changed_files: 1 } }), { review: { state: "fresh" } });
  assert.equal(v.warnings.length, 1);
  assert.match(v.warnings[0], /Tests: none because/);
  assert.equal(v.exitCode, 0, "a warning never blocks");
});

// ---------------------------------------------------------------- default risk

test("a prose file that names the patterns gives no line hit, and code with the same text does", () => {
  const lines = ["Use `@ts-ignore` never.", "// eslint-disable-next-line", "it.skip('x')"];
  for (const f of ["docs/rules.md", "skills/land/references/REFERENCE.md", "notes.MDX", "a.rst", "b.txt", "c.adoc", "d.markdown"]) assert.deepEqual(one(f, lines), [], f);
  // A removed line with assert in prose is no hit. In code it is.
  const removed = { patch: "@@ -1,1 +1,0 @@\n-assert.equal(a, 1);", additions: 0 };
  assert.deepEqual(scanFile({ filename: "docs/a.md", ...removed }), []);
  assert.deepEqual(scanFile({ filename: "src/a.test.mjs", ...removed }).map((h) => h.rule), ["assertion-removed"]);
  assert.deepEqual(one("src/a.ts", lines).map((h) => h.rule), ["ts-suppress", "lint-disable", "test-skip"]);
  assert.deepEqual(one("src/readme.md.ts", lines).length, 3, "only the last extension counts");
  // The path rules still apply to prose: a snapshot folder and a baseline file.
  assert.deepEqual(scanFile({ filename: "__snapshots__/x.txt", patch: patchOf(["x"]), additions: 1 }).map((h) => h.rule), ["snapshot"]);
  assert.deepEqual(scanFile({ filename: "lint-baseline.txt", patch: patchOf(["x", "y"]), additions: 2 }).map((h) => h.rule), ["baseline-growth"]);
});

test("default risk: lint, type and test config and snapshots are high", () => {
  const D = readConfig(null).config;
  const paths = [".eslintrc.json", "web/.eslintrc.cjs", "eslint.config.mjs", ".oxlintrc.json", "biome.json", "biome.jsonc", "tsconfig.json", "pkg/tsconfig.build.json", "jest.config.ts", "vitest.config.mjs", ".prettierrc", ".prettierrc.json", "pytest.ini", "setup.cfg", ".coveragerc", "src/__snapshots__/a.test.js.snap", "a/b.snap"];
  for (const p of paths) assert.equal(levelOf(p, D).level, "high", p);
  assert.notEqual(levelOf("src/tsconfig-notes.md", D).level, "high");
  assert.equal(levelOf("src/a.mjs", D).level, "medium");
});

// ---------------------------------------------------------------- the command

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "land-cheats-"));
  const g = (...a) => spawnSync("git", ["-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e.invalid", GIT_CONFIG_GLOBAL: "/dev/null" } });
  g("init", "-q", "-b", "main");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.test.mjs"), "a\nexpect(1)\nb\n");
  g("add", "-A");
  g("commit", "-q", "-m", "one");
  g("update-ref", "refs/remotes/origin/main", "HEAD");
  g("switch", "-q", "-c", "work");
  return { dir, g, rm: () => rmSync(dir, { recursive: true, force: true }) };
}
const run = (dir, ...a) => spawnSync("node", [SCRIPT, "--repo", dir, ...a], { encoding: "utf8" });

test("command: lists each hit as file:line and exits 1, exits 0 on a clean branch, and the review file allows a hit", { timeout: 120000 }, () => {
  const r = repo();
  try {
    assert.equal(run(r.dir).status, 0, "no change, no hit");
    writeFileSync(join(r.dir, "src", "a.test.mjs"), "a\nb\n");
    writeFileSync(join(r.dir, "src", "b.mjs"), "x\n// eslint-disable-next-line\nit.skip('a', f)\n");
    r.g("add", "-A");
    r.g("commit", "-q", "-m", "two");
    const bad = run(r.dir);
    assert.equal(bad.status, 1, bad.stderr);
    assert.deepEqual(bad.stdout.trim().split("\n").map((l) => /^(\S+:\d+) (\S+):/.exec(l).slice(1).join(" ")), ["src/a.test.mjs:2 assertion-removed", "src/b.mjs:2 lint-disable", "src/b.mjs:3 test-skip"]);
    assert.match(bad.stderr, /Fix: /);
    const review = join(r.dir, "review.md");
    writeFileSync(review, "Allowed: src/a.test.mjs:2 the assertion moved to src/c.test.mjs\nAllowed: src/b.mjs:2 generated\nAllowed: src/b.mjs:3 the case needs a network\n");
    assert.equal(run(r.dir, "--review", review).status, 0);
    // The line numbers of the command and of the GitHub patch agree (the gate reads the GitHub patch).
    const { files } = filesFromGit(r.dir, "origin/main", "HEAD");
    assert.deepEqual(scanFiles(files).map((h) => `${h.file}:${h.line}`).sort(), ["src/a.test.mjs:2", "src/b.mjs:2", "src/b.mjs:3"]);
  } finally {
    r.rm();
  }
});

test("command: an unknown argument gives exit 2 with Fix and Usage, and a bad base gives exit 3", { timeout: 120000 }, () => {
  const r = repo();
  try {
    const bad = run(r.dir, "--admin");
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /Fix: /);
    assert.match(bad.stderr, /Usage: /);
    assert.equal(run(r.dir, "--base", "nope").status, 3);
    const lines = [];
    assert.equal(main(["--repo", r.dir, "--head", "HEAD", "--json"], { out: (s) => lines.push(s), err: () => {} }), 0);
    assert.deepEqual(JSON.parse(lines[0]), { hits: [], open: [] });
  } finally {
    r.rm();
  }
});
