#!/usr/bin/env node
// install: copies this stack into a project repo.
//
// One file, two places. scripts/gen-assets.mjs copies this file to skills/setup/scripts/init.mjs.
//   Repo layout:  <root>/scripts/install.mjs. Skills in <root>/skills, hooks in <root>/hooks,
//                 templates in <root>/templates. --source <dir> names another root (tests use it).
//   Skill layout: <skillsDir>/setup/scripts/init.mjs, found by <skillsDir>/setup/assets/. Skills are
//                 the folders next to setup/, hooks in setup/assets/hooks, templates in
//                 setup/assets/templates. A skills installer (`npx skills add`) put the skills in
//                 place, maybe only some of them, so this layout copies no skill and installs only the
//                 project files. When the file is at <repo>/.agents/skills/setup/scripts/init.mjs
//                 (real paths), the target defaults to <repo>. From any other place, such as a
//                 user-level install in ~/.agents/skills, the target argument is required.
//
// One tree for every agent tool, the same tree that a skills installer makes:
//   skills/<name>/**           -> <target>/.agents/skills/<name>/** (repo layout only, every tool)
//   (built in)                 -> <target>/.claude/skills/<name>, a relative symlink to
//                                 ../../.agents/skills/<name> (tool claude or both)
//   hooks/*                    -> <target>/.claude/hooks/ (claude, both), <target>/.codex/hooks/ (codex, both)
//   templates/AGENTS.md, GLOSSARY.md -> <target>/
//   (built in)                 -> <target>/CLAUDE.md, a relative symlink to AGENTS.md (claude, both)
//   templates/adr/*            -> <target>/docs/adr/
//   templates/claude-settings.json -> <target>/.claude/settings.json (claude, both; never merged). Its
//                                 "env" sets GIT_EDITOR, GIT_SEQUENCE_EDITOR, GIT_MERGE_AUTOEDIT and
//                                 GIT_TERMINAL_PROMPT, so git does not wait for an editor or for its own login prompt.
//   templates/codex-hooks.json -> <target>/.codex/hooks.json (codex, both; never merged). Codex runs that
//                                 hook only after the user trusts it, so the next steps say so.
//   templates/githooks/*       -> <target>/.githooks/
//   (built in)                 -> <target>/.stack/check, docs/agents/enforcement.md, docs/agents/permissions.md (starter files)
//   (printed, never written)   -> the allow rules for Claude Code, to paste into .claude/settings.local.json
//
// --tool claude (the default), codex, both or none. none is for an agent tool with no guard adapter:
// the skills and the project files, and no .claude/ or .codex/ file. With both, the Claude Code deny
// rules in .claude/settings.json also name the .codex/ guard files. The installer never writes ~/.codex.
//
// After the copy, the installer runs `git config core.hooksPath .githooks` in the target.
// It does this only when the target is a git repo and core.hooksPath is not set.
// With core.hooksPath set, git no longer runs the hooks in .git/hooks. So when .git/hooks holds a
// hook that is not a .sample file, the installer names it and does not set core.hooksPath,
// unless the user passes --replace-git-hooks.
//
// Existing files are never overwritten. They are reported as skipped.
//
// --update overwrites the stack-owned files when their content differs: hooks/* in .claude/hooks/ and
// .codex/hooks/, templates/githooks/* in .githooks/ and, in repo layout, the skills in .agents/skills/.
// When <target>/skills-lock.json exists, a skills installer manages the skills, so the update leaves
// every skill file alone. Files that the user owns never change (AGENTS.md, GLOSSARY.md, CLAUDE.md,
// docs/adr/, docs/agents/, .stack/check, .claude/settings.json, .codex/hooks.json). A missing one is created, as a plain install does. Before any write, the update refuses the
// whole run when a file that it would overwrite is untracked, ignored, or has changes that git has not
// committed: the old text must be in git, so that `git diff` shows the change. It never overwrites a
// path that is not a regular file. It reports each file in a stack skill folder that the stack no
// longer ships, and deletes nothing.
//
// CLAUDE.md: one file for every agent tool. AGENTS.md is the file, and CLAUDE.md is a relative
// symlink to it (`ln -s AGENTS.md CLAUDE.md`). There is no templates/CLAUDE.md, because a symlink
// in templates/ would need special copy code. The installer makes the link itself:
//   - Nothing at CLAUDE.md: create the link. If the OS refuses symlinks, write a one-line file
//     `@AGENTS.md` instead (Claude Code follows that import) and say so.
//   - CLAUDE.md is already a link to AGENTS.md: skip.
//   - Anything else at CLAUDE.md (a file, another link, a dangling link): never touch it. Print
//     the steps to do by hand.
//   - AGENTS.md in the target is a symlink that leads outside the target, or that dangles: do not
//     make the link, because CLAUDE.md would lead outside too. Print the steps to do by hand.
// The link gets the same care as a copy: lstat, so a dangling link counts as present and is never
// replaced. symlinkSync never follows or replaces an existing path, and the fallback file uses flag wx.
//
// .claude/skills/<name>: Claude Code reads skills only from .claude/skills/, and an entry there can
// be a symlink to a folder elsewhere on disk (Claude Code skills docs). So for tool claude or both,
// each skill gets a relative link to ../../.agents/skills/<name>, the link that a skills installer
// makes too. Repo layout: already that link -> skip. A real folder (a copy from an older install,
// which names .claude/skills/ paths) or any other file or link -> never touched, a manual step.
// Skill layout: a link only where nothing is at .claude/skills/<name>. If the OS refuses the
// symlink, the installer copies the folder there and says so. checkDestinations() refuses a link
// whose folder leads out of the target.
//
// init: `install.mjs init [--yes] [<repo>]` installs, then asks the questions of scripts/wizard-lib.mjs (tracker,
// labels, checks, commit) and runs doctor. A repo that already has the stack gets --update. The target
// defaults to the current folder. `doctor [<repo>]` only reads: it checks that the guard blocks, the git
// hook is on, .stack/check runs and the tracker doc exists. The git guard lets an agent run `doctor` and
// blocks every other run of this file. scripts/wizard-lib.mjs holds both; the skill copy is wizard-lib.mjs next to init.mjs.
//
// Usage: node scripts/install.mjs [--tool claude|codex|both|none] [--dry-run] [--update] [--replace-git-hooks] [--write-permissions] <target-repo>
//        node .agents/skills/setup/scripts/init.mjs [the same options] [<target-repo>]
// Exit 0 done, 1 refused (not a git repo, the target is this repo, no target from outside a repo,
// an update over text that git does not hold), 2 usage or read error.

import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export class InstallRefusal extends Error {}
export class InstallUsageError extends Error {}

export const TOOLS = ["claude", "codex", "both", "none"];
// The command that a person runs from a project where a skills installer put the stack.
export const SKILL_COMMAND = "node .agents/skills/setup/scripts/init.mjs";
export const REPO_COMMAND = "node scripts/install.mjs";
// Claude Code reads .claude/skills/<name>. The link leads to the one written copy in .agents/skills/<name>.
const SKILLS_DIR = join(".agents", "skills");
const CLAUDE_SKILLS_DIR = join(".claude", "skills");
const skillLinkTo = (name) => `../../.agents/skills/${name}`;

