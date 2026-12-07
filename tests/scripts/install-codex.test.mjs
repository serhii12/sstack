// --tool claude|codex|both|none and the Claude Code links. Every tool gets the one skill tree in
// .agents/skills/, copied byte for byte. Claude Code gets .claude/skills/<name>, a relative link to
// ../../.agents/skills/<name>. A separate file, so that it does not touch install.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { install, InstallRefusal, InstallUsageError, TOOLS } from "../../scripts/install.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "install.mjs");
const REPO = join(dirname(SCRIPT), "..");
const CODEX_HOOKS = readFileSync(join(REPO, "templates", "codex-hooks.json"), "utf8");
const SKILL_TEXT = "Run `node .agents/skills/grill/scripts/lint.mjs`.\nHeld by: .claude/skills/grill/scripts/lint.mjs\nType `/spec` next.\n";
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
  write(s, "skills/spec/SKILL.md", "spec\n");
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

/** Every path under dir. A symlink is one entry, and the walk does not enter it. */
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
const SKILLS = [".agents/skills/grill/SKILL.md", ".agents/skills/grill/agents/openai.yaml", ".agents/skills/grill/scripts/lint.mjs", ".agents/skills/spec/SKILL.md"];
const CODEX_GUARD = [".codex/hooks.json", ".codex/hooks/git-policy.mjs", ".codex/hooks/guard-git.mjs"];
const CLAUDE = [".claude/hooks/git-policy.mjs", ".claude/hooks/guard-git.mjs", ".claude/settings.json", ".claude/skills/grill", ".claude/skills/spec", "CLAUDE.md"];

// ---- the tree for each tool value ----

test("the tree for each --tool value: one skill tree in .agents/skills/, and only the files of that tool", () => {
  const want = {
    claude: [...SKILLS, ...SHARED, ...CLAUDE],
    codex: [...SKILLS, ...SHARED, ...CODEX_GUARD],
    both: [...SKILLS, ...SHARED, ...CLAUDE, ...CODEX_GUARD],
    none: [...SKILLS, ...SHARED],
  };
  assert.deepEqual(TOOLS, ["claude", "codex", "both", "none"]);
  for (const tool of TOOLS) {
    withDirs((source, target) => {
      install({ source, target, tool, log: quiet, claudeVersion: () => null });
      assert.deepEqual(files(target), want[tool].sort(), tool);
    });
  }
});

test("no --tool means claude", () => {
  withDirs((source, target) => {
    install({ source, target, log: quiet, claudeVersion: () => null });
    assert.ok(lstatSync(join(target, ".claude/skills/grill")).isSymbolicLink());
    assert.equal(existsSync(join(target, ".codex")), false);
  });
});

test("every tool: the skill copy is the same bytes as the source, with no text rewrite, and a script keeps its mode", () => {
  for (const tool of TOOLS) {
    withDirs((source, target) => {
      install({ source, target, tool, log: quiet, claudeVersion: () => null });
      assert.equal(readFileSync(join(target, ".agents/skills/grill/SKILL.md"), "utf8"), SKILL_TEXT, tool);
      const script = join(target, ".agents/skills/grill/scripts/lint.mjs");
      assert.equal(readFileSync(script, "utf8"), SCRIPT_TEXT, tool);
      assert.ok(statSync(script).mode & 0o100, `${tool}: the script keeps its executable bit`);
    });
  }
});

