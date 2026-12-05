// enforcement-map: `.stack/enforcement.md` maps each rule of the stack to the check that holds it.
// This test keeps that map true. Every path in the map exists. Every rule id in a row exists in the
// lint that the row names. Every rule id of all 8 lints, every script and every test file has a row.
// A path after `Planned:` is not checked. The test also holds each mention of the map in the repo,
// because skill-lint does not check a path in a dot folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAP = ".stack/enforcement.md";
// The map checks a path in backticks only when it starts with one of these folders.
const PATH_RE = /`((?:hooks|scripts|skills|templates|tests|evals)\/[^`\s]+)`/g;
const PLACEHOLDER = /[<>*{}$[\]]|\.\.\./;
// All 8 lints whose rule ids must each have a row. `min` is a floor: fewer ids means the pattern below no longer reads the lint.
const LINTS = [
  { path: "scripts/skill-lint.mjs", min: 23 },
  { path: "scripts/style-lint.mjs", min: 20 },
  { path: "skills/spec/scripts/spec-lint.mjs", min: 10 },
  { path: "skills/tickets/scripts/tickets-lint.mjs", min: 6 },
  { path: "skills/improve-codebase/scripts/survey-lint.mjs", min: 11 },
  { path: "skills/domain-memory/scripts/adr-lint.mjs", min: 9 },
  { path: "skills/domain-memory/scripts/glossary-lint.mjs", min: 7 },
  { path: "skills/peer-review/scripts/review-lint.mjs", min: 9 },
];
// Places where a file can mention the map.
const MENTION_DIRS = ["skills", "templates", "evals", "docs", "hooks", "scripts", "tests"];
const MENTION_FILES = ["README.md", "AGENTS.md", "CONVENTIONS.md"];

const toPosix = (p) => p.split(sep).join("/");

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function readMap(root) {
  const file = join(root, MAP);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** The repo paths in backticks on each line, with the paths after `Planned:` left out. */
function mapPaths(text) {
  const out = [];
  text.split("\n").forEach((line, i) => {
    for (const sentence of line.split(/(?<=\.)\s+/)) {
      const at = sentence.indexOf("Planned:");
      const checked = at === -1 ? sentence : sentence.slice(0, at);
      for (const m of checked.matchAll(PATH_RE)) if (!PLACEHOLDER.test(m[1])) out.push({ path: m[1], line: i + 1 });
    }
  });
  return out;
}

/** The rows of every table: { line, cells } with the cells keyed by the header names. Rows with the wrong cell count are in `bad`. */
function tableRows(text) {
  const rows = [];
  const bad = [];
  let header = null;
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (!line.startsWith("|")) {
      header = null;
      return;
    }
    const cells = line.replace(/^\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
    if (!header) {
      header = cells;
      return;
    }
    if (cells.every((c) => /^-+$/.test(c))) return;
    if (cells.length !== header.length) {
      bad.push(`${MAP}:${i + 1}: the row has ${cells.length} cells and the header has ${header.length}`);
      return;
    }
    rows.push({ line: i + 1, cells: Object.fromEntries(header.map((h, k) => [h, cells[k]])) });
  });
  return { rows, bad };
}

const ticks = (cell = "") => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** The rule ids of a lint: the third or second argument of `add(...)`, each `rule: "..."`, and the keys of `export const RULES`. */
function lintRuleIds(root, lintPath) {
  const src = readFileSync(join(root, lintPath), "utf8");
  const ids = new Set();
  for (const m of src.matchAll(/\badd\((?:[^"()\n]|\([^()\n]*\))*?"([a-z][a-z0-9-]*)"/g)) ids.add(m[1]);
  for (const m of src.matchAll(/\brule:\s*"([a-z][a-z0-9-]*)"/g)) ids.add(m[1]);
  const table = src.match(/export const RULES = \{([\s\S]*?)\};/);
  if (table) for (const m of table[1].matchAll(/^\s*"?([a-z][a-z0-9-]*)"?\s*:/gm)) ids.add(m[1]);
  return ids;
}

/** Paths in the map that do not exist. */
function missingPaths(root, text) {
  return mapPaths(text).filter((p) => !existsSync(join(root, p.path))).map((p) => `${MAP}:${p.line}: \`${p.path}\` does not exist`);
}