function realOrSame(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** True when something is at p, including a dangling symlink (existsSync says false for those). */
function present(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === ".DS_Store") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** The layout of a stack repo: <root>/skills, <root>/hooks, <root>/templates. */
export function repoLayout(root) {
  const r = resolve(root);
  return { kind: "repo", root: r, skills: join(r, "skills"), hooks: join(r, "hooks"), templates: join(r, "templates"), command: REPO_COMMAND };
}

/**
 * The layout of an installed skills folder: <skillsDir>/setup/scripts/init.mjs. defaultTarget is the
 * repo when <skillsDir> is the skills folder of a git repo: <repo>/.agents/skills, or the folder of one
 * agent tool such as <repo>/.claude/skills. A skills CLI puts the real folders there when the user picks
 * only that tool. defaultTarget is null for any other place, such as a user-level install in
 * ~/.agents/skills, because the home folder is never a target that nobody named.
 */
export function skillLayout(skillsDir) {
  const dir = resolve(skillsDir);
  const repo = resolve(dir, "..", "..");
  let defaultTarget = null;
  const inToolFolder = basename(dir) === "skills" && basename(dirname(dir)).startsWith(".");
  if (inToolFolder && present(join(repo, ".git")) && realOrSame(repo) !== realOrSame(homedir())) defaultTarget = repo;
  const file = join(dir, "setup", "scripts", "init.mjs");
  return {
    kind: "skill",
    root: dirname(dir),
    skillsDir: dir,
    skills: dir,
    hooks: join(dir, "setup", "assets", "hooks"),
    templates: join(dir, "setup", "assets", "templates"),
    file,
    // The command as the user types it from the repo root. It names the folder that holds this file.
    command: defaultTarget ? `node ${relative(repo, file).split(sep).join("/")}` : SKILL_COMMAND,
    defaultTarget,
  };
}

/** The layout of the file at `file`: skill layout when ../assets/ has hooks or templates, else repo layout. */
export function layoutOf(file) {
  const scripts = dirname(resolve(file));
  const assets = join(scripts, "..", "assets");
  if (isDir(join(assets, "hooks")) || isDir(join(assets, "templates"))) return skillLayout(resolve(scripts, "..", ".."));
  return repoLayout(resolve(scripts, ".."));
}

const DEFAULT_LAYOUT = layoutOf(realOrSame(fileURLToPath(import.meta.url)));

/** The usage line for a layout. The "kept" hook message names --replace-git-hooks, so the usage line names it. */
export function usage(layout = DEFAULT_LAYOUT) {
  const tgt = layout.kind === "skill" ? "[<target-repo>]" : "<target-repo>";
  return [
    `Usage: ${layout.command} [--tool claude|codex|both|none] [--dry-run] [--update] [--replace-git-hooks] [--write-permissions] ${tgt}`,
    `       ${layout.command} init [--yes] [--tool ...] [--dry-run] [--update] [<repo>]   install, then ask a few questions (a person runs it)`,
    `       ${layout.command} doctor [<repo>]   read-only: print PASS or FAIL for each part of the setup`,
  ].join("\n");
}
export const USAGE = usage(DEFAULT_LAYOUT);

/**
 * Refuse before writing anything when a copy would land outside the target or cannot be made:
 * a symlinked folder that leads out of the target, or a file where a folder must go.
 */
function checkDestinations(items, tgt) {
  const realTgt = realpathSync(tgt);
  const bad = [];
  for (const it of items) {
    // CLAUDE.md is not checked here: it sits in the target root, so its folder is the target.
    const isSkillLink = it.kind === "link" && it.skill !== undefined;
    if (it.kind !== "copy" && it.kind !== "generate" && it.kind !== "update" && !isSkillLink) continue;
    let dir = dirname(it.dest);
    while (!present(dir)) dir = dirname(dir);
    const real = realpathSync(dir);
    if (real !== realTgt && !real.startsWith(realTgt + sep)) bad.push(`${relative(tgt, it.dest)} would be written through a symlink to ${real}, outside the target`);
    else if (!statSync(dir).isDirectory()) bad.push(`${relative(tgt, it.dest)} needs a folder, but ${relative(tgt, dir)} is a file`);
  }
  if (bad.length > 0) throw new InstallRefusal(`nothing was written. ${bad.join("; ")}. Fix: remove or move the symlink or file, then run the install again.`);
}

/**
 * The state that git gives each path: "untracked", "ignored" or "changes not committed". A clean,
 * tracked path gets none. git can name a whole folder (a path that ends with /), so a folder state
 * counts for each path in it.
 */
function gitStates(tgt, rels) {
  const r = git(tgt, ["status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=all", "--", ...rels]);
  if (r.status !== 0) return { error: (r.stderr || "git status failed").trim() };
  const found = [];
  const parts = r.stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const xy = e.slice(0, 2);
    found.push([e.slice(3), xy === "??" ? "untracked" : xy === "!!" ? "ignored" : "changes not committed"]);
    if (xy[0] === "R" || xy[0] === "C") i++;
  }
  const states = new Map();
  for (const rel of rels) {
    const hit = found.find(([p]) => p === rel || (p.endsWith("/") && rel.startsWith(p)));
    if (hit) states.set(rel, hit[1]);
  }
  return { states };
}

/** Refuse the update before any write when git does not hold the current text of a file that it would overwrite. */
function checkUpdates(items, tgt) {
  const ups = items.filter((i) => i.kind === "update");
  if (ups.length === 0) return;
  const rels = ups.map((i) => relative(tgt, i.dest).split(sep).join("/"));
  // git must see the target as the root of its repo. A fake .git folder inside another repo would give the state of the outer repo.
  const top = git(tgt, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || realOrSame(top.stdout.trim()) !== realOrSame(tgt)) {
    throw new InstallRefusal("nothing was written. git does not see a repo at the target, so the update cannot check that git holds the text of the files to update. Fix: run the update in the root of a git repo.");
  }
  const { error, states } = gitStates(tgt, rels);
  if (error) throw new InstallRefusal(`nothing was written. git cannot read the state of the files to update: ${error}. Fix: run the update in a git repo that git can read.`);
  const bad = rels.filter((r) => states.has(r)).map((r) => `${r} (${states.get(r)})`);
  if (bad.length > 0) {
    throw new InstallRefusal(`nothing was written. The update would overwrite files whose current text is not committed in git: ${bad.join(", ")}. Fix: commit or stash them, then run the update again.`);
  }
}

// Starter file for .stack/check. The git hook (templates/githooks/prepare-commit-msg) runs it
// before every commit. Exit 1 refuses the commit. Exit 0 allows it.
// Decision: the placeholder exits 0 and prints a warning. The hook itself allows a commit and
// warns when a repo has no check, so a placeholder that exits 1 would only block every commit
// until the user edits it. Exit 0 with a warning on each commit keeps the same policy and
// keeps the missing check visible.
export const STARTER_CHECK = `#!/bin/sh
# PLACEHOLDER. This file is not a real check yet.
# The git hook runs this file before every commit.
# If this file exits with a non-zero code, the commit is refused.
# This placeholder exits with 0, so it allows every commit.
# Replace the lines below with the fast checks of your project: lint, format and typecheck.
# Example: npm run lint
# Each commit waits for this file. Keep its run time to a few seconds.
# Run the tests in CI, not in this file.
# The agent cannot edit this file. You must edit it by hand.
# To refuse a staged file over a size cap, set a number and remove the leading #:
# node .agents/skills/setup/scripts/staged-size.mjs --max-tokens 2000

echo "warning: .stack/check is a placeholder. No real check ran for this commit." >&2
echo "Fix: edit .stack/check and put the fast checks of your project in it." >&2
exit 0
`;

const LAND_CHECK = ".agents/skills/land/scripts/land-check.mjs";

/**
 * The starter docs/agents/enforcement.md for a tool. Each row names only the fences that this install
 * puts in place: the guard of each agent tool, and the land check when the land skill is there.
 */
