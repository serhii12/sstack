// --tool claude|codex|both. Codex finds skills in .agents/skills/, so the Codex copy goes there,
// with the path .claude/skills/ in its text changed to .agents/skills/. A separate file, so that
// it does not touch install.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { codexText, install, InstallUsageError } from "../../scripts/install.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "install.mjs");
const CODEX_HOOKS = readFileSync(join(dirname(SCRIPT), "..", "templates", "codex-hooks.json"), "utf8");
const SKILL_TEXT = "Run `node .claude/skills/grill/scripts/lint.mjs`.\nHeld by: .claude/skills/grill/scripts/lint.mjs\n";
const SCRIPT_TEXT = '#!/usr/bin/env node\nconst USAGE = "Usage: node .claude/skills/grill/scripts/lint.mjs <file>";\n';

function write(root, rel, content, mode) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  if (mode) chmodSync(p, mode);
}

function makeSource() {
  const s = mkdtempSync(join(tmpdir(), "install-codex-src-"));
  write(s, "skills/grill/SKILL.md", SKILL_TEXT);
  write(s, "skills/grill/scripts/lint.mjs", SCRIPT_TEXT, 0o755);
  write(s, "skills/grill/agents/openai.yaml", "policy:\n  allow_implicit_invocation: false\n");
  write(s, "hooks/guard-git.mjs", "// guard\n");
  write(s, "hooks/git-policy.mjs", "// policy\n");
  write(s, "templates/AGENTS.md", "agents\n");
  write(s, "templates/GLOSSARY.md", "glossary\n");
  write(s, "templates/adr/0000-template.md", "adr\n");
  write(s, "templates/claude-settings.json", '{ "hooks": {} }\n');
  write(s, "templates/codex-hooks.json", CODEX_HOOKS);
  write(s, "templates/githooks/prepare-commit-msg", "#!/bin/sh\n", 0o755);
  return s;
}

function listAll(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? listAll(p, base) : [p.slice(base.length + 1)];
  });
}

