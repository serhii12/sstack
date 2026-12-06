// Rules for the code of this repo that a test can hold: Node 22, ESM, no dependencies, one message form,
// a test for each lint rule, a style-lint that fails on a warning, and a cap on style-ok escapes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { lintStyle } from "../../scripts/style-lint.mjs";
import { TREES } from "../../scripts/gen-assets.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// The count of `<!-- style-ok: rule -->` escapes in the repo text, as style-lint prints it.
// Raise it only on purpose, in the change that adds the escape.
const MAX_STYLE_OK_ESCAPES = 4;
// Rule ids that a lint reports but that its test file does not name yet. Each entry is `<lint>: <rule id>`.
// Keep the list empty. Add an entry only with a comment that says why the rule has no test.
const KNOWN_UNTESTED_RULES = [];
const CODE_DIRS = ["hooks", "scripts", "skills", "templates", "tests"];
// The folders in the setup skill that hold the generated copies of hooks/, such as `skills/setup/assets/hooks/`.
const HOOK_COPY_DIRS = TREES.filter((t) => t.from === "hooks").map((t) => `${t.to}/`);
// The code that ships to a project. The installer copies skill folders, hooks and templates.
const SHIPPED_DIRS = ["hooks", "scripts", "skills", "templates"];
const OTHER_JS = /\.(?:js|cjs|jsx|ts|mts|cts|tsx)$/;
// The keys by which npm, Bun, pnpm, Yarn or Corepack can bring a package in.
const DEPENDENCY_KEYS = [
  "dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "bundleDependencies", "bundledDependencies",
  "overrides", "resolutions", "workspaces", "catalog", "catalogs", "trustedDependencies", "patchedDependencies", "pnpm", "packageManager",
];
const LOCKFILE_RE = /^(?:package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|deno\.lock)$/;
// run-playwright.mjs copies this pinned manifest and its lockfile into a temp folder and runs `npm ci` there, never in the project.
const ALLOWED_MANIFESTS = { "skills/prove/scripts/playwright/package.json": { dependencies: ["playwright"] } };
const ALLOWED_LOCKFILES = new Set(["skills/prove/scripts/playwright/package-lock.json"]);