export function starterEnforcement(tool = "both", { land = true } = {}) {
  const guards = [];
  if (tool === "claude" || tool === "both") guards.push(".claude/hooks/guard-git.mjs (Claude Code)");
  if (tool === "codex" || tool === "both") guards.push(".codex/hooks/guard-git.mjs (Codex, after you trust it)");
  const held = (...more) => {
    const all = [...guards, ...more];
    return all.length > 0 ? all.join(", ") : "No fence yet (no guard hook for this agent tool)";
  };
  return `# Enforcement

Every rule in this project and what holds it. \`No fence yet\` means nothing enforces the rule. It is only an instruction.
The retro skill reads this list and adds a row for each rule that it changes.

| Rule | Written in | Held by | Changed |
| --- | --- | --- | --- |
| No plain force push | AGENTS.md rule 2 | ${held()} | install |
| Never skip checks | AGENTS.md rule 3 | ${held(".githooks/prepare-commit-msg")} | install |
| Never merge a prototype/ branch | AGENTS.md rule 5 | ${held(...(land ? [LAND_CHECK] : []))} | install |
| Every commit passes the project check | .githooks/prepare-commit-msg | .githooks/prepare-commit-msg, .stack/check (placeholder, no fence yet) | install |
`;
}
export const STARTER_ENFORCEMENT = starterEnforcement("both");

export const CLAUDE_LINK = "AGENTS.md";
export const CLAUDE_FALLBACK = "@AGENTS.md\n";

function inside(real, realTgt) {
  return real === realTgt || real.startsWith(realTgt + sep);
}

/**
 * Plan <target>/CLAUDE.md as a relative symlink to AGENTS.md. Returns one item, or null with a
 * note when there will be no AGENTS.md to link to. Never plans a write over something that exists.
 */
function claudeLinkItem(target, agentsComing, notes) {
  const dest = join(target, "CLAUDE.md");
  const agents = join(target, "AGENTS.md");
  if (present(dest)) {
    const st = lstatSync(dest);
    if (st.isSymbolicLink() && readlinkSync(dest) === CLAUDE_LINK) return { kind: "skip", dest, why: "already a link to AGENTS.md" };
    const what = st.isSymbolicLink() ? `a link to ${readlinkSync(dest)}` : "a file";
    return {
      kind: "manual",
      dest,
      why: `already exists as ${what}, not changed`,
      hint: [
        `CLAUDE.md already exists as ${what}, so it was not changed.`,
        "To give every agent tool one file, move any rules from CLAUDE.md into AGENTS.md.",
        "Then run this in the target: rm CLAUDE.md && ln -s AGENTS.md CLAUDE.md",
      ],
    };
  }
  if (present(agents) && lstatSync(agents).isSymbolicLink()) {
    let real = null;
    try {
      real = realpathSync(agents);
    } catch {}
    if (real === null || !inside(real, realpathSync(target))) {
      return {
        kind: "manual",
        dest,
        why: "not linked, because AGENTS.md is a symlink that leads outside the target",
        hint: [
          `CLAUDE.md was not linked. AGENTS.md is a symlink to ${readlinkSync(agents)}, which ${real === null ? "does not exist" : "is outside the target"}.`,
          "A link to it would lead outside the target too. Make AGENTS.md a real file, then run this in the target: ln -s AGENTS.md CLAUDE.md",
        ],
      };
    }
  }
  if (!present(agents) && !agentsComing) {
    notes.push("CLAUDE.md was not linked: the target has no AGENTS.md and the source has no templates/AGENTS.md");
    return null;
  }
  return { kind: "link", dest, linkTo: CLAUDE_LINK };
}

/** The skill folders in a skills folder, sorted. A name that starts with a dot is not a skill. */
function skillNames(dir, { needSkillFile = false } = {}) {
  if (!isDir(dir)) return [];
  return readdirSync(dir)
    .filter((n) => !n.startsWith(".") && isDir(join(dir, n)) && (!needSkillFile || existsSync(join(dir, n, "SKILL.md"))))
    .sort();
}

/**
 * Plan <target>/.claude/skills/<name> as a relative symlink to ../../.agents/skills/<name>, one item per
 * skill. fromStack: the installer copies these skills, so an old copy or a foreign file at the link
 * path is a manual step. Otherwise a skills installer put the skills there, and whatever is at the link
 * path is left as it is.
 */
function skillLinkItems(target, names, fromStack, command) {
  const items = [];
  const legacy = [];
  for (const name of names) {
    const dest = join(target, CLAUDE_SKILLS_DIR, name);
    const linkTo = skillLinkTo(name);
    if (!present(dest)) {
      items.push({ kind: "link", skill: name, dest, linkTo, copyFrom: join(target, SKILLS_DIR, name) });
      continue;
    }
    const st = lstatSync(dest);
    const rel = `.claude/skills/${name}`;
    if (st.isSymbolicLink() && resolve(dirname(dest), readlinkSync(dest)) === join(target, SKILLS_DIR, name)) {
      items.push({ kind: "skip", skill: name, dest, why: `already a link to ${linkTo}` });
    } else if (!fromStack) {
      items.push({ kind: "skip", skill: name, dest, why: "already exists, not changed" });
    } else if (st.isDirectory()) {
      const item = { kind: "manual", skill: name, dest, why: "a folder from an older install, not changed" };
      legacy.push(item);
      items.push(item);
    } else {
      const what = st.isSymbolicLink() ? `a link to ${readlinkSync(dest)}` : "a file";
      items.push({
        kind: "manual",
        skill: name,
        dest,
        why: `already exists as ${what}, not changed`,
        hint: [`${rel} already exists as ${what}, so it was not changed. Claude Code reads that entry, not the stack skill in .agents/skills/${name}/.`, `To use the stack skill, move ${rel} away, then run this in the target: ln -s ${linkTo} ${rel}`],
      });
    }
  }
  if (legacy.length > 0) {
    const rels = legacy.map((i) => `.claude/skills/${i.skill}`);
    legacy[0].hint = [
      `These folders are copies from an older install of the stack: ${rels.join(", ")}. They name .claude/skills/ paths, so they were not changed.`,
      `Fix: delete them, then run the install again. In the target: rm -rf ${rels.join(" ")}. Then: ${command}`,
    ];
  }
  return items;
}

/** The command to run the install again: the target is required in repo layout and the default in skill layout. */
const againCommand = (layout) => (layout.kind === "repo" ? `${layout.command} <target-repo>` : layout.command);

const SKILL_LAYOUT_NOTE = "This installer runs from an installed skill folder, so it copies no skill. It installs only the project files.";
const LOCK_NOTE = "skills-lock.json is in the target, so the skills CLI manages the skills. This update did not change them. To update them, run: npx skills update";

/**
 * Build the plan. Returns { items, notes, stale }. Does not write.
 * from: a layout, or the root folder of a stack repo. update: plan --update.
 */