/** Rule ids in a row that the lints of its Held by cell do not have, and lint rule ids that no row names. */
function ruleIdProblems(root, text, lints = LINTS) {
  const problems = [];
  const { rows } = tableRows(text);
  const named = new Map(lints.map((l) => [l.path, new Set()]));
  const idsOf = new Map(lints.map((l) => [l.path, lintRuleIds(root, l.path)]));
  for (const l of lints) {
    const n = idsOf.get(l.path).size;
    if (n < l.min) problems.push(`${l.path}: the test found ${n} rule ids, and expected ${l.min} or more. Fix: make lintRuleIds() read the new form of the lint`);
  }
  for (const r of rows) {
    const ids = ticks(r.cells["Rule ids"]);
    if (ids.length === 0) continue;
    const owners = ticks(r.cells["Held by"]).filter((p) => idsOf.has(p));
    if (owners.length === 0) {
      problems.push(`${MAP}:${r.line}: the row names rule ids, and its Held by cell names no lint`);
      continue;
    }
    for (const id of ids) {
      const has = owners.filter((p) => idsOf.get(p).has(id));
      if (has.length === 0) problems.push(`${MAP}:${r.line}: rule id \`${id}\` is not in ${owners.join(", ")}`);
      for (const p of has) named.get(p).add(id);
    }
  }
  for (const [p, ids] of idsOf) {
    for (const id of [...ids].sort()) if (!named.get(p).has(id)) problems.push(`${p}: rule id \`${id}\` has no row in ${MAP}`);
  }
  return problems;
}

/** Scripts in hooks/, scripts/ and skills/<name>/scripts/, and test files, that the map does not name. */
function unmappedFiles(root, text) {
  const named = new Set(mapPaths(text).map((p) => p.path));
  const scripts = [...walk(join(root, "hooks")), ...walk(join(root, "scripts"))];
  for (const e of existsSync(join(root, "skills")) ? readdirSync(join(root, "skills"), { withFileTypes: true }) : []) {
    if (e.isDirectory() && !e.name.startsWith(".")) scripts.push(...walk(join(root, "skills", e.name, "scripts")));
  }
  const tests = walk(join(root, "tests")).filter((p) => p.endsWith(".test.mjs"));
  return [...scripts.filter((p) => p.endsWith(".mjs")), ...tests]
    .map((p) => toPosix(relative(root, p)))
    .filter((p) => !named.has(p))
    .sort()
    .map((p) => `${p} has no row in ${MAP}`);
}

/** Script paths that a `Held by:` line of a skill names and the map does not. */
function heldByUnmapped(root, text) {
  const named = new Set(mapPaths(text).map((p) => p.path));
  const out = [];
  for (const file of walk(join(root, "skills")).filter((p) => p.endsWith(".md"))) {
    for (const m of readFileSync(file, "utf8").matchAll(/Held by: ([^\n]+)/g)) {
      for (const p of m[1].match(/\b(?:hooks|scripts|skills|tests)\/[\w./-]+\.mjs\b/g) ?? []) {
        if (!named.has(p)) out.push(`${toPosix(relative(root, file))}: \`Held by: ${p}\` has no row in ${MAP}`);
      }
    }
  }
  return [...new Set(out)];
}

/** Files that mention the map. */
function mapMentions(root) {
  const files = [...MENTION_DIRS.flatMap((d) => walk(join(root, d))), ...MENTION_FILES.map((f) => join(root, f)).filter((f) => existsSync(f))];
  return files.filter((f) => /\.(?:md|mjs|json)$/.test(f) && readFileSync(f, "utf8").includes(MAP)).map((f) => toPosix(relative(root, f)));
}

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "enforcement-map-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const FIX = "Fix: change .stack/enforcement.md so that it says what holds each rule now.";

