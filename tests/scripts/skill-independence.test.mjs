// skill-independence: each skill must work when it is the only skill in a project.
//
// The installer (`npx skills add`) copies only the chosen skill folders. So a project can hold one
// skill and nothing else. This test reads the files of each skill and holds four rules:
//   1. A script under skills/<a>/ imports only node built-ins and files inside skills/<a>/.
//   2. No file of a skill names its own scripts as `.agents/skills/<a>/scripts/`, or names `.claude/skills/`.
//      A skill names its own files from the skill root, for example `scripts/x.mjs`.
//   3. A SKILL.md whose skill names another skill carries MISSING_SKILL, word for word.
//      A SKILL.md whose skill has a scripts/ folder carries scriptsFolder(<name>), word for word.
//   4. Each script loads from a copy of its skill folder alone, under `.agents/skills/<a>/` of an empty folder.
// Each failure names the file and gives a fix.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKILLS = join(ROOT, "skills");

/** The standard sentence for a skill that names another skill. Keep it identical in every SKILL.md. */
export const MISSING_SKILL =
  "Each skill installs alone, so another skill that this skill names can be missing. A skill is missing when its folder is not beside the folder of this skill, at `../<skill>/`. Name each missing skill in one line. For an agent skill, do its step yourself, unless the step says to stop or gives another action. For a typed skill, tell the user to install it, or to ask for that work in plain words. No fence yet";

/** The standard text for a skill with a scripts/ folder. */
export const scriptsFolder = (name) =>
  `A path that starts with \`scripts/\` is in the folder of this skill. In a project install, that folder is \`.agents/skills/${name}/\`. When you run a command, put the folder path before it. No fence yet`;

// skills/setup/scripts/init.mjs is a generated copy of scripts/install.mjs. The install tests hold it.
const GENERATED = new Set(["skills/setup/scripts/init.mjs"]);
// A person runs this command from the project root. Skill text names it with its project path.
const USER_COMMAND = "node .agents/skills/setup/scripts/init.mjs";
// skills/setup/assets/ holds project files that the setup skill copies into the project tree. They are not skill text.
const PROJECT_ASSETS = "skills/setup/assets/";
// SKILL.md files that another change owns. Rule 3 skips them until they carry the text.
// When a listed SKILL.md carries the text, the test fails and asks you to remove it from this list.
const PENDING_SKILL_MD = new Set([]);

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

/** True when the text of a skill names another skill of the stack: `name`, `/name ...` or `../name/`. */
export function namedSkills(text, self, names) {
  const found = new Set();
  for (const other of names) {
    if (other === self) continue;
    const esc = other.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\`/?${esc}\`|\`/${esc}\\s[^\`]*\`|\\.\\./${esc}/`);
    if (re.test(text)) found.add(other);
  }
  return [...found].sort();
}

function skillText(name) {
  return walk(join(SKILLS, name))
    .filter((f) => f.endsWith(".md") && !rel(f).startsWith(PROJECT_ASSETS))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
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

test("rule 3: each SKILL.md that names another skill carries the missing-skill sentence", () => {
  const names = skillNames();
  const problems = [];
  for (const name of names) {
    const md = join(SKILLS, name, "SKILL.md");
    const has = readFileSync(md, "utf8").includes(MISSING_SKILL);
    const others = namedSkills(skillText(name), name, names);
    if (PENDING_SKILL_MD.has(name)) {
      if (has) problems.push(`skills/${name}/SKILL.md carries the sentence now. Fix: remove "${name}" from PENDING_SKILL_MD in tests/scripts/skill-independence.test.mjs.`);
      continue;
    }
    if (others.length && !has) {
      problems.push(`skills/${name}/SKILL.md names ${others.join(", ")}, but does not carry the missing-skill sentence. Fix: add MISSING_SKILL of tests/scripts/skill-independence.test.mjs to its Important list, word for word.`);
    }
  }
  assert.deepEqual(problems, []);
});

test("rule 3: each SKILL.md of a skill with scripts/ carries the scripts-folder text", () => {
  const problems = [];
  for (const name of skillNames()) {
    if (!existsSync(join(SKILLS, name, "scripts"))) continue;
    const has = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8").includes(scriptsFolder(name));
    if (PENDING_SKILL_MD.has(name)) {
      if (has) problems.push(`skills/${name}/SKILL.md carries the text now. Fix: remove "${name}" from PENDING_SKILL_MD in tests/scripts/skill-independence.test.mjs.`);
      continue;
    }
    if (!has) {
      problems.push(`skills/${name}/SKILL.md has a scripts/ folder, but does not carry the scripts-folder text. Fix: add scriptsFolder("${name}") of tests/scripts/skill-independence.test.mjs where the skill first names a script, word for word.`);
    }
  }
  assert.deepEqual(problems, []);
});

test("rule 3 reads skill names in code spans, commands and sibling paths only", () => {
  const names = ["build", "land", "spec"];
  assert.deepEqual(namedSkills("Load `land`. Type `/spec <name>`.", "build", names), ["land", "spec"]);
  assert.deepEqual(namedSkills("Run `node ../land/scripts/x.mjs`.", "build", names), ["land"]);
  assert.deepEqual(namedSkills("We build and land the spec. `build` is this skill. `landing`.", "build", names), []);
});

/** Copy one skill folder into an empty folder as `.agents/skills/<name>/`. */
function lonely(name) {
  const project = mkdtempSync(join(tmpdir(), `skill-alone-${name}-`));
  const dest = join(project, ".agents", "skills", name);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(join(SKILLS, name), dest, { recursive: true, filter: (src) => !src.split(sep).includes("node_modules") });
  return { project, dest };
}

test("rule 4: each script loads from a copy of its skill folder alone", async () => {
  const withScripts = skillNames().filter((n) => existsSync(join(SKILLS, n, "scripts")));
  assert.ok(withScripts.length > 0, "expected at least one skill with a scripts/ folder");
  for (const name of withScripts) {
    const { project, dest } = lonely(name);
    try {
      const scripts = readdirSync(join(dest, "scripts")).filter((f) => f.endsWith(".mjs")).sort();
      for (const file of scripts) {
        const shown = `skills/${name}/scripts/${file}`;
        const abs = join(dest, "scripts", file);
        // The import proves that every module that the script needs is in the copy.
        await assert.doesNotReject(import(pathToFileURL(abs).href), `${shown} does not load from .agents/skills/${name}/ alone. Fix: keep each file that it imports inside skills/${name}/.`);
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

test("the folder check of rule 4 uses an empty project with one skill", () => {
  const { project } = lonely("decide");
  try {
    assert.deepEqual(readdirSync(join(project, ".agents", "skills")), ["decide"]);
    assert.ok(statSync(join(project, ".agents", "skills", "decide", "SKILL.md")).isFile());
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