export function plan(from, target, tool = "claude", { update = false } = {}) {
  const layout = typeof from === "string" ? repoLayout(from) : from;
  const items = [];
  const notes = [];
  const stale = [];
  const claude = tool === "claude" || tool === "both";
  const codex = tool === "codex" || tool === "both";
  const label = (p) => relative(layout.root, p).split(sep).join("/");
  const addTree = (srcDir, destDir, owned) => {
    if (!isDir(srcDir)) {
      notes.push(`nothing to copy: ${label(srcDir)}/ is missing in the source`);
      return;
    }
    for (const f of walk(srcDir)) items.push({ kind: "copy", src: f, dest: join(destDir, relative(srcDir, f)), owned });
  };
  const addFile = (src, destRel) => {
    if (!existsSync(src)) {
      notes.push(`nothing to copy: ${label(src)} is missing in the source`);
      return;
    }
    items.push({ kind: "copy", src, dest: join(target, destRel) });
  };

  const lock = present(join(target, "skills-lock.json"));
  const copySkills = layout.kind === "repo" && !(update && lock);
  let stackSkills = [];
  if (layout.kind === "skill") notes.push(SKILL_LAYOUT_NOTE);
  if (update && lock) notes.push(LOCK_NOTE);
  if (copySkills) {
    stackSkills = skillNames(layout.skills);
    addTree(layout.skills, join(target, SKILLS_DIR), true);
  }
  if (claude) addTree(layout.hooks, join(target, ".claude", "hooks"), true);
  if (codex) addTree(layout.hooks, join(target, ".codex", "hooks"), true);
  for (const f of ["AGENTS.md", "GLOSSARY.md"]) addFile(join(layout.templates, f), f);
  const link = claude ? claudeLinkItem(target, existsSync(join(layout.templates, "AGENTS.md")), notes) : null;
  if (link) items.push(link);
  if (claude) {
    const names = copySkills ? stackSkills : skillNames(join(target, SKILLS_DIR), { needSkillFile: true });
    items.push(...skillLinkItems(target, names, copySkills, againCommand(layout)));
  }
  addTree(join(layout.templates, "adr"), join(target, "docs", "adr"), false);
  addTree(join(layout.templates, "githooks"), join(target, ".githooks"), true);

  const land = existsSync(join(target, LAND_CHECK)) || (copySkills && existsSync(join(layout.skills, "land", "scripts", "land-check.mjs")));
  items.push({ kind: "generate", content: STARTER_CHECK, mode: 0o755, dest: join(target, ".stack", "check") });
  items.push({ kind: "generate", content: starterEnforcement(tool, { land }), mode: 0o644, dest: join(target, "docs", "agents", "enforcement.md") });
  items.push({ kind: "generate", content: STARTER_PERMISSIONS, mode: 0o644, dest: join(target, "docs", "agents", "permissions.md") });

  const settingsSrc = join(layout.templates, "claude-settings.json");
  if (claude && existsSync(settingsSrc)) items.push({ kind: "settings", src: settingsSrc, dest: join(target, ".claude", "settings.json"), merge: '"env", "hooks" and "permissions"', content: codex ? claudeSettingsText(readFileSync(settingsSrc, "utf8")) : undefined });
  else if (claude) notes.push(`nothing to copy: ${label(settingsSrc)} is missing in the source`);
  // Codex: the git guard hook. Codex runs it only after the user trusts it in /hooks.
  const codexHooksSrc = join(layout.templates, "codex-hooks.json");
  if (codex && existsSync(codexHooksSrc)) items.push({ kind: "settings", src: codexHooksSrc, dest: join(target, ".codex", "hooks.json"), merge: '"hooks"' });
  else if (codex) notes.push(`nothing to copy: ${label(codexHooksSrc)} is missing in the source`);

  for (const it of items) {
    if (it.kind === "settings") it.kind = present(it.dest) ? "manual" : "copy";
    else if ((it.kind === "copy" || it.kind === "generate") && present(it.dest)) {
      if (!(update && it.owned)) it.kind = "skip";
      else if (!lstatSync(it.dest).isFile()) Object.assign(it, { kind: "manual", why: "not a regular file, not updated" });
      else if (readFileSync(it.dest).equals(readFileSync(it.src))) Object.assign(it, { kind: "skip", why: "already current" });
      else it.kind = "update";
    }
  }

  // Files in a stack skill folder of the target that the source no longer has. Reported, never deleted.
  if (update && copySkills) {
    for (const name of stackSkills) {
      const have = join(target, SKILLS_DIR, name);
      if (!isDir(have)) continue;
      const ships = new Set(walk(join(layout.skills, name)).map((f) => relative(join(layout.skills, name), f)));
      for (const f of walk(have)) if (!ships.has(relative(have, f))) stale.push(f);
    }
  }
  return { items, notes, stale };
}

function git(tgt, args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_") && !k.startsWith("GIT_CONFIG_")) delete env[k];
  return spawnSync("git", ["-C", tgt, ...args], { encoding: "utf8", env });
}

/** Names of the hooks in .git/hooks that git runs today. A .sample file is not a hook. */
function projectHooks(tgt) {
  const r = git(tgt, ["rev-parse", "--git-path", "hooks"]);
  if (r.status !== 0) return [];
  const dir = resolve(tgt, r.stdout.trim());
  try {
    return readdirSync(dir).filter((name) => !name.endsWith(".sample") && statSync(join(dir, name)).isFile()).sort();
  } catch {
    return [];
  }
}

/**
 * Turn on the copied git hooks: git config core.hooksPath .githooks, in the target only.
 * Returns { state, lines }. state is one of: set, would-set, already, other, kept, worktree, no-git.
 * kept: .git/hooks has hooks of the project and replaceGitHooks is false, so nothing changed.
 * worktree: the target is a linked worktree. Its config is the config of the main repo, so nothing changed.
 * A dry run changes nothing.
 */
function enableHooksPath(tgt, dryRun, replaceGitHooks = false) {
  const cmd = "git config core.hooksPath .githooks";
  const top = git(tgt, ["rev-parse", "--show-toplevel"]);
  let isRepo = false;
  try {
    isRepo = top.status === 0 && realpathSync(top.stdout.trim()) === realpathSync(tgt);
  } catch {}
  if (!isRepo) {
    return { state: "no-git", lines: ["git does not see a repo at the target, so core.hooksPath was not set.", `After you run git init, run this in the target: ${cmd}`] };
  }
  const cur = git(tgt, ["config", "--get", "core.hooksPath"]);
  const value = cur.status === 0 ? cur.stdout.trim() : "";
  if (value === ".githooks") return { state: "already", lines: ["core.hooksPath is already .githooks. Nothing changed."] };
  if (cur.status === 0) {
    return { state: "other", lines: [`core.hooksPath is already set to "${value}", so it was not changed.`, `The copied hooks will not run until you decide. To use them, run this in the target: ${cmd}`] };
  }
  if (cur.status !== 1) return { state: "no-git", lines: [`git could not read core.hooksPath: ${cur.stderr.trim()}`, `Run this in the target by hand: ${cmd}`] };
  const dirs = git(tgt, ["rev-parse", "--git-dir", "--git-common-dir"]).stdout.trim().split("\n");
  if (dirs.length === 2 && resolve(tgt, dirs[0]) !== resolve(tgt, dirs[1])) {
    return {
      state: "worktree",
      lines: [
        "The target is a linked worktree, so core.hooksPath was not set. In a worktree, git config changes the main repo and every other worktree.",
        `Fix: run the install in the main checkout. Or, after the installed files reach the main checkout, run this there: ${cmd}`,
      ],
    };
  }
  const own = projectHooks(tgt);
  if (own.length > 0 && !replaceGitHooks) {
    return {
      state: "kept",
      lines: [
        `.git/hooks has hooks of the project: ${own.join(", ")}. core.hooksPath was not set, so these hooks still run.`,
        `The copied hooks in .githooks/ do not run yet. With core.hooksPath set, git stops running ${own.join(", ")}.`,
        "To keep them, copy them into .githooks/ first. Then run the install again with --replace-git-hooks.",
      ],
    };
  }
  const lost = own.length > 0 ? [`These hooks in .git/hooks stop running now: ${own.join(", ")}.`] : [];
  if (dryRun) return { state: "would-set", lines: [`would run  ${cmd}`, ...lost] };
  const set = git(tgt, ["config", "core.hooksPath", ".githooks"]);
  if (set.status !== 0) return { state: "no-git", lines: [`git config failed: ${set.stderr.trim()}`, `Run this in the target by hand: ${cmd}`] };
  return { state: "set", lines: [`ran  ${cmd}`, ...lost] };
}

// The text that marks the starter .stack/check and the line to replace in the AGENTS.md template.
export const CHECK_PLACEHOLDER_MARK = "# PLACEHOLDER.";
export const AGENTS_PLACEHOLDER_MARK = "Replace this line.";
// A file at the target root that shows that the repo has code with a check command to run.
const MANIFESTS = ["package.json", "pyproject.toml", "setup.py", "Cargo.toml", "go.mod", "Gemfile", "composer.json", "pom.xml", "build.gradle", "build.gradle.kts", "deno.json", "Makefile"];

