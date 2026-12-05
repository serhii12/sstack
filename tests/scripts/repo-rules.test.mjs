// Rules for the code of this repo that a test can hold: Node, ESM, no dependencies, and one message form.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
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

test("the checks find a dependency, a .js file, a package import and a bare error message", () => {
  const root = fixture({
    "package.json": JSON.stringify({ name: "x", devDependencies: { left: "1" } }),
    "scripts/ok.mjs": 'import { join } from "node:path";\nimport "./lib.mjs";\nconst text = `import x from "inside-a-template"`;\nconsole.error("ok: unknown option. Fix: use no option.");\nprocess.exit(2);\n',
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