test("--tool none: no Claude Code or Codex text is printed, and the permission lines name the shared doc", () => {
  withDirs((source, target) => {
    const out = [];
    install({ source, target, tool: "none", log: (l) => out.push(l), claudeVersion: () => "1.0.0 (Claude Code)" });
    const text = out.join("\n");
    assert.doesNotMatch(text, /Permissions for Claude Code|Permissions for Codex|onFailure: block|In Codex, trust/);
    assert.match(text, /^Permissions\. The installer wrote no permission file for your agent tool\. You decide\.$/m);
    assert.match(text, /docs\/agents\/permissions\.md lists the commands/);
    assert.doesNotMatch(text, /\.claude\/|\.codex\//);
  });
});

test("the starter enforcement doc names only the guards that the tool got", () => {
  const cases = { claude: [true, false], codex: [false, true], both: [true, true], none: [false, false] };
  for (const [tool, [claude, codex]] of Object.entries(cases)) {
    withDirs((source, target) => {
      install({ source, target, tool, log: quiet, claudeVersion: () => null });
      const doc = readFileSync(join(target, "docs/agents/enforcement.md"), "utf8");
      assert.equal(doc.includes(".claude/hooks/guard-git.mjs (Claude Code)"), claude, tool);
      assert.equal(doc.includes(".codex/hooks/guard-git.mjs (Codex, after you trust it)"), codex, tool);
      if (tool === "none") assert.match(doc, /\| No plain force push \| AGENTS\.md rule 3 \| No fence yet \(no guard hook for this agent tool\) \| install \|/);
      assert.doesNotMatch(doc, /land-check\.mjs/, `${tool}: the source has no land skill, so the doc does not name its check`);
    });
  }
});

test("an unknown --tool value is a usage error, and nothing is written", () => {
  withDirs((source, target) => {
    assert.throws(() => install({ source, target, tool: "cursor", log: quiet }), (e) => e instanceof InstallUsageError && /Fix: use claude, codex, both or none\./.test(e.message));
    assert.deepEqual(files(target), []);
    const run = (args) => spawnSync(process.execPath, [SCRIPT, "--source", source, ...args], { encoding: "utf8" });
    for (const args of [["--tool", "cursor", target], [target, "--tool"]]) {
      const r = run(args);
      assert.equal(r.status, 2, args.join(" "));
      assert.match(r.stderr, /--tool claude\|codex\|both\|none/);
    }
    assert.equal(run(["--tool", "none", "--dry-run", target]).status, 0);
    assert.deepEqual(files(target), []);
  });
});

test("--tool codex --dry-run prints the .agents/skills/ copies and no .claude/ path, and writes nothing", () => {
  withDirs((source, target) => {
    const out = [];
    install({ source, target, tool: "codex", dryRun: true, log: (l) => out.push(l), claudeVersion: () => null });
    assert.deepEqual(files(target), []);
    assert.ok(out.includes("would copy  .agents/skills/grill/SKILL.md"));
    assert.ok(!out.some((l) => l.includes(".claude/")), "no line names a .claude/ path");
  });
});

test("--tool codex: existing skill files are never overwritten and are reported as skipped", () => {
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

// ---- the Claude Code links ----

test("links: each skill gets .claude/skills/<name>, a relative link to ../../.agents/skills/<name>, and Claude Code reads the skill through it", () => {
  for (const tool of ["claude", "both"]) {
    withDirs((source, target) => {
      const out = [];
      const r = install({ source, target, tool, log: (l) => out.push(l), claudeVersion: () => null });
      for (const name of ["grill", "spec"]) {
        const link = join(target, ".claude/skills", name);
        assert.ok(lstatSync(link).isSymbolicLink(), `${tool}: ${name}`);
        assert.equal(readlinkSync(link), `../../.agents/skills/${name}`, "relative, so it works after the repo moves");
        assert.ok(out.includes(`link  .claude/skills/${name} -> ../../.agents/skills/${name}`));
      }
      assert.equal(readFileSync(join(target, ".claude/skills/grill/SKILL.md"), "utf8"), SKILL_TEXT);
      assert.equal(r.counts.link, 3, "CLAUDE.md and two skills");
    });
  }
});

test("links: a second run skips each link that is already right", () => {
  withDirs((source, target) => {
    install({ source, target, log: quiet, claudeVersion: () => null });
    const out = [];
    const r = install({ source, target, log: (l) => out.push(l), claudeVersion: () => null });
    assert.ok(out.includes("skip    .claude/skills/grill (already a link to ../../.agents/skills/grill)"));
    assert.equal(r.counts.link, 0);
  });
});

test("links: a real folder from an older install is never touched, and the steps say to delete it and run the install again", () => {
  withDirs((source, target) => {
    write(target, ".claude/skills/grill/SKILL.md", "old copy with .claude/skills/ paths\n");
    write(target, ".claude/skills/spec/SKILL.md", "old spec\n");
    const out = [];
    const r = install({ source, target, log: (l) => out.push(l), claudeVersion: () => null });
    assert.equal(readFileSync(join(target, ".claude/skills/grill/SKILL.md"), "utf8"), "old copy with .claude/skills/ paths\n");
    assert.equal(lstatSync(join(target, ".claude/skills/grill")).isSymbolicLink(), false);
    assert.equal(r.counts.manual, 2);
    const text = out.join("\n");
    assert.match(text, /^manual {2}\.claude\/skills\/grill \(a folder from an older install, not changed\)$/m);
    assert.match(text, /copies from an older install of the stack: \.claude\/skills\/grill, \.claude\/skills\/spec\. They name \.claude\/skills\/ paths/);
    assert.match(text, /Fix: delete them, then run the install again\. In the target: rm -rf \.claude\/skills\/grill \.claude\/skills\/spec\. Then: node scripts\/install\.mjs <target-repo>/);
    assert.equal(text.match(/copies from an older install/g).length, 1, "one hint for all the old folders");
    assert.ok(existsSync(join(target, ".agents/skills/grill/SKILL.md")), "the new tree still installs");
  });
});

test("links: a file, another link or a dangling link at .claude/skills/<name> is never touched, and the steps are printed", () => {
  withDirs((source, target) => {
    const outside = mkdtempSync(join(tmpdir(), "install-codex-out-"));
    try {
      write(target, ".claude/skills/grill", "a file\n");
      symlinkSync(join(outside, "nothing"), join(target, ".claude/skills/spec"));
      const out = [];
      const r = install({ source, target, log: (l) => out.push(l), claudeVersion: () => null });
      assert.equal(readFileSync(join(target, ".claude/skills/grill"), "utf8"), "a file\n");
      assert.equal(readlinkSync(join(target, ".claude/skills/spec")), join(outside, "nothing"));
      assert.deepEqual(readdirSync(outside), [], "nothing written through the dangling link");
      assert.equal(r.counts.manual, 2);
      const text = out.join("\n");
      assert.match(text, /^manual {2}\.claude\/skills\/grill \(already exists as a file, not changed\)$/m);
      assert.match(text, /\.claude\/skills\/spec already exists as a link to .*nothing, so it was not changed\./);
      assert.match(text, /ln -s \.\.\/\.\.\/\.agents\/skills\/grill \.claude\/skills\/grill/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("links: when the OS refuses the symlink, the folder is copied there and the output says so", () => {
  withDirs((source, target) => {
    const refuse = () => {
      const e = new Error("operation not permitted");
      e.code = "EPERM";
      throw e;
    };
    const out = [];
    const r = install({ source, target, log: (l) => out.push(l), symlink: refuse, claudeVersion: () => null });
    const dir = join(target, ".claude/skills/grill");
    assert.equal(lstatSync(dir).isSymbolicLink(), false);
    assert.equal(readFileSync(join(dir, "SKILL.md"), "utf8"), SKILL_TEXT);
    assert.ok(statSync(join(dir, "scripts/lint.mjs")).mode & 0o100, "the copy keeps the executable bit");
    assert.ok(r.items.some((i) => i.fallback && i.skill === "grill"));
    const text = out.join("\n");
    assert.match(text, /^copy {2}\.claude\/skills\/grill\/ \(a copy of \.agents\/skills\/grill\/, because the OS refused the symlink: EPERM\)$/m);
    assert.match(text, /these are copies, not links: \.claude\/skills\/grill, \.claude\/skills\/spec\. An update does not change them\./);
  });
});

test("links: a .claude/skills folder that leads outside the target is refused before anything is written", () => {
  withDirs((source, target) => {
    const outside = mkdtempSync(join(tmpdir(), "install-codex-out-"));
    try {
      mkdirSync(join(target, ".claude"));
      symlinkSync(outside, join(target, ".claude/skills"));
      assert.throws(() => install({ source, target, log: quiet, claudeVersion: () => null }), (e) => e instanceof InstallRefusal && /\.claude\/skills\/grill would be written through a symlink/.test(e.message));
      assert.deepEqual(readdirSync(outside), []);
      assert.equal(existsSync(join(target, ".agents")), false, "nothing written inside either");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("links: --dry-run prints each link and makes none", () => {
  withDirs((source, target) => {
    const calls = [];
    const out = [];
    install({ source, target, dryRun: true, log: (l) => out.push(l), symlink: (...a) => calls.push(a), claudeVersion: () => null });
    assert.deepEqual(calls, []);
    assert.ok(out.includes("would link  .claude/skills/grill -> ../../.agents/skills/grill"));
    assert.deepEqual(files(target), []);
  });
});

test("with the real stack and --tool both: each skill of skills/ is in .agents/skills/ byte for byte, and Claude Code reaches it through its link", () => {
  const target = mkdtempSync(join(tmpdir(), "install-codex-real-"));
  try {
    mkdirSync(join(target, ".git"));
    install({ target, tool: "both", log: quiet, claudeVersion: () => null });
    const names = readdirSync(join(REPO, "skills"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    assert.ok(names.includes("setup") && names.includes("land"), names.join(", "));
    for (const name of names) {
      assert.equal(readlinkSync(join(target, ".claude/skills", name)), `../../.agents/skills/${name}`, name);
      assert.equal(realpathSync(join(target, ".claude/skills", name, "SKILL.md")), realpathSync(join(target, ".agents/skills", name, "SKILL.md")), name);
      for (const rel of listAll(join(REPO, "skills", name))) {
        assert.ok(readFileSync(join(target, ".agents/skills", name, rel)).equals(readFileSync(join(REPO, "skills", name, rel))), `${name}/${rel}`);
      }
    }
    assert.ok(existsSync(join(target, ".agents/skills/setup/assets/hooks/guard-git.mjs")), "the setup skill keeps its assets");
    assert.match(readFileSync(join(target, "docs/agents/enforcement.md"), "utf8"), /\.agents\/skills\/land\/scripts\/land-check\.mjs/, "the land skill is there, so the doc names its check");
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

// ---- Codex: permissions, the guard hook, the trust step ----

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

test("next steps: Codex installs say in one line that the project and the hook need trust, other installs do not", () => {
  const TRUST = /^\d+\. In Codex, trust this project, then trust the hook "sstack git guard" in \/hooks\. Until then, Codex skips the guard with no warning\. Type \$name where these steps say \/name\.$/;
  for (const [tool, wanted] of [["codex", 1], ["both", 1], ["claude", 0], ["none", 0]]) {
    withDirs((source, target) => {
      const steps = install({ source, target, tool, log: quiet, claudeVersion: () => null }).nextSteps;
      assert.equal(steps.filter((l) => TRUST.test(l)).length, wanted, tool);
      assert.equal(steps.filter((l) => /Codex/.test(l)).length, wanted, `${tool}: only that line names Codex`);
    });
  }
});

test("the installer text makes no claim of a Codex text rewrite", () => {
  const text = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(text, /codexText|typedSkills|REWRITE_FILES|CODEX_SKILLS|CLAUDE_SKILLS =/);
  assert.doesNotMatch(text, /Codex copy|becomes \.agents\/skills|text rewrite|\$name of a typed/i);
});

test("--tool codex: the starter docs name the Codex guard files", () => {
  withDirs((source, target) => {
    install({ source, target, tool: "codex", log: quiet, claudeVersion: () => null });
    assert.match(readFileSync(join(target, "docs/agents/enforcement.md"), "utf8"), /\.codex\/hooks\/guard-git\.mjs \(Codex, after you trust it\)/);
    assert.match(readFileSync(join(target, "docs/agents/permissions.md"), "utf8"), /`\.codex\/hooks\/`, `\.codex\/hooks\.json`, `\.codex\/config\.toml`, `\.codex\/rules\/`/);
  });
});

// Check of PR 8: in a both install, the Edit tool of Claude Code could change the Codex guard files.
const CLAUDE_SETTINGS = readFileSync(join(REPO, "templates", "claude-settings.json"), "utf8");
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