function fileHas(p, text) {
  try {
    return readFileSync(p, "utf8").includes(text);
  } catch {
    return false;
  }
}

/**
 * The steps that a person must do after the install, before the first /build. Returns the lines to print.
 * /build makes each task branch from the default branch of origin (origin/HEAD, else origin/main, else
 * origin/master), so the stack must be there first (run 1: the first build ran with no AGENTS.md, no hook
 * and no .stack/check). /setup comes before the commit, so its file goes into the same commit.
 */
export function nextSteps(tgt, { checkIsPlaceholder = false, agentsHasPlaceholder = false, hooksOff = false, codex = false } = {}) {
  const lines = ["Next steps, before the first /build:"];
  let n = 0;
  const step = (text) => lines.push(`${++n}. ${text}`);
  if (agentsHasPlaceholder) step("Fill in the Project line and the check commands in AGENTS.md.");
  // hooksOff: the installer did not set core.hooksPath (kept, worktree, other, no-git), so the copied hook is off.
  if (hooksOff) step("Turn on the copied git hooks, as the core.hooksPath lines above say. Until then, no commit runs .stack/check.");
  if (checkIsPlaceholder) {
    if (MANIFESTS.some((m) => existsSync(join(tgt, m)))) {
      step("Put the fast checks of this repo in .stack/check, for example npm run lint. The agent cannot edit that file. Until you do, no commit runs a check. Run the tests in CI.");
    } else {
      step("This repo has no check command yet, so no commit runs a check. That includes the commits of the first ticket. When a ticket adds a lint or typecheck command, put it in .stack/check. The agent cannot edit that file. Run the tests in CI.");
    }
  }
  if (!existsSync(join(tgt, "docs", "agents", "tracker.md"))) step("Type /setup once to choose the issue tracker. It writes docs/agents/tracker.md, which goes into the commit of the next step.");
  if (git(tgt, ["remote", "get-url", "origin"]).status === 0) {
    step("Commit the new files and push them to the default branch of origin. /build makes each task branch from that branch, so the stack must be there first.");
  } else {
    step("This repo has no origin remote. /build makes each task branch from the default branch of origin. Add a remote, then commit the new files and push them to that branch.");
  }
  // The guard checks only the git commands of the agent. A push by a person, or by a Codex session with an untrusted hook, has no other fence.
  step("Turn on branch protection for the default branch in the settings of the git host. The git guard checks only the agent, not a person or a tool with no guard. The stack does not set it.");
  // Codex skips an untrusted project hook, and `codex exec` says nothing about it (Codex CLI 0.172.0).
  if (codex) step('In Codex, trust this project, then trust the hook "sstack git guard" in /hooks. Until then, Codex skips the guard with no warning. Type $name where these steps say /name.');
  step("Then type /start and say what you want done. If the start skill is not installed, type the command of a skill that you have.");
  return lines;
}

// Permissions. The installer PRINTS the allow list and writes it to docs/agents/permissions.md.
// By default it writes no rule into a settings file. With --write-permissions, or a yes to the
// question of `init`, it adds the rules to the settings of Claude Code: the rules that are the same on
// each machine go to .claude/settings.json, and the rules with a path of this machine go to
// .claude/settings.local.json (see writeAllowRules).
// In e2e runs 1 and 2 an unattended /build stopped at each command that needed approval, and no
// file named the commands that the stack runs. A factory run with no allow list cannot work.
// Each entry: [Claude Code rule, the same thing in plain words for other agent tools].
// A skill names its script from the skill root, so an agent can run it in four forms: through
// .agents/skills/, through the Claude Code link .claude/skills/, or with the absolute path of either.
// A rule matches the command text, so each form needs a rule. permissionRules adds the absolute forms.
export const ALLOW_RULES = [
  ["Bash(git:*)", "`git`. In Claude Code the git guard hook still checks each git command."],
  [
    "Bash(node .agents/skills/*)",
    "`node .agents/skills/<skill>/scripts/<script>.mjs`: the lints and checks of the stack. An agent can also run the same script through the Claude Code link, `node .claude/skills/<skill>/scripts/<script>.mjs`, or with the absolute path of either folder. A rule matches the text of the command, so allow each form that your agent tool uses.",
  ],
  ["Bash(node .claude/skills/*)", null],
  ["Bash(./.stack/check)", "`./.stack/check`: the project check, the same file that the commit hook runs."],
  // `gh pr merge` is here only for `gh pr merge <n> --disable-auto`. The git guard blocks every other merge form (tests/hooks/git-policy.test.mjs).
  ["Bash(gh --version)", "`gh --version`, `gh auth status`, `gh repo view`, `gh issue view|list|create|edit|comment|close`, `gh label list|create`, `gh pr list|view|diff|create|checks|edit|comment|close|ready`, `gh pr merge <n> --disable-auto`, `gh run view|rerun`: read, create, label, comment, close or rerun, for /setup, /tickets, /triage, /build and the land skill. The git guard blocks every other `gh pr merge` form."],
  ["Bash(gh auth status)", null],
  ["Bash(gh repo view:*)", null],
  ["Bash(gh issue view:*)", null],
  ["Bash(gh issue list:*)", null],
  ["Bash(gh issue create:*)", null],
  ["Bash(gh issue edit:*)", null],
  ["Bash(gh issue comment:*)", null],
  ["Bash(gh issue close:*)", null],
  ["Bash(gh label list:*)", null],
  ["Bash(gh label create:*)", null],
  ["Bash(gh pr list:*)", null],
  ["Bash(gh pr view:*)", null],
  ["Bash(gh pr diff:*)", null],
  ["Bash(gh pr create:*)", null],
  ["Bash(gh pr checks:*)", null],
  ["Bash(gh pr edit:*)", null],
  ["Bash(gh pr comment:*)", null],
  ["Bash(gh pr close:*)", null],
  ["Bash(gh pr merge:*)", null],
  ["Bash(gh pr ready:*)", null],
  ["Bash(gh run view:*)", null],
  ["Bash(gh run rerun:*)", null],
  ["Bash(glab --version)", "`glab --version`: /setup looks for the GitLab tool."],
  ["Edit(/.scratch/**)", "Write `.scratch/`: local specs, tickets and their status."],
  ["Edit(/docs/agents/**)", "Write `docs/agents/`: the tracker doc and the enforcement list."],
  ["Edit(/GLOSSARY.md)", "Write `GLOSSARY.md`."],
  ["Edit(/docs/adr/**)", "Write `docs/adr/`: decision records."],
];
// Rules that the list must never hold. Each one lets the agent run a command that the git guard
// cannot read (`node -e`, `npm exec`, `gh pr merge --admin`, `gh api`), or write any file.
export const NEVER_ALLOW = ["Bash(node:*)", "Bash(npm:*)", "Bash(npx:*)", "Bash(gh:*)", "Bash(cd:*)", "Bash(cp:*)", "Bash(mv:*)", "Bash(rm:*)", "Bash(sh:*)", "Bash(bash:*)", "Bash(python3:*)"];
// The Codex guard files. With --tool both, the Claude Code deny rules name them too, so the Edit tool cannot change them.
const CODEX_GUARD_PATHS = [".codex/hooks/**", ".codex/hooks.json", ".codex/config.toml", ".codex/rules/**"];

/** The Claude settings template with deny rules for the Codex guard files added. */
export function claudeSettingsText(text) {
  const settings = JSON.parse(text);
  const deny = [...(settings.permissions?.deny ?? []), ...CODEX_GUARD_PATHS.map((g) => `Edit(/${g})`)];
  settings.permissions = { ...settings.permissions, deny };
  return `${JSON.stringify(settings, null, 2)}\n`;
}
export const TEMP_FOLDER = "sstack";