// The checks below read masked code (see maskSource). Each string literal there is `"<k>"`.
// A static import or export with a specifier: `import x from "k"`, `import "k"`, `export * from "k"`. The specifier is group 1.
const STATIC_IMPORT_RE = /(?<![\w$.])(?:import|export)\s*(?:[\w$*{][^;"`]*?\bfrom\s*)?"(\d+)"/g;
const DYNAMIC_IMPORT_RE = /(?<![\w$.])import\s*\(/g;
// The argument of `import(`: a string literal, or `new URL("<literal>", import.meta.url)`, which is the same file.
const DYNAMIC_ARG_RE = /^\s*(?:"(\d+)"|new\s+URL\(\s*"(\d+)"\s*,\s*import\.meta\.url\s*\)(?:\.href)?)\s*[,)]/;
// CommonJS forms. They do not run in an ES module, and a `require` hides what it loads from the import check.
const COMMONJS_RE = /(?<![\w$.])(?:require\s*[(.]|createRequire\b|module\s*\.\s*(?:exports|require)\b|exports\s*\.\s*[\w$]+\s*=|__dirname\b|__filename\b|process\s*\.\s*mainModule\b)/g;
// A library file must not act as a command.
const COMMAND_RE = /(?<![\w$.])(?:process\s*\.\s*(?:argv|exit|exitCode)\b|import\s*\.\s*meta\s*\.\s*main\b)/;
// After one of these, a `/` starts a regular expression literal and not a division.
const REGEX_AFTER = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^", "return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await", "instanceof"]);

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
const rootFiles = (root) => readdirSync(root, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(root, e.name));
const lineAt = (code, index) => code.slice(0, index).split("\n").length;

/**
 * JavaScript source with each comment as spaces and each string literal as `"<k>"`, where strings[k] is its text.
 * A template literal with no `${` part is a string literal too. The code in a `${` part stays code.
 * A regular expression literal becomes `/r/`. Each line stays on its line. This is a scanner for these checks, not a parser.
 */
function maskSource(src) {
  const strings = [];
  const braces = []; // for each open `${` part, the brace depth of the code around it
  let out = "";
  let prev = "";
  let depth = 0;
  let i = src.startsWith("#!") ? src.indexOf("\n") : 0;
  if (i === -1) i = src.length;
  const literal = (text) => {
    strings.push(text);
    out += `"${strings.length - 1}"` + "\n".repeat(text.split("\n").length - 1);
    prev = '"';
  };
  // Reads template text from i up to the closing backtick or the next `${`.
  const templateText = () => {
    let text = "";
    while (i < src.length) {
      if (src[i] === "\\") {
        text += src.slice(i, i + 2);
        i += 2;
      } else if (src[i] === "`") {
        i++;
        return { text, open: false };
      } else if (src[i] === "$" && src[i + 1] === "{") {
        i += 2;
        return { text, open: true };
      } else text += src[i++];
    }
    return { text, open: false };
  };
  // Reads the next part of a template. A template with no `${` part is a string literal.
  const templatePart = (first) => {
    const { text, open } = templateText();
    if (first && !open) return literal(text);
    out += (first ? "`" : "") + "\n".repeat(text.split("\n").length - 1) + (open ? " " : "`");
    if (open) {
      braces.push(depth);
      depth = 0;
      prev = "(";
    } else prev = '"';
  };
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      const end = src.indexOf("\n", i);
      i = end === -1 ? src.length : end;
      out += " ";
    } else if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      const body = src.slice(i, end === -1 ? src.length : end + 2);
      out += body.replace(/[^\n]/g, " ");
      i += body.length;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      let text = "";
      while (j < src.length && src[j] !== c && src[j] !== "\n") {
        if (src[j] === "\\") {
          text += src[j + 1] ?? "";
          j += 2;
        } else text += src[j++];
      }
      i = j + 1;
      literal(text);
    } else if (c === "`") {
      i++;
      templatePart(true);
    } else if (c === "}" && depth === 0 && braces.length > 0) {
      i++;
      depth = braces.pop();
      templatePart(false);
    } else if (c === "{" || c === "}") {
      depth += c === "{" ? 1 : -1;
      out += c;
      prev = c;
      i++;
    } else if (c === "/" && REGEX_AFTER.has(prev)) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== "\n") {
        if (src[j] === "\\") j++;
        else if (src[j] === "[") inClass = true;
        else if (src[j] === "]") inClass = false;
        else if (src[j] === "/" && !inClass) break;
        j++;
      }
      j++;
      while (j < src.length && /[a-z]/i.test(src[j])) j++;
      out += "/r/";
      prev = "/r/";
      i = j;
    } else if (/[\w$]/.test(c)) {
      let j = i;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      prev = src.slice(i, j);
      out += prev;
      i = j;
    } else {
      out += c;
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  return { code: out, strings };
}

/** Dependency keys in the root package.json and in each package.json under hooks/, scripts/, skills/ and templates/, and each lockfile there. */
function dependencyKeys(root) {
  const bad = [];
  for (const p of [...rootFiles(root), ...SHIPPED_DIRS.flatMap((d) => walk(join(root, d)))]) {
    const r = rel(root, p);
    if (LOCKFILE_RE.test(basename(p))) {
      if (!ALLOWED_LOCKFILES.has(r)) bad.push(`${r}: a lockfile`);
      continue;
    }
    if (basename(p) !== "package.json") continue;
    const pkg = JSON.parse(readFileSync(p, "utf8"));
    const allowed = ALLOWED_MANIFESTS[r] ?? {};
    for (const k of DEPENDENCY_KEYS.filter((key) => pkg[key] !== undefined)) {
      if (!allowed[k]) bad.push(`${r}: ${k}`);
      else for (const name of Object.keys(pkg[k] ?? {}).filter((n) => !allowed[k].includes(n))) bad.push(`${r}: ${k}.${name}`);
    }
  }
  return bad;
}

/** Code files that are not `.mjs`, in the code folders and at the repo root. */
function otherModuleFiles(root) {
  return [...rootFiles(root), ...CODE_DIRS.flatMap((d) => walk(join(root, d)))].filter((p) => OTHER_JS.test(p)).map((p) => rel(root, p));
}

/** Each `.mjs` in the code folders and at the repo root, with its masked code. */
function moduleFiles(root, dirs = CODE_DIRS) {
  return [...rootFiles(root), ...dirs.flatMap((d) => walk(join(root, d)))].filter((p) => p.endsWith(".mjs")).map((p) => ({ path: rel(root, p), ...maskSource(readFileSync(p, "utf8")) }));
}

/** Imports in shipped code that are not `node:` modules or relative files, and each `import(` whose argument is not a string literal. */
function outsideImports(root) {
  const bad = [];
  for (const { path, code, strings } of moduleFiles(root, SHIPPED_DIRS)) {
    const found = [...code.matchAll(STATIC_IMPORT_RE)].map((m) => ({ at: m.index, spec: strings[m[1]] }));
    for (const m of code.matchAll(DYNAMIC_IMPORT_RE)) {
      const arg = code.slice(m.index + m[0].length).match(DYNAMIC_ARG_RE);
      found.push({ at: m.index, spec: arg ? strings[arg[1] ?? arg[2]] : null });
    }
    for (const { at, spec } of found.sort((a, b) => a.at - b.at)) {
      if (spec === null) bad.push(`${path}:${lineAt(code, at)}: import() of a name that is not a string literal`);
      else if (!spec.startsWith("node:") && !spec.startsWith(".")) bad.push(`${path}:${lineAt(code, at)}: ${spec}`);
    }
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

/** CommonJS code in `.mjs` files. */
function commonJsCode(root) {
  return moduleFiles(root).flatMap(({ path, code }) => [...code.matchAll(COMMONJS_RE)].map((m) => `${path}:${lineAt(code, m.index)}: ${m[0].replace(/\s+/g, "")}`));
}

/** Library files (`-lib.mjs`) that read the arguments, set the exit code or check that they are the main module. */
function libCommands(root) {
  return moduleFiles(root, SHIPPED_DIRS).filter((f) => f.path.endsWith("-lib.mjs") && COMMAND_RE.test(f.code)).map((f) => f.path);
}

/**
 * Command-line scripts: every `.mjs` under scripts/ and skills/, in any folder, whose name does not end in `-lib.mjs`.
 * The copies of hooks/ in the setup skill are hooks, not commands. gen-assets keeps them equal to hooks/.
 */
function cliScripts(root) {
  return ["scripts", "skills"]
    .flatMap((d) => walk(join(root, d)))
    .filter((p) => p.endsWith(".mjs") && !p.endsWith("-lib.mjs") && !HOOK_COPY_DIRS.some((dir) => rel(root, p).startsWith(dir)));
}

/** The first `Usage:` line in the source of a script, or null. */
const usageOf = (src) => src.match(/Usage: [^\n"'`\\]*/)?.[0] ?? null;

/**
 * The bad inputs for one script, from its usage line: an unknown flag, a missing file, no argument when the usage
 * line has one outside `[...]`, and each `--option <value>` with no value.
 */
function probesOf(usage, missing) {
  const probes = [["--no-such-flag-xyz"], [missing]];
  let rest = usage.replace(/^Usage:\s*\S+\s+\S+/, "");
  while (/\[[^[\]]*\]/.test(rest)) rest = rest.replace(/\[[^[\]]*\]/g, "");
  if (rest.trim() !== "") probes.push([]);
  for (const option of new Set([...usage.matchAll(/(?<![\w-])(--[\w-]+) </g)].map((m) => m[1]))) probes.push([option]);
  return probes;
}

const PROBE_TIMEOUT_MS = 20000;
function run(script, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"], timeout: PROBE_TIMEOUT_MS });
    let text = "";
    child.stdout.on("data", (chunk) => (text += chunk));
    child.stderr.on("data", (chunk) => (text += chunk));
    child.on("error", (error) => resolve({ status: -1, text: String(error) }));
    child.on("close", (status) => resolve({ status, text }));
  });
}

/**
 * Scripts whose reply to a bad input breaks the form `<what failed>. Fix: <step>.` or a usage line, or exits 0.
 * Each script runs in an empty folder. Returns `<script> [<args>]: <what is wrong>` lines, sorted.
 */
async function badReplies(root) {
  const cwd = mkdtempSync(join(tmpdir(), "repo-rules-cwd-"));
  const missing = join(cwd, "missing", "no-such-file.md");
  const jobs = [];
  const bad = [];
  for (const p of cliScripts(root)) {
    const usage = usageOf(readFileSync(p, "utf8"));
    if (usage === null) bad.push(`${rel(root, p)} []: no "Usage:" line in the source`);
    for (const args of probesOf(usage ?? "", missing)) jobs.push({ p, args });
  }
  try {
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const { p, args } = jobs[next++];
        const r = await run(p, args, cwd);
        const label = `${rel(root, p)} [${args.map((a) => (a === missing ? "<missing file>" : a)).join(" ")}]`;
        if (r.status === null) bad.push(`${label}: did not end within ${PROBE_TIMEOUT_MS / 1000} s`);
        else if (r.status === 0) bad.push(`${label}: exit 0`);
        else if (!/\bFix: \S|\bUsage: \S/.test(r.text)) bad.push(`${label}: no "Fix:" step and no "Usage:" line in: ${r.text.trim().split("\n")[0]}`);
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  return bad.sort();
}

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "repo-rules-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test("this repo: no package.json sets a dependency key, and no lockfile ships", () => {
  assert.deepEqual(dependencyKeys(ROOT), [], "Fix: remove the dependency. Scripts and hooks use only Node built-in modules.");
});

test("this repo: every code file is an ES module with the .mjs extension", () => {
  assert.deepEqual(otherModuleFiles(ROOT), [], "Fix: rename the file to .mjs and use ESM imports.");
});

test("this repo: hooks, scripts and skill scripts import only node: modules and relative files", () => {
  assert.deepEqual(outsideImports(ROOT), [], "Fix: use a Node built-in module with the node: prefix, or a file in the same folder, and write the name as a string literal.");
});

test("this repo: every command-line script answers a bad input with a non-zero exit and a Fix: step or a Usage: line", async () => {
  assert.ok(cliScripts(ROOT).length >= 20, "expected the scripts of the repo");
  assert.deepEqual(await badReplies(ROOT), [], "Fix: print `<what failed>. Fix: <step>.` or the usage line, and exit with a code other than 0. A file that is no command needs a name that ends in -lib.mjs.");
});

test("this repo: every command-line script states its exit codes in a comment", () => {
  assert.deepEqual(scriptsWithoutExitCodes(ROOT), [], "A script does not say what its exit codes mean. Fix: add a comment such as `// Exit 0 clean, 1 problems found, 2 usage error.` near the top.");
});

test("this repo: package.json uses ESM and asks for Node 22 or later, and CI runs the tests on Node 22", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.type, "module", 'package.json type is not "module". Fix: set `"type": "module"` in package.json.');
  assert.equal(pkg.engines?.node, ">=22", 'package.json engines.node is not >=22. Fix: set it to ">=22". Scripts and hooks run on Node 22 or later.');
  const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  assert.ok(/node-version:\s*\[[^\]\n]*\b22\b/.test(ci), "CI does not run on Node 22. Fix: keep 22 in the node-version matrix of .github/workflows/ci.yml.");
});

