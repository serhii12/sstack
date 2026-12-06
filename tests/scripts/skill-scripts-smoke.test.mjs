import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { FILES as GENERATED_FILES, TREES as GENERATED_TREES } from "../../scripts/gen-assets.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SELF_NAME = basename(fileURLToPath(import.meta.url));
const PLACEHOLDER = /[<>*{}$[\]]/;
// A skill runs its own script as `node scripts/<file>`, the script of another skill as `node ../<skill>/scripts/<file>`,
// and the install command as `node .agents/skills/setup/scripts/init.mjs`. Group 1 is the folder part, group 2 the rest.
const CITED_SCRIPT_RE = /(?:^|[\s"'`(;&|])node\s+(?:\.\/)?((?:\.\.\/[\w.-]+\/|\.(?:claude|agents)\/skills\/[\w.-]+\/)?)(scripts\/[^\s"'`)|;&]+\.mjs)(?![\w.-])/g;

/** True for a copy that scripts/gen-assets.mjs makes. Its source is tested where it is. */
function isGenerated(rel) {
  return GENERATED_FILES.some((f) => f.to === rel) || GENERATED_TREES.some((t) => rel.startsWith(`${t.to}/`));
}

function toPosix(p) {
  return p.split(sep).join("/");
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function walkFiles(dir, suffix, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, suffix, out);
    else if (e.isFile() && e.name.endsWith(suffix)) out.push(p);
  }
  return out;
}

/** Collect every `.mjs` under hooks/, scripts/, and skills/<name>/scripts/. A generated copy is left out. */
function collectAllScripts(root) {
  const out = [];
  walkFiles(join(root, "hooks"), ".mjs", out);
  walkFiles(join(root, "scripts"), ".mjs", out);
  const skillsDir = join(root, "skills");
  if (existsSync(skillsDir)) {
    for (const e of readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      walkFiles(join(skillsDir, e.name, "scripts"), ".mjs", out);
    }
  }
  return out.map((p) => toPosix(relative(root, p))).filter((rel) => !isGenerated(rel)).sort();
}

/** Find scripts that have neither a matching `<basename>.test.mjs` nor a reference in another test file. */
function findUntestedScripts(root) {
  const scripts = collectAllScripts(root);
  const testPaths = walkFiles(join(root, "tests"), ".test.mjs");
  const testRecords = testPaths.map((p) => ({
    name: basename(p),
    rel: toPosix(relative(root, p)),
    content: readFileSync(p, "utf8"),
  }));
  const testNames = new Set(testRecords.map((t) => t.name));
  const otherTests = testRecords.filter((t) => t.name !== SELF_NAME);

  const missing = [];
  for (const scriptRel of scripts) {
    const fileName = basename(scriptRel);
    const stem = basename(scriptRel, ".mjs");
    if (testNames.has(`${stem}.test.mjs`)) continue;
    const refRe = new RegExp(`["'/]${escapeRegExp(fileName)}["']`);
    const referenced = otherTests.some((t) => t.content.includes(scriptRel) || refRe.test(t.content));
    if (!referenced) missing.push(scriptRel);
  }
  return { scripts, missing };
}

/**
 * Scan skills/**\/*.md for the scripts that a skill runs, and give each as `skills/<name>/scripts/<script>.mjs`.
 * `node scripts/x.mjs` is in the skill of the file, `node ../<name>/scripts/x.mjs` and `node .agents/skills/<name>/scripts/x.mjs`
 * are in the skill <name>. A generated copy is left out.
 */
function collectCitedSkillScripts(root) {
  const cited = new Set();
  const mdFiles = walkFiles(join(root, "skills"), ".md");
  for (const file of mdFiles) {
    const rel = toPosix(relative(root, file));
    if (isGenerated(rel)) continue;
    const own = rel.split("/")[1];
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(CITED_SCRIPT_RE)) {
      if (PLACEHOLDER.test(m[0])) continue;
      const skill = m[1] === "" ? own : m[1].split("/").filter((part) => part !== "" && part !== "..").pop();
      cited.add(`skills/${skill}/${m[2]}`);
    }
  }
  return [...cited].sort();
}

test("cited scripts: the forms from the skill root, from another skill and from the project are read, generated copies are not", () => {
  const dir = mkdtempSync(join(tmpdir(), "script-cited-"));
  try {
    const put = (rel, text) => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    put("skills/land/SKILL.md", "Run `node scripts/land-check.mjs --merge <pr>`.\n\n```sh\nnode ./scripts/land-wait.mjs --pr 1\n```\n");
    put("skills/land/sub/REF.md", "Then `node ../prove/scripts/evidence-check.mjs report t` and `node scripts/<file>.mjs`.\n");
    put("skills/setup/SKILL.md", "A person runs `node .agents/skills/setup/scripts/init.mjs --update .`. Run node scripts/x.mjs with care.\n");
    put("skills/setup/assets/templates/AGENTS.md", "Run `node .claude/skills/land/scripts/old.mjs`.\n");
    assert.deepEqual(collectCitedSkillScripts(dir), [
      "skills/land/scripts/land-check.mjs",
      "skills/land/scripts/land-wait.mjs",
      "skills/prove/scripts/evidence-check.mjs",
      "skills/setup/scripts/init.mjs",
      "skills/setup/scripts/x.mjs",
    ]);
    // The generated copy of the installer needs no test of its own. Its source scripts/install.mjs has one.
    put("skills/setup/scripts/init.mjs", "// copy\n");
    put("scripts/install.mjs", "// source\n");
    put("tests/scripts/install.test.mjs", "// test\n");
    assert.deepEqual(findUntestedScripts(dir), { scripts: ["scripts/install.mjs"], missing: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parity: every script and hook has a matching test file or is tested by another test", () => {
  const { scripts, missing } = findUntestedScripts(ROOT);
  assert.ok(scripts.length > 0, "expected at least one script under hooks/, scripts/, or skills/*/scripts/");
  assert.deepEqual(missing, [], `untested scripts found: ${missing.join(", ")}`);
});

test("parity check fails loudly when a script has no test file and no test reference", () => {
  const dir = mkdtempSync(join(tmpdir(), "script-parity-"));
  try {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    mkdirSync(join(dir, "skills", "demo", "scripts"), { recursive: true });
    mkdirSync(join(dir, "tests", "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "tested.mjs"), "export const a = 1;\n");
    writeFileSync(join(dir, "scripts", "lib.mjs"), "export const b = 2;\n");
    writeFileSync(join(dir, "skills", "demo", "scripts", "orphan.mjs"), "export const c = 3;\n");
    writeFileSync(join(dir, "tests", "scripts", "tested.test.mjs"), 'import "../../scripts/lib.mjs";\n');

    const { missing } = findUntestedScripts(dir);
    assert.deepEqual(missing, ["skills/demo/scripts/orphan.mjs"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("smoke: every skill script cited in skills/**/*.md exists and exits 0 with Usage on --help", () => {
  const cited = collectCitedSkillScripts(ROOT);
  assert.ok(cited.length > 0, "expected at least one cited skill script under skills/**/*.md");

  for (const rel of cited) {
    const abs = join(ROOT, rel);
    assert.ok(existsSync(abs), `cited skill script does not exist: ${rel}`);
    const r = spawnSync(process.execPath, [abs, "--help"], { encoding: "utf8" });
    assert.equal(r.error, undefined, `${rel} failed to spawn: ${r.error?.message}`);
    assert.equal(r.status, 0, `${rel} --help exited ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /Usage:/i, `${rel} --help printed no Usage line to stdout`);
  }
});