/**
 * The rules for this machine: the static list, the absolute forms of the skill script rules for the
 * target, and the temp folder of the /start note and the diagnose notebook. No rule names a folder
 * next to the repo, because no skill writes there. The settings template already denies edits to
 * the guard files in each checkout. Returns { allow }.
 */
export function permissionRules(tgt, tmp = tmpdir()) {
  const allow = ALLOW_RULES.map(([rule]) => rule);
  for (const t of new Set([resolve(tgt), realOrSame(resolve(tgt))])) {
    for (const dir of [SKILLS_DIR, CLAUDE_SKILLS_DIR]) allow.push(`Bash(node ${join(t, dir)}/*)`);
  }
  allow.push("Bash(echo $TMPDIR)");
  for (const t of new Set([tmp, realOrSame(tmp)])) allow.push(`Edit(/${join(t, TEMP_FOLDER)}/**)`);
  return { allow };
}

export const STARTER_PERMISSIONS = `# Permissions

The stack runs the commands below and writes the files below. If your agent tool asks before each command, allow these. If not, an unattended run stops at each one, and the first /build stops many times.

With \`--tool claude\` or \`--tool both\`, the installer printed the same list in the syntax of Claude Code. You decide what to allow. By default the installer writes no allow rule into a settings file. With \`--write-permissions\`, or a yes to the question of \`init\`, it adds the rules to \`.claude/settings.json\`. Commit that file, so each checkout of a factory run gets the rules. The rules that hold a path of your machine go to \`.claude/settings.local.json\`, which git ignores in your clone.

## Commands

${ALLOW_RULES.filter(([r, plain]) => plain && r.startsWith("Bash(")).map(([, plain]) => `- ${plain}`).join("\n")}
- The test command of this project, for example \`npm test\`.
- \`echo $TMPDIR\`, to find the temp folder.

## Files and folders

${ALLOW_RULES.filter(([r, plain]) => plain && r.startsWith("Edit(")).map(([, plain]) => `- ${plain}`).join("\n")}
- Write \`$TMPDIR/${TEMP_FOLDER}/\`: the /start note and the diagnose notebook.

## Git variables

The Claude Code settings file of the stack sets these variables. With them, git does not wait for an editor or for its own login prompt. If you use another agent tool, set them in its environment.

- \`GIT_EDITOR=true\`
- \`GIT_SEQUENCE_EDITOR=false\`
- \`GIT_MERGE_AUTOEDIT=no\`
- \`GIT_TERMINAL_PROMPT=0\`

## Never allow

- \`node\`, \`npm\`, \`npx\`, \`sh\`, \`bash\` or \`python3\` with any argument. They run code that the git guard cannot read.
- \`gh\` with any argument. \`gh pr merge --admin\` and \`gh api\` skip the merge gate.
- \`cd\`, \`cp\`, \`mv\` or \`rm\` with any argument.
- Edits to \`.stack/\`, \`.githooks/\`, \`.claude/hooks/\`, \`.claude/settings*.json\`, \`.codex/hooks/\`, \`.codex/hooks.json\`, \`.codex/config.toml\`, \`.codex/rules/\`, \`.agents/skills/setup/assets/\` and \`.agents/skills/setup/scripts/\`, in every checkout of the repo. The last two hold the copy of the guard that an update installs.
`;

// Codex: print only (owner ruling). The installer writes no .codex/config.toml and no .codex/rules.
export const CODEX_PERMISSION_LINES = [
  "Permissions for Codex. The installer wrote no .codex/config.toml and no .codex/rules/ file. You decide.",
  "docs/agents/permissions.md lists the commands that the stack runs and the files that it writes.",
];
// Tool none: no agent tool file at all.
export const NONE_PERMISSION_LINES = [
  "Permissions. The installer wrote no permission file for your agent tool. You decide.",
  "docs/agents/permissions.md lists the commands that the stack runs and the files that it writes.",
];

export const LOCAL_SETTINGS = join(".claude", "settings.local.json");
export const SHARED_SETTINGS = join(".claude", "settings.json");

/** Add rules to the "permissions.allow" list of one settings file. Every other key stays. Returns { file, added, total }. */
function mergeAllow(tgt, rel, rules, dryRun) {
  const file = join(tgt, rel);
  const fix = `Fix: correct the file, or remove it, then run the installer again with --write-permissions.`;
  let settings = {};
  if (existsSync(file)) {
    try {
      settings = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new InstallRefusal(`${rel} is not valid JSON (${e.message}). ${fix}`);
    }
    if (settings === null || typeof settings !== "object" || Array.isArray(settings)) throw new InstallRefusal(`${rel} is not a JSON object. ${fix}`);
  }
  const perms = settings.permissions;
  if (perms !== undefined && (perms === null || typeof perms !== "object" || Array.isArray(perms))) throw new InstallRefusal(`"permissions" in ${rel} is not an object. ${fix}`);
  const had = perms?.allow;
  if (had !== undefined && !(Array.isArray(had) && had.every((r) => typeof r === "string"))) throw new InstallRefusal(`"permissions.allow" in ${rel} is not a list of rules. ${fix}`);
  const allow = [...(had ?? [])];
  let added = 0;
  for (const rule of rules) {
    if (NEVER_ALLOW.includes(rule) || allow.includes(rule)) continue;
    allow.push(rule);
    added++;
  }
  return { file, rel, added, total: allow.length, text: `${JSON.stringify({ ...settings, permissions: { ...perms, allow } }, null, 2)}\n` };
}

