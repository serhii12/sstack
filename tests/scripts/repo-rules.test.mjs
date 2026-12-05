// Rules for the code of this repo that a test can hold: Node 22, ESM, no dependencies, one message form,
// a test for each lint rule, a style-lint that fails on a warning, and a cap on style-ok escapes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { lintStyle } from "../../scripts/style-lint.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// The count of `<!-- style-ok: rule -->` escapes in the repo text, as style-lint prints it.
// Raise it only on purpose, in the change that adds the escape.
const MAX_STYLE_OK_ESCAPES = 4;
// Rule ids that a lint reports but that its test file does not name yet. Each entry is `<lint>: <rule id>`.
// skill-lint `skill-file` (a skill folder with no SKILL.md) has no test in tests/scripts/skill-lint.test.mjs.
// Another change owns that file. When it adds the test, remove the entry here: the stale check fails until then.
const KNOWN_UNTESTED_RULES = ["scripts/skill-lint.mjs: skill-file"];
const CODE_DIRS = ["hooks", "scripts", "skills", "tests"];
const OTHER_JS = /\.(?:js|cjs|jsx|ts|mts|cts|tsx)$/;
const DEPENDENCY_KEYS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "bundledDependencies"];
// A static import, a side-effect import, a dynamic import or a require. Group 1 is the specifier.
const IMPORT_RE = /^\s*(?:import\s[^"'`]*?from\s*|import\s*|export\s[^"'`]*?from\s*)["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/gm;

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

const rel = (root, p) => relative(root, p).split(sep).join("/");

/** The dependency keys that the root package.json sets. */
function dependencyKeys(root) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return DEPENDENCY_KEYS.filter((k) => pkg[k] !== undefined);
}

/** Code files that are not `.mjs`. */
function otherModuleFiles(root) {
  return CODE_DIRS.flatMap((d) => walk(join(root, d))).filter((p) => OTHER_JS.test(p)).map((p) => rel(root, p));
}

/** Imports in hooks, scripts and skill scripts that are not `node:` modules or relative files. */
function outsideImports(root) {
  const bad = [];
  for (const p of ["hooks", "scripts", "skills"].flatMap((d) => walk(join(root, d))).filter((f) => f.endsWith(".mjs"))) {
    for (const m of readFileSync(p, "utf8").matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec.startsWith("node:") && !spec.startsWith(".")) bad.push(`${rel(root, p)}: ${spec}`);
    }
  }
  return bad;
}

/** Command-line scripts: every `.mjs` in scripts/ and skills/<name>/scripts/ that is not a library. */
function cliScripts(root) {
  const dirs = [join(root, "scripts")];
  const skills = join(root, "skills");
  if (existsSync(skills)) for (const e of readdirSync(skills, { withFileTypes: true })) if (e.isDirectory()) dirs.push(join(skills, e.name, "scripts"));
  return dirs.flatMap((d) => (existsSync(d) ? readdirSync(d) : []).filter((f) => f.endsWith(".mjs") && !f.endsWith("-lib.mjs")).map((f) => join(d, f)));
}

/** Scripts whose reply to an unknown flag breaks the form `<what failed>. Fix: <step>.` or a usage line. */
function badFlagReplies(root) {
  const bad = [];
  for (const p of cliScripts(root)) {
    const r = spawnSync(process.execPath, [p, "--no-such-flag-xyz"], { encoding: "utf8", input: "", cwd: root });
    const text = `${r.stdout}${r.stderr}`;
    if (r.status === 0) bad.push(`${rel(root, p)}: exit 0 on an unknown flag`);
    else if (!/\bFix: \S|\bUsage: \S/.test(text)) bad.push(`${rel(root, p)}: no "Fix:" step and no "Usage:" line in: ${text.trim().split("\n")[0]}`);
  }
  return bad;
}

/** Command-line scripts with no comment that states their exit codes, such as `// Exit 0 clean, 1 problems found.` */
function scriptsWithoutExitCodes(root) {
  return cliScripts(root).filter((p) => !/^\s*(?:\/\/|\*)\s.*(?:\bExit codes\b|\b[Ee]xits? \d)/m.test(readFileSync(p, "utf8"))).map((p) => rel(root, p));
}

/** Each lint (`scripts/*-lint.mjs` and `skills/<name>/scripts/*-lint.mjs`) and its test file `tests/scripts/<lint>.test.mjs`. */
function lints(root) {
  return cliScripts(root)
    .filter((p) => p.endsWith("-lint.mjs"))
    .map((p) => ({ lint: rel(root, p), test: `tests/scripts/${basename(p, ".mjs")}.test.mjs` }))
    .sort((a, b) => a.lint.localeCompare(b.lint));
}

