// skill-independence: each skill must work when it is the only skill in a project.
//
// The installer (`npx skills add`) copies only the chosen skill folders. So a project can hold one
// skill and nothing else. This test reads the files of each skill and holds three rules:
//   1. A script under skills/<a>/ imports only node built-ins and files inside skills/<a>/.
//   2. No file of a skill names its own scripts as `.agents/skills/<a>/scripts/`, or names `.claude/skills/`.
//      A skill names its own files from the skill root, for example `scripts/x.mjs`.
//   3. Each script loads from a copy of its skill folder alone, under `.agents/skills/<a>/` of an empty folder.
//      The import runs in a child process. A script that exits on import (no main guard) fails the rule.
//      Under bun, all test files share one process, so such a script ends the whole run with no summary (issue #35).
// Each failure names the file and gives a fix.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKILLS = join(ROOT, "skills");

// skills/setup/scripts/init.mjs is a generated copy of scripts/install.mjs. The install tests hold it.
const GENERATED = new Set(["skills/setup/scripts/init.mjs", "skills/setup/scripts/wizard-lib.mjs"]);
// A person runs this command from the project root. Skill text names it with its project path.
const USER_COMMAND = "node .agents/skills/setup/scripts/init.mjs";
// skills/setup/assets/ holds project files that the setup skill copies into the project tree. They are not skill text.
const PROJECT_ASSETS = "skills/setup/assets/";

const toPosix = (p) => p.split(sep).join("/");
const rel = (p) => toPosix(relative(ROOT, p));

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === "node_modules" || e.name === "evals") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function skillNames(skillsDir = SKILLS) {
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();
}