test("this repo: each lint has a test file, and the test file names every rule id of the lint", () => {
  assert.ok(lints(ROOT).length >= 8, "expected skill-lint, style-lint and all 6 skill lints");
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

// One script for the probes of badReplies. It fails each probe of `bad` with its `code` and a Fix line, and passes the others.
const demoCli = (usage, bad = {}) =>
  `const a = process.argv.slice(2);\nconst kind = a.length === 0 ? "none" : a[0] === "--no-such-flag-xyz" ? "flag" : a[0].startsWith("--") ? "option" : "missing";\n` +
  `const code = ${JSON.stringify({ none: 2, flag: 2, option: 2, missing: 2, ...bad })}[kind];\nconsole.error(${JSON.stringify(`demo: bad input. Fix: read the usage.\n${usage}`)});\nprocess.exit(code);\n`;

test("the checks find a dependency, a .js file, a package import and a bare error message", async () => {
  const root = fixture({
    "package.json": JSON.stringify({ name: "x", devDependencies: { left: "1" } }),
    "scripts/ok.mjs": '// Exit 2 on an unknown option.\nimport { join } from "node:path";\nimport "./lib.mjs";\nconst text = `import x from "inside-a-template"`;\nconsole.error("ok: unknown option. Fix: use no option.\\nUsage: node scripts/ok.mjs");\nprocess.exit(2);\n',
    "scripts/lib.mjs": "export const a = 1;\n",
    "scripts/pkg.mjs": 'import yaml from "yaml";\nconst later = await import("chalk");\nprocess.exit(2);\n',
    "scripts/old.js": "module.exports = 1;\n",
    "skills/demo/scripts/quiet.mjs": "process.exit(0);\n",
    "skills/demo/scripts/bare.mjs": 'console.error("bare: unknown option");\nprocess.exit(2);\n',
    "skills/demo/scripts/demo-lib.mjs": "export const b = 2;\n",
  });
  try {
    assert.deepEqual(dependencyKeys(root), ["package.json: devDependencies"]);
    assert.deepEqual(otherModuleFiles(root), ["scripts/old.js"]);
    assert.deepEqual(outsideImports(root), ["scripts/pkg.mjs:1: yaml", "scripts/pkg.mjs:2: chalk"]);
    const replies = [...new Set((await badReplies(root)).map((l) => l.split(" ")[0]))];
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

test("this repo: no .mjs file has CommonJS code", () => {
  assert.deepEqual(commonJsCode(ROOT), [], "Fix: use import and export. For the folder of a file, use import.meta.dirname.");
});

test("this repo: no -lib.mjs file acts as a command", () => {
  assert.deepEqual(libCommands(ROOT), [], "Fix: move the command code out of the -lib.mjs file into a script without -lib in its name.");
});

test("the dependency check reads every key that brings a package in, in every shipped manifest", () => {
  const root = fixture({
    "package.json": JSON.stringify({ name: "x", engines: { node: ">=22" }, overrides: { a: "1" }, workspaces: ["skills/*"], trustedDependencies: ["b"], packageManager: "yarn@4.0.0" }),
    "skills/demo/package.json": JSON.stringify({ name: "demo", dependencies: { c: "1" } }),
    "skills/demo/bun.lock": "{}\n",
    "skills/prove/scripts/playwright/package.json": JSON.stringify({ name: "p", dependencies: { playwright: "1.0.0", extra: "1" } }),
    "skills/prove/scripts/playwright/package-lock.json": "{}\n",
    "templates/package.json": JSON.stringify({ name: "t", optionalDependencies: { d: "1" } }),
    "tests/scripts/fixtures/x/package.json": JSON.stringify({ name: "data", dependencies: { e: "1" } }),
  });
  try {
    assert.deepEqual(dependencyKeys(root).sort(), [
      "package.json: overrides",
      "package.json: packageManager",
      "package.json: trustedDependencies",
      "package.json: workspaces",
      "skills/demo/bun.lock: a lockfile",
      "skills/demo/package.json: dependencies",
      "skills/prove/scripts/playwright/package.json: dependencies.extra",
      "templates/package.json: optionalDependencies",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the import check reads imports after code or a comment, and refuses a computed import and require", () => {
  const evade = [
    'const n = 1; import c from "pkg-after-semicolon";',
    '/* note */ import d from "pkg-after-comment";',
    'const name = "pkg-variable"; await import(name);',
    "await import(`pkg-template`);",
    "await import(`./${name}.mjs`);",
    'import {\n  e,\n} from "pkg-multiline";',
    'const r = /["\'`]/; import f from "pkg-after-regex";',
    'const ok = await import(new URL("./ok.mjs", import.meta.url).href);',
    'const s = "require(\'in-a-string\')"; // require("in-a-comment") import x from "in-a-comment"',
    'const t = `import x from "in-a-template" ${n}`;',
    'export * from "./ok.mjs";',
  ].join("\n");
  const cjs = 'import { createRequire } from "node:module";\ncreateRequire(import.meta.url)("pkg-createrequire");\nconst req = createRequire(import.meta.url); req("pkg-req-alias");\nrequire("pkg-plain-require");\nmodule.exports = { requireNothing: 1 };\nconst here = __dirname;\n';
  const root = fixture({ "skills/demo/scripts/evade-lib.mjs": evade, "skills/demo/scripts/cjs-lib.mjs": cjs, "tests/old.test.mjs": "const x = require('node:fs');\n" });
  try {
    assert.deepEqual(outsideImports(root), [
      "skills/demo/scripts/evade-lib.mjs:1: pkg-after-semicolon",
      "skills/demo/scripts/evade-lib.mjs:2: pkg-after-comment",
      "skills/demo/scripts/evade-lib.mjs:3: import() of a name that is not a string literal",
      "skills/demo/scripts/evade-lib.mjs:4: pkg-template",
      "skills/demo/scripts/evade-lib.mjs:5: import() of a name that is not a string literal",
      "skills/demo/scripts/evade-lib.mjs:6: pkg-multiline",
      "skills/demo/scripts/evade-lib.mjs:9: pkg-after-regex",
    ]);
    assert.deepEqual(commonJsCode(root), [
      "skills/demo/scripts/cjs-lib.mjs:1: createRequire",
      "skills/demo/scripts/cjs-lib.mjs:2: createRequire",
      "skills/demo/scripts/cjs-lib.mjs:3: createRequire",
      "skills/demo/scripts/cjs-lib.mjs:4: require(",
      "skills/demo/scripts/cjs-lib.mjs:5: module.exports",
      "skills/demo/scripts/cjs-lib.mjs:6: __dirname",
      "tests/old.test.mjs:1: require(",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the file checks find code in templates/ and at the root, CommonJS in a .mjs file, and a -lib.mjs file that acts as a command", () => {
  const root = fixture({
    "x.ts": "export const x = 1;\n",
    "templates/x.js": "export const y = 1;\n",
    "templates/hook.mjs": "module.exports = 1;\n",
    "skills/demo/scripts/quiet-lib.mjs": "if (process.argv.length > 2) process.exit(0);\n",
    "skills/demo/scripts/main-lib.mjs": "if (import.meta.main) console.log(1);\n",
    "skills/demo/scripts/good-lib.mjs": 'export const argv = (p) => p.argv;\nconst text = "process.exit(1)";\n',
  });
  try {
    assert.deepEqual(otherModuleFiles(root), ["x.ts", "templates/x.js"]);
    assert.deepEqual(commonJsCode(root), ["templates/hook.mjs:1: module.exports"]);
    assert.deepEqual(libCommands(root), ["skills/demo/scripts/main-lib.mjs", "skills/demo/scripts/quiet-lib.mjs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the CLI probes find scripts in any folder, skip the hook copies in the setup skill, and check the exit code, a missing file, a missing argument and an option with no value", async () => {
  assert.deepEqual(HOOK_COPY_DIRS, ["skills/setup/assets/hooks/"], "Fix: name the folder of the hook copies that scripts/gen-assets.mjs writes.");
  const root = fixture({
    "skills/setup/assets/hooks/guard.mjs": "process.exit(0);\n",
    "skills/demo/scripts/zero.mjs": demoCli("Usage: node zero.mjs [file]", { flag: 0 }),
    "skills/demo/scripts/missing.mjs": demoCli("Usage: node missing.mjs [file]", { missing: 0 }),
    "skills/demo/scripts/needs.mjs": demoCli("Usage: node needs.mjs <file>", { none: 0 }),
    "skills/demo/scripts/free.mjs": demoCli("Usage: node free.mjs [file]", { none: 0 }),
    "skills/demo/scripts/option.mjs": demoCli("Usage: node option.mjs [--max <n>] [file]", { option: 0 }),
    "skills/demo/scripts/tools/nested.mjs": demoCli("Usage: node nested.mjs [file]", { flag: 0 }),
    "skills/demo/outside.mjs": demoCli("Usage: node outside.mjs [file]", { flag: 0 }),
    "skills/demo/scripts/nousage.mjs": 'console.error("nousage: bad input. Fix: pass a file.");\nprocess.exit(2);\n',
    "skills/demo/scripts/quiet-lib.mjs": "process.exit(0);\n",
  });
  try {
    assert.deepEqual((await badReplies(root)).map((l) => l.split(": ")[0]), [
      "skills/demo/outside.mjs [--no-such-flag-xyz]",
      "skills/demo/scripts/missing.mjs [<missing file>]",
      "skills/demo/scripts/needs.mjs []",
      "skills/demo/scripts/nousage.mjs []",
      "skills/demo/scripts/option.mjs [--max]",
      "skills/demo/scripts/tools/nested.mjs [--no-such-flag-xyz]",
      "skills/demo/scripts/zero.mjs [--no-such-flag-xyz]",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