/** The rule ids that a lint can report: the keys of `RULES`, the first string of each `add(...)` call, and each `rule: "..."`. */
function ruleIds(src) {
  const ids = new Set();
  const table = src.match(/\bRULES\s*=\s*\{([\s\S]*?)\}/);
  if (table) for (const m of table[1].matchAll(/(?:^|,)\s*"?([a-z][a-z0-9-]*)"?\s*:/gm)) ids.add(m[1]);
  for (const m of src.matchAll(/\badd\((?:[^"()\n]|\([^()\n]*\))*?"([a-z][a-z0-9-]*)"/g)) ids.add(m[1]);
  for (const m of src.matchAll(/\brule:\s*"([a-z][a-z0-9-]*)"/g)) ids.add(m[1]);
  return [...ids].sort();
}

/** Each rule id that the test file of its lint does not name in quotes, as `<lint>: <rule id>`. A lint with no test file is one entry. */
function untestedRules(root) {
  const out = [];
  for (const { lint, test: testFile } of lints(root)) {
    if (!existsSync(join(root, testFile))) {
      out.push(`${lint}: no test file ${testFile}`);
      continue;
    }
    const tests = readFileSync(join(root, testFile), "utf8");
    for (const id of ruleIds(readFileSync(join(root, lint), "utf8"))) {
      if (!new RegExp(`["'\`]${id}["'\`]`).test(tests)) out.push(`${lint}: ${id}`);
    }
  }
  return out;
}

/** Lints whose printed finding does not hold the rule id and a `Fix:` step. */
function lintsWithoutRuleAndFix(root) {
  return lints(root).filter(({ lint }) => !/\$\{(?:\w+\.)?rule\}[^\n]*Fix: \$\{\w+\.fix\}/.test(readFileSync(join(root, lint), "utf8"))).map(({ lint }) => lint);
}

/** Commands in package.json and CI that give style-lint a warning limit above 0. */
function looseStyleLimits(root) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lines = Object.entries(pkg.scripts ?? {}).map(([k, v]) => `package.json ${k}: ${v}`);
  const ci = join(root, ".github", "workflows");
  if (existsSync(ci)) for (const f of readdirSync(ci).sort()) lines.push(...readFileSync(join(ci, f), "utf8").split("\n").map((l) => `${f}: ${l.trim()}`));
  return lines.filter((l) => /style-lint|lint:style/.test(l) && /--max-warn[=\s]+(?!0\b)\d/.test(l));
}

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "repo-rules-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test("this repo: package.json sets no dependency key", () => {
  assert.deepEqual(dependencyKeys(ROOT), [], "Fix: remove the dependency. Scripts and hooks use only Node built-in modules.");
});

test("this repo: every code file is an ES module with the .mjs extension", () => {
  assert.deepEqual(otherModuleFiles(ROOT), [], "Fix: rename the file to .mjs and use ESM imports.");
});

test("this repo: hooks, scripts and skill scripts import only node: modules and relative files", () => {
  assert.deepEqual(outsideImports(ROOT), [], "Fix: use a Node built-in module with the node: prefix, or a file in the same folder.");
});

test("this repo: every command-line script answers an unknown flag with a non-zero exit and a Fix: step or a Usage: line", () => {
  assert.ok(cliScripts(ROOT).length >= 15, "expected the scripts of the repo");
  assert.deepEqual(badFlagReplies(ROOT), [], "Fix: print `<what failed>. Fix: <step>.` or the usage line, and exit with a code other than 0.");
});

test("this repo: every command-line script states its exit codes in a comment", () => {
  assert.deepEqual(scriptsWithoutExitCodes(ROOT), [], "A script does not say what its exit codes mean. Fix: add a comment such as `// Exit 0 clean, 1 problems found, 2 usage error.` near the top.");
});

test("this repo: package.json asks for Node 22 or later, and CI runs the tests on Node 22", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.engines?.node, ">=22", "package.json engines.node is not >=22. Fix: set it to \">=22\". Scripts and hooks run on Node 22 or later.");
  const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  assert.ok(/node-version:\s*\[[^\]\n]*\b22\b/.test(ci),"CI does not run on Node 22. Fix: keep 22 in the node-version matrix of .github/workflows/ci.yml.");
});

test("this repo: each lint has a test file, and the test file names every rule id of the lint", () => {
  assert.ok(lints(ROOT).length >= 5, "expected skill-lint, style-lint and the lints of the skills");
  const untested = untestedRules(ROOT);
  assert.deepEqual(
    untested.filter((x) => !KNOWN_UNTESTED_RULES.includes(x)),
    [],
    "A lint rule has no test. Fix: add a test that plants the bug, see it fail with the rule id, then restore the text.",
  );
  assert.deepEqual(
    KNOWN_UNTESTED_RULES.filter((x) => !untested.includes(x)),
    [],
    "A known exception now has a test. Fix: remove it from KNOWN_UNTESTED_RULES in tests/scripts/repo-rules.test.mjs.",
  );
});

test("this repo: each lint prints the rule id and a Fix: step with every finding", () => {
  assert.deepEqual(lintsWithoutRuleAndFix(ROOT), [], "A lint finding does not name its rule or give a fix. Fix: print `<path>:<line>  <rule>  <message>  Fix: <step>`.");
});