/** Make git ignore the local settings file in this clone, with a line in <git common dir>/info/exclude. Nothing is committed. */
function excludeLocalSettings(tgt) {
  const common = git(tgt, ["rev-parse", "--git-common-dir"]);
  if (common.status !== 0) return false;
  const file = join(resolve(tgt, common.stdout.trim()), "info", "exclude");
  const line = LOCAL_SETTINGS.split(sep).join("/");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (text.split("\n").some((l) => l.trim() === line || l.trim() === `/${line}`)) return true;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`);
  return true;
}

/**
 * Add the allow rules of the stack to the settings of Claude Code in the target.
 *   .claude/settings.json        the rules that are the same on each machine. The file is in git, so each
 *                                worktree of a factory run and each clone gets them.
 *   .claude/settings.local.json  the rules that hold a path of this machine. Git ignores the file in this
 *                                clone (info/exclude), so the checkout stays clean for /build.
 * Existing rules and every other key stay. A rule of NEVER_ALLOW is never added. A file that is not a
 * JSON object is refused, and then no file is changed. Returns { shared, local, added }. With dryRun, nothing is written.
 */
export function writeAllowRules(tgt, { tmp = tmpdir(), dryRun = false } = {}) {
  const portable = [...ALLOW_RULES.map(([rule]) => rule), "Bash(echo $TMPDIR)"];
  const machine = permissionRules(tgt, tmp).allow.filter((r) => !portable.includes(r));
  const shared = mergeAllow(tgt, SHARED_SETTINGS, portable, dryRun);
  const local = mergeAllow(tgt, LOCAL_SETTINGS, machine, dryRun);
  if (!dryRun) {
    for (const f of [shared, local]) {
      if (f.added === 0) continue;
      mkdirSync(dirname(f.file), { recursive: true });
      writeFileSync(f.file, f.text);
    }
    if (existsSync(local.file)) excludeLocalSettings(tgt);
  }
  const strip = ({ file, rel, added, total }) => ({ file, rel, added, total });
  return { shared: strip(shared), local: strip(local), added: shared.added + local.added };
}

/** The lines that say what writeAllowRules did. */
export function writtenPermissionLines(res, dryRun = false) {
  const verb = dryRun ? "The installer would add" : "The installer added";
  return [
    `Permissions for Claude Code. ${verb} ${res.shared.added} allow rule(s) to ${res.shared.rel} and ${res.local.added} to ${res.local.rel}.`,
    `${res.shared.rel} is in git: commit it, so each worktree of a factory run gets the rules. ${res.local.rel} is for your machine, and git ignores it in this clone.`,
    "Add one rule for the test command of the project, for example Bash(npm test:*). docs/agents/permissions.md has the same list for other agent tools.",
  ];
}

/** The lines to print: where to paste the rules, why, and the rules as JSON. */
export function permissionLines(tgt, tmp = tmpdir()) {
  const { allow } = permissionRules(tgt, tmp);
  return [
    "Permissions for Claude Code. The installer wrote no allow rule into a settings file. You decide.",
    "Paste these rules into the \"permissions\" of .claude/settings.local.json. Without them, the first /build stops for permission many times.",
    "Add one rule for the test command of the project, for example Bash(npm test:*). docs/agents/permissions.md has the same list for other agent tools.",
    ...JSON.stringify({ allow }, null, 2).split("\n").map((l) => `    ${l}`),
    "To let the installer add these rules, run it again with --write-permissions.",
  ];
}


export const MIN_CLAUDE_VERSION = "2.1.295";

/** Returns the version text of the claude binary, or null when there is no binary or no output. */
export function lookupClaudeVersion() {
  try {
    const r = spawnSync("claude", ["--version"], { encoding: "utf8", timeout: 5000 });
    if (r.error || r.status !== 0) return null;
    return r.stdout;
  } catch {
    return null;
  }
}

/** True when text holds a version that is older than min. Text that holds no version is never old. */
export function isOlderVersion(text, min = MIN_CLAUDE_VERSION) {
  const m = String(text ?? "").match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const have = m.slice(1, 4).map(Number);
  const want = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i] !== want[i]) return have[i] < want[i];
  }
  return false;
}

/** Overwrite a regular file with the bytes of src. O_NOFOLLOW: never write through a symlink that appeared after the plan. */
function overwrite(src, dest) {
  const data = readFileSync(src);
  const fd = openSync(dest, constants.O_WRONLY | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0));
  try {
    writeSync(fd, data, 0, data.length, 0);
    fchmodSync(fd, statSync(src).mode & 0o777);
  } finally {
    closeSync(fd);
  }
}

/** Copy the regular files of a skill folder to dest, a new folder. Used when the OS refuses the symlink. */
function copySkillFolder(from, dest) {
  mkdirSync(dest);
  for (const f of walk(from)) {
    const d = join(dest, relative(from, f));
    mkdirSync(dirname(d), { recursive: true });
    copyFileSync(f, d, constants.COPYFILE_EXCL);
    chmodSync(d, statSync(f).mode & 0o777);
  }
}

/**
 * source: the root of a stack repo (repo layout). layout: a layout from repoLayout, skillLayout or
 * layoutOf; it wins over source. With neither, the layout of this file. update: --update.
 * symlink is the function that makes each link. Tests pass one that throws, to act as an OS that
 * refuses symlinks. claudeVersion returns the output of `claude --version` or null. Tests pass a
 * fake, so no real binary runs.
 */
export function install({ source, layout, target, tool = "claude", dryRun = false, update = false, replaceGitHooks = false, writePermissions = false, log = console.log, symlink = symlinkSync, claudeVersion = lookupClaudeVersion }) {
  const lay = layout ?? (source !== undefined ? repoLayout(source) : DEFAULT_LAYOUT);
  if (!TOOLS.includes(tool)) throw new InstallUsageError(`unknown tool "${tool}". Fix: use claude, codex, both or none.`);
  let tgtArg = target;
  if (!tgtArg && lay.kind === "skill") {
    if (!lay.defaultTarget) {
      throw new InstallRefusal(
        `no target repo was named, and this installer is not in the skills folder of a repo, so it cannot tell which repo to set up. Fix: name the target repo: node ${lay.file} <target-repo>.`,
      );
    }
    tgtArg = lay.defaultTarget;
  }
  if (!tgtArg) throw new InstallUsageError("the target repo is missing. Fix: name the target repo as the last argument.");
  const tgt = resolve(tgtArg);
  if (!isDir(tgt)) throw new InstallUsageError(`target ${tgt} is not a directory. Fix: name the root folder of a git repo.`);
  if (realpathSync(tgt) === realOrSame(lay.root)) {
    throw new InstallRefusal(`target is this repo itself (${tgt}). Fix: pick a project repo.`);
  }
  if (!existsSync(join(tgt, ".git"))) {
    throw new InstallRefusal(`target ${tgt} is not a git repo (no .git). Fix: run \`git init\` there first, or pick the repo root.`);
  }

  const { items, notes, stale } = plan(lay, tgt, tool, { update });
  checkDestinations(items, tgt);
  checkUpdates(items, tgt);
  const counts = { copy: 0, generate: 0, link: 0, update: 0, skip: 0, manual: 0 };
  const fallbacks = [];
  for (const it of items) {
    counts[it.kind]++;
    const rel = relative(tgt, it.dest);
    if (it.kind === "skip") log(`skip    ${rel} (${it.why ?? "already exists, not overwritten"})`);
    else if (it.kind === "manual") log(`manual  ${rel} (${it.why ?? "already exists, not merged"})`);
    else if (it.kind === "update") {
      log(`${dryRun ? "would update" : "update"}  ${rel}`);
      if (!dryRun) overwrite(it.src, it.dest);
    } else if (it.kind === "link" && it.skill !== undefined) {
      if (dryRun) log(`would link  ${rel} -> ${it.linkTo}`);
      else {
        mkdirSync(dirname(it.dest), { recursive: true });
        try {
          symlink(it.linkTo, it.dest, "dir");
          log(`link  ${rel} -> ${it.linkTo}`);
        } catch (e) {
          if (e.code === "EEXIST") throw e;
          copySkillFolder(it.copyFrom, it.dest);
          it.fallback = true;
          fallbacks.push(rel);
          log(`copy  ${rel}/ (a copy of .agents/skills/${it.skill}/, because the OS refused the symlink: ${e.code ?? e.message})`);
        }
      }
    } else if (it.kind === "link") {
      if (dryRun) log(`would link  ${rel} -> ${it.linkTo}`);
      else {
        try {
          symlink(it.linkTo, it.dest, "file");
          log(`link  ${rel} -> ${it.linkTo}`);
        } catch (e) {
          writeFileSync(it.dest, CLAUDE_FALLBACK, { flag: "wx", mode: 0o644 });
          it.fallback = true;
          log(`create  ${rel} (one line, @AGENTS.md, because the OS refused the symlink: ${e.code ?? e.message})`);
          it.hint = [
            `The OS refused a symlink, so ${rel} is a one-line file that imports AGENTS.md. Claude Code follows that import.`,
            "If your OS allows symlinks later, run this in the target: rm CLAUDE.md && ln -s AGENTS.md CLAUDE.md",
          ];
        }
      }
    } else if (it.kind === "generate") {
      log(`${dryRun ? "would create" : "create"}  ${rel} (starter file)`);
      if (!dryRun) {
        mkdirSync(dirname(it.dest), { recursive: true });
        writeFileSync(it.dest, it.content, { flag: "wx", mode: it.mode });
        chmodSync(it.dest, it.mode);
      }
    } else {
      log(`${dryRun ? "would copy" : "copy"}  ${rel}`);
      if (!dryRun) {
        mkdirSync(dirname(it.dest), { recursive: true });
        if (it.content !== undefined) writeFileSync(it.dest, it.content, { flag: "wx" });
        else copyFileSync(it.src, it.dest, constants.COPYFILE_EXCL);
        chmodSync(it.dest, statSync(it.src).mode & 0o777);
      }
    }
  }
  for (const f of stale) log(`stale   ${relative(tgt, f)} (the stack no longer ships it. Delete it if you did not add it.)`);
  for (const n of notes) log(`note    ${n}`);
  let hooksPath = "none";

  for (const it of items.filter((i) => i.hint)) {
    log("");
    for (const l of it.hint) log(l);
  }
  if (fallbacks.length > 0) {
    log("");
    log(`The OS refused a symlink, so these are copies, not links: ${fallbacks.join(", ")}. An update does not change them.`);
    log(`If your OS allows symlinks later, delete each copy, then run the install again: ${againCommand(lay)}`);
  }
  for (const manual of items.filter((i) => i.kind === "manual" && i.merge)) {
    log("");
    log(`${relative(tgt, manual.dest)} already exists, so it was not changed. Add these entries by hand (merge into the existing ${manual.merge}):`);
    log((manual.content ?? readFileSync(manual.src, "utf8")).trimEnd().replace(/^/gm, "    "));
  }
  if (items.some((i) => i.dest.startsWith(join(tgt, ".githooks")))) {
    log("");
    const hp = enableHooksPath(tgt, dryRun, replaceGitHooks);
    for (const l of hp.lines) log(l);
    hooksPath = hp.state;
  }
  log("");
  const claude = tool === "claude" || tool === "both";
  // A note for the Claude Code adapter only. It never changes the result of the install.
  let version = null;
  try {
    if (claude) version = claudeVersion();
  } catch {}
  if (isOlderVersion(version)) {
    log("");
    log(`note    The Claude Code adapter uses onFailure: block in the hook settings. This setting needs Claude Code ${MIN_CLAUDE_VERSION} or later. Your version is older, so please update Claude Code.`);
  }
  log("");
  if (claude && writePermissions) for (const l of writtenPermissionLines(writeAllowRules(tgt, { dryRun }), dryRun)) log(l);
  else if (claude) for (const l of permissionLines(tgt)) log(l);
  else {
    for (const l of tool === "codex" ? CODEX_PERMISSION_LINES : NONE_PERMISSION_LINES) log(l);
    if (writePermissions) log("--write-permissions writes only the settings of Claude Code, so it wrote nothing for this tool.");
  }
  log("");
  const created = counts.copy + counts.generate + counts.link;
  const updated = update ? ` ${counts.update} to update,` : "";
  log(`${dryRun ? "Dry run, nothing written. " : ""}${created} to create,${updated} ${counts.skip} skipped, ${counts.manual} need a manual step.`);
  const planned = (rel) => dryRun && items.some((i) => i.dest === join(tgt, rel) && (i.kind === "copy" || i.kind === "generate"));
  const steps = nextSteps(tgt, {
    checkIsPlaceholder: planned(join(".stack", "check")) || fileHas(join(tgt, ".stack", "check"), CHECK_PLACEHOLDER_MARK),
    agentsHasPlaceholder: (planned("AGENTS.md") && fileHas(join(lay.templates, "AGENTS.md"), AGENTS_PLACEHOLDER_MARK)) || fileHas(join(tgt, "AGENTS.md"), AGENTS_PLACEHOLDER_MARK),
    hooksOff: ["kept", "worktree", "other", "no-git"].includes(hooksPath),
    codex: tool === "codex" || tool === "both",
  });
  log("");
  for (const l of steps) log(l);
  return { items, notes, stale, counts, hooksPath, nextSteps: steps, layout: lay, target: tgt };
}