/** The module specifiers of a script: static imports, re-exports, dynamic imports and require calls. */
export function importSpecifiers(text) {
  const out = [];
  const res = [
    /^\s*import\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/gm,
    /^\s*export\s+[^'"]*?\s+from\s+["']([^"']+)["']/gm,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of res) for (const m of text.matchAll(re)) out.push(m[1]);
  return out;
}

/** Rule 1 for one skill folder. Returns one line per import that leaves the folder. */
export function crossImports(skillsDir, name) {
  const dir = join(skillsDir, name);
  const problems = [];
  for (const file of walk(dir).filter((f) => /\.(?:mjs|js|cjs)$/.test(f))) {
    const shown = toPosix(relative(dirname(skillsDir), file));
    if (GENERATED.has(shown)) continue;
    for (const spec of importSpecifiers(readFileSync(file, "utf8"))) {
      if (spec.startsWith("node:")) continue;
      if (!spec.startsWith(".")) {
        problems.push(`${shown} imports \`${spec}\`, which is not a node: built-in. Fix: use a node: built-in, or put the code in skills/${name}/.`);
        continue;
      }
      const target = resolve(dirname(file), spec);
      if (target !== dir && !target.startsWith(dir + sep)) {
        problems.push(`${shown} imports \`${spec}\`, which is outside skills/${name}/. Fix: copy the code into skills/${name}/, because a skill installs alone.`);
      }
    }
  }
  return problems;
}

test("rule 1: no script imports a file of another skill or a package", () => {
  const problems = skillNames().flatMap((n) => crossImports(SKILLS, n));
  assert.deepEqual(problems, []);
});

test("rule 1 finds an import that leaves the skill folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "skill-indep-"));
  try {
    mkdirSync(join(dir, "skills", "a", "scripts"), { recursive: true });
    mkdirSync(join(dir, "skills", "b", "scripts"), { recursive: true });
    writeFileSync(join(dir, "skills", "a", "scripts", "ok.mjs"), 'import { a } from "./own.mjs";\nimport { join } from "node:path";\n');
    writeFileSync(join(dir, "skills", "a", "scripts", "bad.mjs"), 'import { git } from "../../b/scripts/lib.mjs";\nconst y = await import("yaml");\n');
    const problems = crossImports(join(dir, "skills"), "a");
    assert.equal(problems.length, 2, problems.join("\n"));
    assert.match(problems[0], /outside skills\/a\//);
    assert.match(problems[1], /`yaml`, which is not a node: built-in/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rule 2: a skill names its own scripts from the skill root, and never names .claude/skills/", () => {
  const problems = [];
  for (const name of skillNames()) {
    for (const file of walk(join(SKILLS, name)).filter((f) => /\.(?:md|mjs)$/.test(f))) {
      const shown = rel(file);
      if (GENERATED.has(shown) || shown.startsWith(PROJECT_ASSETS)) continue;
      // The installer is the one command that a person runs from the project root, so it keeps its project path.
      const lines = readFileSync(file, "utf8").replaceAll(USER_COMMAND, "").split("\n");
      lines.forEach((line, i) => {
        if (line.includes(`.agents/skills/${name}/scripts/`)) {
          problems.push(`${shown}:${i + 1} names \`.agents/skills/${name}/scripts/\`. Fix: write \`scripts/<file>\`, the path from the skill root.`);
        }
        if (line.includes(".claude/skills/")) {
          problems.push(`${shown}:${i + 1} names \`.claude/skills/\`. Fix: write \`scripts/<file>\` for a file of this skill, or \`../<skill>/\` for another skill.`);
        }
      });
    }
  }
  assert.deepEqual(problems, []);
});

/** Copy one skill folder into an empty folder as `.agents/skills/<name>/`. */
function lonely(name) {
  const project = mkdtempSync(join(tmpdir(), `skill-alone-${name}-`));
  const dest = join(project, ".agents", "skills", name);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(join(SKILLS, name), dest, { recursive: true, filter: (src) => !src.split(sep).includes("node_modules") });
  return { project, dest };
}

const LOADED = "skill-independence: loaded";

/** Import one script in a child process. Returns a problem line, or null if the import returns and the process stays alive. */
export function loadProblem(abs, cwd, shown) {
  const loader = join(mkdtempSync(join(tmpdir(), "skill-loader-")), "load.mjs");
  writeFileSync(loader, `await import(${JSON.stringify(pathToFileURL(abs).href)});\nprocess.stdout.write(${JSON.stringify(LOADED)});\n`);
  try {
    const r = spawnSync(process.execPath, [loader], { cwd, encoding: "utf8", env: { ...process.env, SSTACK_MAX_FILE_TOKENS: "" } });
    if (r.stdout.includes(LOADED)) return null;
    return `${shown} does not load cleanly when imported (exit ${r.status}). Fix: keep each file that it imports inside the skill folder, and run its main code only behind an isMain() guard. Never call process.exit at import time.\nstderr: ${r.stderr.trim()}`;
  } finally {
    rmSync(dirname(loader), { recursive: true, force: true });
  }
}

test("rule 3 finds a script that exits when imported", () => {
  const dir = mkdtempSync(join(tmpdir(), "skill-exit-"));
  try {
    writeFileSync(join(dir, "exits.mjs"), "process.exit(0);\n");
    writeFileSync(join(dir, "guarded.mjs"), "export const x = 1;\n");
    assert.match(loadProblem(join(dir, "exits.mjs"), dir, "exits.mjs") ?? "", /does not load cleanly/);
    assert.equal(loadProblem(join(dir, "guarded.mjs"), dir, "guarded.mjs"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rule 3: each script loads from a copy of its skill folder alone", () => {
  const withScripts = skillNames().filter((n) => existsSync(join(SKILLS, n, "scripts")));
  assert.ok(withScripts.length > 0, "expected at least one skill with a scripts/ folder");
  for (const name of withScripts) {
    const { project, dest } = lonely(name);
    try {
      const scripts = readdirSync(join(dest, "scripts")).filter((f) => f.endsWith(".mjs")).sort();
      for (const file of scripts) {
        const shown = `skills/${name}/scripts/${file}`;
        const abs = join(dest, "scripts", file);
        // The import proves that every module that the script needs is in the copy, and that the script does not exit on import.
        const problem = loadProblem(abs, project, shown);
        assert.equal(problem, null, problem ?? "");
        if (GENERATED.has(shown) || !/Usage:/.test(readFileSync(abs, "utf8"))) continue;
        const r = spawnSync(process.execPath, [`.agents/skills/${name}/scripts/${file}`, "--help"], { cwd: project, encoding: "utf8" });
        assert.equal(r.error, undefined, `${shown} failed to start: ${r.error?.message}`);
        assert.equal(r.status, 0, `${shown} --help exited ${r.status} from .agents/skills/${name}/ alone.\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
        assert.match(r.stdout, /Usage:/, `${shown} --help printed no Usage line from .agents/skills/${name}/ alone`);
      }
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }
});