test("this repo: style-lint fails on a warning, and no command raises its warning limit", () => {
  assert.deepEqual(looseStyleLimits(ROOT), [], "A command lets style-lint warnings pass. Fix: remove the --max-warn option, so that one warning fails the lint.");
  const dir = fixture({ "README.md": "Read the log if the build fails.\n" });
  try {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "style-lint.mjs"), dir], { encoding: "utf8" });
    assert.equal(r.status, 1, `style-lint exits ${r.status} on one warning. Fix: keep 0 as the default of --max-warn in scripts/style-lint.mjs.\n${r.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("this repo: the count of style-ok escapes stays at or under the cap", () => {
  const { escapes } = lintStyle(ROOT);
  assert.ok(
    escapes <= MAX_STYLE_OK_ESCAPES,
    `The repo has ${escapes} style-ok escape(s), over the cap of ${MAX_STYLE_OK_ESCAPES}. Fix: rewrite the text so that the rule passes. If an escape is right, raise MAX_STYLE_OK_ESCAPES in tests/scripts/repo-rules.test.mjs in the same change, on purpose.`,
  );
});

test("the checks find a dependency, a .js file, a package import and a bare error message", () => {
  const root = fixture({
    "package.json": JSON.stringify({ name: "x", devDependencies: { left: "1" } }),
    "scripts/ok.mjs": '// Exit 2 on an unknown option.\nimport { join } from "node:path";\nimport "./lib.mjs";\nconst text = `import x from "inside-a-template"`;\nconsole.error("ok: unknown option. Fix: use no option.");\nprocess.exit(2);\n',
    "scripts/lib.mjs": "export const a = 1;\n",
    "scripts/pkg.mjs": 'import yaml from "yaml";\nconst later = await import("chalk");\nprocess.exit(2);\n',
    "scripts/old.js": "module.exports = 1;\n",
    "skills/demo/scripts/quiet.mjs": "process.exit(0);\n",
    "skills/demo/scripts/bare.mjs": 'console.error("bare: unknown option");\nprocess.exit(2);\n',
    "skills/demo/scripts/demo-lib.mjs": "export const b = 2;\n",
  });
  try {
    assert.deepEqual(dependencyKeys(root), ["devDependencies"]);
    assert.deepEqual(otherModuleFiles(root), ["scripts/old.js"]);
    assert.deepEqual(outsideImports(root), ["scripts/pkg.mjs: yaml", "scripts/pkg.mjs: chalk"]);
    const replies = badFlagReplies(root).map((l) => l.split(":")[0]).sort();
    assert.deepEqual(replies, ["scripts/lib.mjs", "scripts/pkg.mjs", "skills/demo/scripts/bare.mjs", "skills/demo/scripts/quiet.mjs"]);
    assert.deepEqual(scriptsWithoutExitCodes(root).sort(), ["scripts/lib.mjs", "scripts/pkg.mjs", "skills/demo/scripts/bare.mjs", "skills/demo/scripts/quiet.mjs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the checks find an untested rule id, a lint with no test file, a finding with no Fix: and a raised warning limit", () => {
  const root = fixture({
    "package.json": JSON.stringify({ scripts: { "lint:style": "node scripts/style-lint.mjs --max-warn 3", ok: "node scripts/style-lint.mjs --max-warn 0" } }),
    ".github/workflows/ci.yml": "steps:\n  - run: bun run lint:style -- --max-warn=2\n  - run: bun run lint:style\n",
    "scripts/a-lint.mjs": [
      "// Exit 0 clean, 1 problems found.",
      'export const RULES = { "in-table": "error", other: "warning" };',
      'add(join(dir, x), 1, "in-add", `message`, "fix");',
      'add(line, "only-line", "message", "fix");',
      'problems.push({ rule: "in-push", line: 1 });',
      "const show = (p) => `${p.path}:${p.line}  ${p.rule}  ${p.message}  Fix: ${p.fix}`;",
    ].join("\n"),
    "tests/scripts/a-lint.test.mjs": 'test("in-table", () => {});\nconst rules = ["other", `in-add`];\n',
    "skills/demo/scripts/b-lint.mjs": '// Exit codes: 0 clean.\nadd(1, "lonely", "message", "fix");\nconsole.log(p.rule);\n',
  });
  try {
    assert.deepEqual(ruleIds(readFileSync(join(root, "scripts/a-lint.mjs"), "utf8")), ["in-add", "in-push", "in-table", "only-line", "other"]);
    assert.deepEqual(untestedRules(root), ["scripts/a-lint.mjs: in-push", "scripts/a-lint.mjs: only-line", "skills/demo/scripts/b-lint.mjs: no test file tests/scripts/b-lint.test.mjs"]);
    assert.deepEqual(lintsWithoutRuleAndFix(root), ["skills/demo/scripts/b-lint.mjs"]);
    assert.deepEqual(looseStyleLimits(root), ["package.json lint:style: node scripts/style-lint.mjs --max-warn 3", "ci.yml: - run: bun run lint:style -- --max-warn=2"]);
    assert.deepEqual(scriptsWithoutExitCodes(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