const INIT_FLAGS = new Set(["--yes", "-y"]);

/** The tool that an installed repo uses, from its guard files. Null when it has none. */
function installedTool(tgt) {
  const c = existsSync(join(tgt, ".claude", "hooks", "guard-git.mjs"));
  const x = existsSync(join(tgt, ".codex", "hooks", "guard-git.mjs"));
  return c && x ? "both" : c ? "claude" : x ? "codex" : null;
}

async function main(argv, layout = DEFAULT_LAYOUT) {
  const sub = argv[0] === "init" || argv[0] === "doctor" ? argv[0] : null;
  if (sub) argv = argv.slice(1);
  let dryRun = false;
  let update = false;
  let replaceGitHooks = false;
  let writePermissions = false;
  let yes = false;
  let answers;
  let tool;
  let target;
  let source;
  const fail = (text, lay = layout) => {
    console.error(`install: ${text}\n${usage(lay)}`);
    return 2;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      console.log(usage(layout));
      return 0;
    }
    if (sub === "doctor" && a.startsWith("-")) return fail(`doctor takes no option (${a}). Fix: run doctor with the repo folder only.`);
    if (sub !== "init" && (INIT_FLAGS.has(a) || a === "--answers")) return fail(`${a} works only with init. Fix: run init ${a}.`);
    if (a === "--dry-run") dryRun = true;
    else if (a === "--update") update = true;
    else if (a === "--replace-git-hooks") replaceGitHooks = true;
    else if (a === "--write-permissions") writePermissions = true;
    else if (INIT_FLAGS.has(a)) yes = true;
    else if (a === "--answers") {
      // A hook for tests: one answer for each question, split at |. An empty answer takes the recommended one.
      answers = (argv[++i] ?? "").split("|");
    } else if (a === "--source") {
      source = argv[++i];
      if (source === undefined) return fail("--source needs a folder. Fix: name the root of a stack repo after --source.");
    } else if (a === "--tool") tool = argv[++i] ?? "";
    else if (a.startsWith("-")) return fail(`unknown option ${a}. Fix: use only the options in the usage line.`);
    else if (target === undefined) target = a;
    else return fail("too many arguments. Fix: name one target repo.");
  }
  // From an installed skill folder, the files to install are the ones next to this file. --source could
  // install a guard from any folder, so it works only in the stack repo.
  if (source !== undefined && layout.kind === "skill") return fail("--source works only in the stack repo, not from an installed skill folder. Fix: leave out --source.");
  const lay = source !== undefined ? repoLayout(source) : layout;
  try {
    if (sub === "doctor") {
      const { doctor } = await import("./wizard-lib.mjs");
      const dir = resolve(target ?? lay.defaultTarget ?? process.cwd());
      if (!isDir(dir)) throw new InstallUsageError(`${dir} is not a directory. Fix: name the root folder of a git repo.`);
      return doctor(dir).ok ? 0 : 1;
    }
    if (sub === "init") {
      const { runInit } = await import("./wizard-lib.mjs");
      const dir = resolve(target ?? lay.defaultTarget ?? process.cwd());
      if (!isDir(dir)) throw new InstallUsageError(`${dir} is not a directory. Fix: name the root folder of a git repo.`);
      // A repo that has the stack is updated, so a plain re-run is safe.
      const had = existsSync(join(dir, ".githooks", "prepare-commit-msg")) && existsSync(join(dir, "AGENTS.md"));
      if (had && !update && !dryRun) {
        update = true;
        console.log("The stack is already here, so init runs as --update. It keeps your files and your earlier answers.");
      }
      const res = await runInit({ install, writeAllowRules, opts: { layout: lay, target: dir, tool: tool ?? (had ? installedTool(dir) : null) ?? "claude", dryRun, update, replaceGitHooks, writePermissions }, yes, answers });
      return res.code;
    }
    install({ layout: lay, target, tool: tool ?? "claude", dryRun, update, replaceGitHooks, writePermissions });
    return 0;
  } catch (e) {
    if (e instanceof InstallRefusal) {
      console.error(`install: refused. ${e.message}`);
      return 1;
    }
    if (e instanceof InstallUsageError) return fail(e.message, lay);
    console.error(`install: ${e.message}`);
    return 2;
  }
}

// Compare real paths so a run through a symlink still counts as a direct run.
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = await main(process.argv.slice(2));
}
