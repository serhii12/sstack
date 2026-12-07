// The installer copies whole skill folders to .agents/skills/, with every nested folder:
// agents/openai.yaml for Codex, scripts/ for the checks and assets/ for the setup skill.
// A separate file, so that it does not touch install.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { install } from "../../scripts/install.mjs";

const NESTED = {
  "skills/grill/SKILL.md": "grill\n",
  "skills/grill/agents/openai.yaml": 'interface:\n  display_name: "grill"\n',
  "skills/grill/scripts/check.mjs": "// check\n",
  "skills/setup/SKILL.md": "setup\n",
  "skills/setup/scripts/init.mjs": "// init\n",
  "skills/setup/assets/hooks/guard-git.mjs": "// guard copy\n",
  "skills/setup/assets/templates/githooks/prepare-commit-msg": "#!/bin/sh\n",
};

function dirs() {
  const source = mkdtempSync(join(tmpdir(), "install-nested-src-"));
  for (const [rel, text] of Object.entries(NESTED)) {
    mkdirSync(dirname(join(source, rel)), { recursive: true });
    writeFileSync(join(source, rel), text, { mode: rel.endsWith(".mjs") || rel.endsWith("-msg") ? 0o755 : 0o644 });
  }
  const target = mkdtempSync(join(tmpdir(), "install-nested-tgt-"));
  mkdirSync(join(target, ".git"));
  return { source, target };
}

const run = (dryRun, via = ".agents") => {
  const { source, target } = dirs();
  const out = [];
  try {
    install({ source, target, dryRun, log: (l) => out.push(l), claudeVersion: () => null });
    return {
      out,
      files: Object.keys(NESTED).map((rel) => {
        const p = join(target, via, rel);
        return { rel, exists: existsSync(p), text: existsSync(p) ? readFileSync(p, "utf8") : null, mode: existsSync(p) ? statSync(p).mode : 0 };
      }),
    };
  } finally {
    rmSync(source, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
};

test("install copies nested folders of a skill to .agents/skills/, agents/, scripts/ and assets/ included", () => {
  const { files } = run(false);
  for (const f of files) {
    assert.ok(f.exists, `${f.rel} was copied`);
    assert.equal(f.text, NESTED[f.rel]);
  }
  for (const name of ["check.mjs", "init.mjs", "guard-git.mjs", "prepare-commit-msg"]) assert.ok(files.find((f) => f.rel.endsWith(name)).mode & 0o100, `${name} keeps its executable bit`);
});

test("the Claude Code link shows every nested file of the skill", () => {
  const { files } = run(false, ".claude");
  for (const f of files) assert.equal(f.text, NESTED[f.rel], `.claude/${f.rel}`);
});

test("--dry-run lists the nested files and writes none", () => {
  const { out, files } = run(true);
  assert.ok(out.includes("would copy  .agents/skills/grill/agents/openai.yaml"));
  assert.ok(out.includes("would copy  .agents/skills/grill/scripts/check.mjs"));
  assert.ok(out.includes("would copy  .agents/skills/setup/assets/hooks/guard-git.mjs"));
  assert.ok(files.every((f) => !f.exists));
});