function withDirs(fn) {
  const source = makeSource();
  const target = mkdtempSync(join(tmpdir(), "install-codex-tgt-"));
  mkdirSync(join(target, ".git"));
  try {
    return fn(source, target);
  } finally {
    rmSync(source, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
}

const files = (target) => listAll(target).filter((f) => !f.startsWith(".git/")).sort();
const quiet = () => {};
const SHARED = [".githooks/prepare-commit-msg", ".gitignore", ".stack/check", "AGENTS.md", "GLOSSARY.md", "docs/adr/0000-template.md", "docs/agents/enforcement.md", "docs/agents/permissions.md"];
const CODEX_SKILLS = [".agents/skills/grill/SKILL.md", ".agents/skills/grill/agents/openai.yaml", ".agents/skills/grill/scripts/lint.mjs"];
const CODEX_GUARD = [".codex/hooks.json", ".codex/hooks/git-policy.mjs", ".codex/hooks/guard-git.mjs"];
const CLAUDE_SKILLS = [".claude/skills/grill/SKILL.md", ".claude/skills/grill/agents/openai.yaml", ".claude/skills/grill/scripts/lint.mjs"];

test("--tool codex: skills go to .agents/skills/, and nothing goes to .claude/ or CLAUDE.md", () => {
  withDirs((source, target) => {
    install({ source, target, tool: "codex", log: quiet, claudeVersion: () => null });
    assert.deepEqual(files(target), [...CODEX_SKILLS, ...CODEX_GUARD, ...SHARED].sort());
  });
});

test("--tool codex: the copy says .agents/skills/ where the source says .claude/skills/, and a script keeps its mode", () => {
  withDirs((source, target) => {
    install({ source, target, tool: "codex", log: quiet, claudeVersion: () => null });
    const skill = readFileSync(join(target, ".agents/skills/grill/SKILL.md"), "utf8");
    assert.equal(skill, SKILL_TEXT.replaceAll(".claude/skills/", ".agents/skills/"));
    assert.match(skill, /^Held by: \.agents\/skills\/grill\/scripts\/lint\.mjs$/m);
    const script = join(target, ".agents/skills/grill/scripts/lint.mjs");
    assert.equal(readFileSync(script, "utf8"), SCRIPT_TEXT.replaceAll(".claude/skills/", ".agents/skills/"));
    assert.ok(statSync(script).mode & 0o100, "the script keeps its executable bit");
    for (const f of CODEX_SKILLS) assert.doesNotMatch(readFileSync(join(target, f), "utf8"), /\.claude\/skills\//, f);
    assert.equal(readFileSync(join(source, "skills/grill/SKILL.md"), "utf8"), SKILL_TEXT, "the source is not changed");
  });
});

test("--tool codex --dry-run prints the .agents/skills/ copies and writes nothing", () => {
  withDirs((source, target) => {
    const out = [];
    install({ source, target, tool: "codex", dryRun: true, log: (l) => out.push(l), claudeVersion: () => null });
    assert.deepEqual(files(target), []);
    assert.ok(out.includes("would copy  .agents/skills/grill/SKILL.md"));
    assert.ok(!out.some((l) => l.includes(".claude/")), "no line names a .claude/ path");
  });
});

test("--tool codex: existing files are never overwritten and are reported as skipped", () => {
  withDirs((source, target) => {
    write(target, ".agents/skills/grill/SKILL.md", "my skill\n");
    const out = [];
    const r = install({ source, target, tool: "codex", log: (l) => out.push(l), claudeVersion: () => null });
    assert.equal(readFileSync(join(target, ".agents/skills/grill/SKILL.md"), "utf8"), "my skill\n");
    assert.ok(out.includes("skip    .agents/skills/grill/SKILL.md (already exists, not overwritten)"));
    assert.ok(r.counts.skip >= 1);
    const again = install({ source, target, tool: "codex", log: quiet, claudeVersion: () => null });
    assert.equal(again.counts.copy + again.counts.generate + again.counts.link, 0, "a second run creates nothing");
  });
});

test("--tool both: both skill trees, CLAUDE.md and the Claude settings, and only the Codex copy is rewritten", () => {
  withDirs((source, target) => {
    install({ source, target, tool: "both", log: quiet, claudeVersion: () => null });
    const all = files(target);
    for (const f of [...CODEX_SKILLS, ...CODEX_GUARD, ...CLAUDE_SKILLS, ...SHARED, "CLAUDE.md", ".claude/settings.json", ".claude/hooks/guard-git.mjs"]) assert.ok(all.includes(f), f);
    assert.ok(lstatSync(join(target, "CLAUDE.md")).isSymbolicLink());
    assert.equal(readFileSync(join(target, ".claude/skills/grill/SKILL.md"), "utf8"), SKILL_TEXT);
    assert.doesNotMatch(readFileSync(join(target, ".agents/skills/grill/SKILL.md"), "utf8"), /\.claude\//);
  });
});

// ---- a typed command: Codex starts a skill with $name, Claude Code with /name ----
// Codex CLI 0.174.0, skill-creator references/openai_yaml.md: a skill with allow_implicit_invocation: false
// "can still be invoked explicitly via `$skill`".

const TYPED_SKILL = "---\nname: spec\ndescription: Writes a spec.\ndisable-model-invocation: true\n---\n\n# Spec\n";
// Each near miss must stay as it is: a path, a URL, the temp folder, an agent skill, a word that is no skill, a longer name, file extensions.
const NEAR_MISS = [
  "Read `skills/spec/SKILL.md` and `.claude/skills/spec/REFERENCE.md`.",
  "See https://example.com/spec and `https://example.com/spec`.",
  "Write it to `/tmp` or `/tmp/sstack/spec-x.md`.",
  "The user can type `/grill` first.",
  "Some tools have their own `/ship` and `/review` commands.",
  "Do not confuse `/specs`, `/spec-x` or `/spec/x` with the command.",
  "Keep `**/build.gradle` and `.scratch/<feature>/spec.md` untouched.",
].join("\n");
const COMMANDS = "Next, type `/spec`. Or type `/spec <feature>` or `/spec 12 again`. Also type /spec directly or `Fix: run /spec again` (handles with /spec).\n";
const COMMANDS_CODEX = "Next, type `$spec`. Or type `$spec <feature>` or `$spec 12 again`. Also type $spec directly or `Fix: run $spec again` (handles with $spec).\n";
const SCRIPT_MESSAGE = 'const FIX = `copy it into a task branch with \\`/spec\\`, or type /spec directly`;\n';
const SCRIPT_MESSAGE_CODEX = 'const FIX = `copy it into a task branch with \\`$spec\\`, or type $spec directly`;\n';

function withTypedSkill(fn) {
  withDirs((source, target) => {
    write(source, "skills/spec/SKILL.md", TYPED_SKILL + COMMANDS + NEAR_MISS + "\n");
    write(source, "skills/spec/scripts/fix.mjs", SCRIPT_MESSAGE);
    write(source, "skills/grill/SKILL.md", "---\nname: grill\ndescription: Grills.\n---\n\n" + COMMANDS + NEAR_MISS + "\n");
    write(source, "templates/AGENTS.md", COMMANDS);
    fn(source, target);
  });
}

test("codexText: /name of a typed skill becomes $name (backticked and prose), and every near miss stays", () => {
  assert.equal(codexText(COMMANDS, ["spec"]), COMMANDS_CODEX);
  assert.equal(codexText(SCRIPT_MESSAGE, ["spec"]), SCRIPT_MESSAGE_CODEX);
  assert.equal(codexText(NEAR_MISS, ["spec", "build"]), NEAR_MISS.replaceAll(".claude/skills/", ".agents/skills/"));
  assert.equal(codexText(COMMANDS, []), COMMANDS, "with no typed skill, only the path changes");
  assert.equal(codexText(COMMANDS), COMMANDS);
});

test("--tool codex: the skills say `$spec` for a typed skill, keep `/grill` for an agent skill, and AGENTS.md is not changed", () => {
  withTypedSkill((source, target) => {
    install({ source, target, tool: "codex", log: quiet, claudeVersion: () => null });
    const spec = readFileSync(join(target, ".agents/skills/spec/SKILL.md"), "utf8");
    assert.ok(spec.includes(COMMANDS_CODEX), "the typed commands become $spec");
    assert.ok(spec.includes(NEAR_MISS.replaceAll(".claude/skills/", ".agents/skills/")), "the near misses stay");
    const grill = readFileSync(join(target, ".agents/skills/grill/SKILL.md"), "utf8");
    assert.ok(grill.includes(COMMANDS_CODEX), "another skill that names /spec says $spec too");
    assert.match(grill, /`\/grill` first/, "an agent skill keeps /name");
    assert.equal(readFileSync(join(target, ".agents/skills/spec/scripts/fix.mjs"), "utf8"), SCRIPT_MESSAGE_CODEX);
    assert.equal(readFileSync(join(target, "AGENTS.md"), "utf8"), COMMANDS, "AGENTS.md serves both tools, so it keeps /name");
  });
});

test("--tool claude and --tool both: the Claude Code copy keeps /name", () => {
  for (const tool of ["claude", "both"]) {
    withTypedSkill((source, target) => {
      install({ source, target, tool, log: quiet, claudeVersion: () => null });
      assert.equal(readFileSync(join(target, ".claude/skills/spec/SKILL.md"), "utf8"), TYPED_SKILL + COMMANDS + NEAR_MISS + "\n", tool);
      assert.equal(readFileSync(join(target, ".claude/skills/spec/scripts/fix.mjs"), "utf8"), SCRIPT_MESSAGE, tool);
      if (tool === "both") assert.ok(readFileSync(join(target, ".agents/skills/spec/SKILL.md"), "utf8").includes(COMMANDS_CODEX), "both: the Codex copy says $spec");
    });
  }
});

test("--tool codex with the real stack: no skill file leaves any typed /name command unrewritten, and each changed script still parses", () => {
  const repo = join(dirname(SCRIPT), "..");
  const target = mkdtempSync(join(tmpdir(), "install-codex-real-"));
  try {
    mkdirSync(join(target, ".git"));
    install({ target, tool: "codex", log: quiet, claudeVersion: () => null });
    const typed = readdirSync(join(repo, "skills"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).filter((n) => /^disable-model-invocation: true$/m.test(readFileSync(join(repo, "skills", n, "SKILL.md"), "utf8").split("\n---")[0]));
    assert.ok(typed.includes("spec") && typed.includes("land") && !typed.includes("grill"), `typed skills: ${typed.join(", ")}`);
    const left = new RegExp(`(?<=^|[\\s\`("'])/(?:${typed.join("|")})(?=$|[\\s\`\\\\,):;?!"']|\\.(?!\\w))`, "m");
    let changed = 0;
    for (const rel of listAll(join(target, ".agents/skills"))) {
      if (!/\.(md|mjs)$/.test(rel)) continue;
      const text = readFileSync(join(target, ".agents/skills", rel), "utf8");
      assert.doesNotMatch(text, left, `.agents/skills/${rel}`);
      if (!rel.endsWith(".mjs") || text === readFileSync(join(repo, "skills", rel), "utf8").replaceAll(".claude/skills/", ".agents/skills/")) continue;
      changed++;
      // node, not process.execPath: under bun test, `bun --check` runs the script.
      const r = spawnSync("node", ["--check", join(target, ".agents/skills", rel)], { encoding: "utf8" });
      assert.equal(r.status, 0, `.agents/skills/${rel} does not parse after the rewrite: ${r.stderr}`);
    }
    assert.ok(changed > 0, "the test checked no changed script");
    assert.match(readFileSync(join(target, ".agents/skills/spec/SKILL.md"), "utf8"), /`\$tickets`/);
    assert.match(readFileSync(join(target, ".agents/skills/build/BLOCKERS.md"), "utf8"), /type \$build again/);
    assert.match(readFileSync(join(target, ".agents/skills/land/scripts/land-check.mjs"), "utf8"), /\$build/);
    assert.match(readFileSync(join(target, ".agents/skills/code-craft/SKILL.md"), "utf8"), /\$improve-codebase/);
    assert.match(readFileSync(join(target, ".agents/skills/friction/SKILL.md"), "utf8"), /\$retro/);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

test("no --tool means claude: nothing goes to .agents/ or .codex/", () => {
  withDirs((source, target) => {
    install({ source, target, log: quiet, claudeVersion: () => null });
    assert.ok(existsSync(join(target, ".claude/skills/grill/SKILL.md")));
    assert.equal(existsSync(join(target, ".agents")), false);
    assert.equal(existsSync(join(target, ".codex")), false);
  });
});

test("an unknown --tool value is a usage error, and nothing is written", () => {
  withDirs((source, target) => {
    assert.throws(() => install({ source, target, tool: "cursor", log: quiet }), (e) => e instanceof InstallUsageError && /claude, codex or both/.test(e.message));
    assert.deepEqual(files(target), []);
    const run = (args) => spawnSync(process.execPath, [SCRIPT, "--source", source, ...args], { encoding: "utf8" });
    for (const args of [["--tool", "cursor", target], [target, "--tool"]]) {
      const r = run(args);
      assert.equal(r.status, 2, args.join(" "));
      assert.match(r.stderr, /--tool claude\|codex\|both/);
    }
    assert.equal(run(["--tool", "codex", "--dry-run", target]).status, 0);
    assert.deepEqual(files(target), []);
  });
});

test("--tool codex: no Claude Code rules and no Claude version note are printed, and no Codex config file is written", () => {
  withDirs((source, target) => {
    const out = [];
    install({ source, target, tool: "codex", log: (l) => out.push(l), claudeVersion: () => "1.0.0 (Claude Code)" });
    const text = out.join("\n");
    assert.doesNotMatch(text, /Permissions for Claude Code/);
    assert.doesNotMatch(text, /onFailure: block/);
    assert.match(text, /Permissions for Codex\. The installer wrote no \.codex\/config\.toml and no \.codex\/rules\/ file\./);
    assert.match(text, /docs\/agents\/permissions\.md/);
    for (const f of [".codex/config.toml", ".codex/rules"]) assert.equal(existsSync(join(target, f)), false, f);
    assert.match(readFileSync(join(target, "docs/agents/permissions.md"), "utf8"), /`node \.agents\/skills\/<skill>\/scripts\/<script>\.mjs`/);
  });
});

// ---- the git guard as a Codex hook ----

test("--tool codex: the guard goes to .codex/hooks/, and .codex/hooks.json finds it through --git-common-dir", () => {
  withDirs((source, target) => {
    install({ source, target, tool: "codex", log: quiet, claudeVersion: () => null });
    assert.equal(readFileSync(join(target, ".codex/hooks/guard-git.mjs"), "utf8"), "// guard\n");
    const hooks = JSON.parse(readFileSync(join(target, ".codex/hooks.json"), "utf8"));
    const command = hooks.hooks.PreToolUse[0].hooks[0].command;
    assert.match(command, /git rev-parse --path-format=absolute --git-common-dir/);
    assert.match(command, /\/\.codex\/hooks\/guard-git\.mjs" \|\| exit 2$/);
  });
});

test("--tool codex: an existing .codex/hooks.json is never changed, and the entries to add are printed", () => {
  withDirs((source, target) => {
    write(target, ".codex/hooks.json", '{ "hooks": {} }\n');
    const out = [];
    const r = install({ source, target, tool: "codex", log: (l) => out.push(l), claudeVersion: () => null });
    assert.equal(readFileSync(join(target, ".codex/hooks.json"), "utf8"), '{ "hooks": {} }\n');
    assert.equal(r.counts.manual, 1);
    const text = out.join("\n");
    assert.match(text, /^manual {2}\.codex\/hooks\.json/m);
    assert.match(text, /\.codex\/hooks\.json already exists, so it was not changed\. Add these entries by hand/);
    assert.match(text, /"statusMessage": "sstack git guard"/);
  });
});

test("next steps: Codex installs say in one line that the project and the hook need trust, Claude installs do not", () => {
  const TRUST = /^\d+\. In Codex, trust this project, then trust the hook "sstack git guard" in \/hooks\. Until then, Codex skips the guard with no warning\. Type \$name where these steps say \/name\.$/;
  for (const [tool, wanted] of [["codex", 1], ["both", 1], ["claude", 0]]) {
    withDirs((source, target) => {
      const steps = install({ source, target, tool, log: quiet, claudeVersion: () => null }).nextSteps;
      assert.equal(steps.filter((l) => TRUST.test(l)).length, wanted, tool);
      assert.equal(steps.filter((l) => /Codex/.test(l)).length, wanted, `${tool}: only that line names Codex`);
    });
  }
});

test("--tool codex: the starter docs name the Codex guard files", () => {
  withDirs((source, target) => {
    install({ source, target, tool: "codex", log: quiet, claudeVersion: () => null });
    assert.match(readFileSync(join(target, "docs/agents/enforcement.md"), "utf8"), /\.codex\/hooks\/guard-git\.mjs \(Codex, after you trust it\)/);
    assert.match(readFileSync(join(target, "docs/agents/permissions.md"), "utf8"), /`\.codex\/hooks\/`, `\.codex\/hooks\.json`, `\.codex\/config\.toml` and `\.codex\/rules\/`/);
  });
});

// Check of PR 8: in a both install, the Edit tool of Claude Code could change the Codex guard files.
const CLAUDE_SETTINGS = readFileSync(join(dirname(SCRIPT), "..", "templates", "claude-settings.json"), "utf8");
const CODEX_DENY = [".codex/hooks/**", ".codex/hooks.json", ".codex/config.toml", ".codex/rules/**"];
const GIT_ENV = { GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "false", GIT_MERGE_AUTOEDIT: "no", GIT_TERMINAL_PROMPT: "0" };

test("--tool both: the Claude settings name the Codex guard files, --tool claude does not, and no printed rule names a worktrees folder", () => {
  for (const [tool, wanted] of [["both", true], ["claude", false]]) {
    withDirs((source, target) => {
      write(source, "templates/claude-settings.json", CLAUDE_SETTINGS);
      const out = [];
      install({ source, target, tool, log: (l) => out.push(l), claudeVersion: () => null });
      const settings = JSON.parse(readFileSync(join(target, ".claude/settings.json"), "utf8"));
      const template = JSON.parse(CLAUDE_SETTINGS);
      assert.deepEqual(settings.hooks, template.hooks, `${tool}: the hook entry is the template entry`);
      assert.deepEqual(settings.env, GIT_ENV, `${tool}: the git env vars of the template are kept`);
      for (const r of template.permissions.deny) assert.ok(settings.permissions.deny.includes(r), `${tool}: ${r}`);
      const printed = out.join("\n");
      for (const g of CODEX_DENY) {
        assert.equal(settings.permissions.deny.includes(`Edit(/${g})`), wanted, `${tool}: settings ${g}`);
        assert.equal(printed.includes(`-worktrees/*/${g})"`), false, `${tool}: printed ${g}`);
      }
    });
  }
});

test("--tool both: an existing .claude/settings.json is not changed, and the printed entries name the Codex guard files", () => {
  withDirs((source, target) => {
    write(source, "templates/claude-settings.json", CLAUDE_SETTINGS);
    write(target, ".claude/settings.json", '{ "model": "x" }\n');
    const out = [];
    install({ source, target, tool: "both", log: (l) => out.push(l), claudeVersion: () => null });
    assert.equal(readFileSync(join(target, ".claude/settings.json"), "utf8"), '{ "model": "x" }\n');
    const text = out.join("\n");
    assert.match(text, /\.claude\/settings\.json already exists, so it was not changed/);
    for (const g of CODEX_DENY) assert.ok(text.includes(`"Edit(/${g})"`), g);
    for (const [k, v] of Object.entries(GIT_ENV)) assert.ok(text.includes(`"${k}": "${v}"`), k);
  });
});