test("this repo: .stack/enforcement.md exists, and each mention of it in the repo leads to it", () => {
  const mentions = mapMentions(ROOT);
  assert.ok(mentions.length > 0, "expected a mention of the map, such as in README.md");
  assert.ok(readMap(ROOT) !== null, `${MAP} does not exist, and ${mentions.join(", ")} name it. Fix: put the map back, or remove each mention.`);
});

test("this repo: every table row of the map has one cell per column", () => {
  assert.deepEqual(tableRows(readMap(ROOT) ?? "").bad, [], "Fix: write one cell per column. Do not use `|` inside a cell.");
});

test("this repo: every path that the map names exists, except a path after Planned:", () => {
  assert.deepEqual(missingPaths(ROOT, readMap(ROOT) ?? ""), [], FIX);
});

test("this repo: every rule id in the map exists in its lint, and every rule id of the lints has a row", () => {
  assert.deepEqual(ruleIdProblems(ROOT, readMap(ROOT) ?? ""), [], "Fix: add a row with the rule id and the lint in its Held by cell, or remove the id that the lint no longer has.");
});

test("this repo: every script, hook and test file has a row in the map", () => {
  assert.deepEqual(unmappedFiles(ROOT, readMap(ROOT) ?? ""), [], "Fix: add a row that says which rule the file holds or proves.");
});

test("this repo: every script that a Held by line of a skill names has a row in the map", () => {
  assert.deepEqual(heldByUnmapped(ROOT, readMap(ROOT) ?? ""), [], "Fix: add a row for the rule that the skill says the script holds.");
});

test("the checks find a missing path, a wrong rule id, an unmapped rule id, script and test, and a bad row", () => {
  const map = [
    "| Rule | Rule ids | Held by | Proof |",
    "|---|---|---|---|",
    "| A | `one`, `ghost` | `scripts/demo-lint.mjs` | `tests/scripts/demo-lint.test.mjs` |",
    "| B | `one` | `scripts/gone.mjs` | None |",
    "| C | too | many | cells | here |",
    "",
    "- Planned: `scripts/later.mjs`.",
  ].join("\n");
  const root = fixture({
    [MAP]: map,
    "scripts/demo-lint.mjs": 'add(file, 1, "one", "m", "f");\nadd(2, "two", "m", "f");\nproblems.push({ rule: "three" });\n',
    "scripts/extra.mjs": "export {};\n",
    "tests/scripts/demo-lint.test.mjs": "",
    "tests/scripts/extra.test.mjs": "",
    "skills/demo/SKILL.md": "Rule. Held by: scripts/extra.mjs\n",
  });
  try {
    const lints = [{ path: "scripts/demo-lint.mjs", min: 3 }];
    assert.deepEqual([...lintRuleIds(root, "scripts/demo-lint.mjs")].sort(), ["one", "three", "two"]);
    assert.deepEqual(missingPaths(root, map), [`${MAP}:4: \`scripts/gone.mjs\` does not exist`]);
    assert.deepEqual(ruleIdProblems(root, map, lints), [
      `${MAP}:3: rule id \`ghost\` is not in scripts/demo-lint.mjs`,
      `${MAP}:4: the row names rule ids, and its Held by cell names no lint`,
      `scripts/demo-lint.mjs: rule id \`three\` has no row in ${MAP}`,
      `scripts/demo-lint.mjs: rule id \`two\` has no row in ${MAP}`,
    ]);
    assert.deepEqual(unmappedFiles(root, map), [`scripts/extra.mjs has no row in ${MAP}`, `tests/scripts/extra.test.mjs has no row in ${MAP}`]);
    assert.deepEqual(heldByUnmapped(root, map), [`skills/demo/SKILL.md: \`Held by: scripts/extra.mjs\` has no row in ${MAP}`]);
    assert.deepEqual(tableRows(map).bad, [`${MAP}:5: the row has 5 cells and the header has 4`]);
    assert.deepEqual(mapMentions(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
