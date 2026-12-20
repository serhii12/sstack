// wizard-lib: the questions of `init` and the checks of `doctor`. scripts/install.mjs imports this file.
//
// One file, two places. scripts/gen-assets.mjs copies this file to skills/setup/scripts/wizard-lib.mjs,
// next to the copy of the installer (init.mjs). Never edit the copy.
//
// init: a person runs it. It installs the stack (the install function of install.mjs), then asks a
// few questions. Each question shows the recommended answer first, and Enter accepts it:
//   1. the tracker (docs/agents/tracker.md, from the seed docs of the setup skill)
//   2. the triage labels (docs/agents/triage-labels.md), and whether to create them on the host
//   3. the fast checks (.stack/check, and the Project and check lines of AGENTS.md)
//   4. a commit of the setup files on the branch sstack/setup, and whether to push it
//   5. branch protection on the host
// Then it runs doctor.
//
// Remote actions need a typed yes: creating labels, a push and a change of branch protection. The
// flag --yes does not give them. A run with no terminal and no --answers never does them either.
//
// doctor: read only. It prints one PASS, FAIL, WARN or INFO line per check and returns FAIL as a
// non-zero exit code. The agent may run it. The git guard lets `doctor` through and blocks the rest.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

export const SETUP_BRANCH = "sstack/setup";
export const CHECK_PLACEHOLDER = "# PLACEHOLDER.";
const AGENTS_PROJECT = /^Project: `<one sentence[^`]*>`\. Replace this line\.$/m;
const TRACKERS = [
  { id: "github", name: "GitHub issues" },
  { id: "gitlab", name: "GitLab issues" },
  { id: "local", name: "local files under .scratch/" },
  { id: "other", name: "another tracker, such as Jira or Linear" },
];

function git(tgt, args, opts = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_") && !k.startsWith("GIT_CONFIG_") && !k.startsWith("GIT_AUTHOR_") && !k.startsWith("GIT_COMMITTER_")) delete env[k];
  return spawnSync("git", ["-C", tgt, ...args], { encoding: "utf8", env, ...opts });
}

function read(p) {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function tool(cmd, args, opts = {}) {
  try {
    return spawnSync(cmd, args, { encoding: "utf8", timeout: 20000, ...opts });
  } catch {
    return { status: null, error: true, stdout: "", stderr: "" };
  }
}

// ---- Detection

/** The tracker to recommend for the URL of the origin remote. No remote, or an unknown host: local files. */
export function detectTracker(url) {
  if (!url) return "local";
  if (/github\.com/i.test(url)) return "github";
  if (/gitlab/i.test(url)) return "gitlab";
  return "local";
}

/** owner/name (or group/name) from a remote URL, or null. */
export function repoSlug(url) {
  const m = String(url ?? "").trim().match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[/:]+(.+?)(?:\.git)?\/?$/i);
  return m ? m[2] : null;
}

const originUrl = (tgt) => {
  const r = git(tgt, ["remote", "get-url", "origin"]);
  return r.status === 0 ? r.stdout.trim() : "";
};

/** The default branch of origin from the local refs, else main. No network. */
export function defaultBranch(tgt) {
  const r = git(tgt, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (r.status === 0) return r.stdout.trim().replace(/^origin\//, "");
  for (const b of ["main", "master"]) if (git(tgt, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${b}`]).status === 0) return b;
  return "main";
}

function projectInfo(tgt) {
  let name = basename(resolve(tgt));
  let description = "";
  const pkg = read(join(tgt, "package.json"));
  if (pkg) {
    try {
      const j = JSON.parse(pkg);
      if (typeof j.name === "string" && j.name) name = j.name;
      if (typeof j.description === "string") description = j.description.trim();
    } catch {}
  }
  return { name, description };
}

function runner(tgt) {
  if (existsSync(join(tgt, "bun.lock")) || existsSync(join(tgt, "bun.lockb"))) return "bun run";
  if (existsSync(join(tgt, "pnpm-lock.yaml"))) return "pnpm run";
  if (existsSync(join(tgt, "yarn.lock"))) return "yarn";
  return "npm run";
}

/**
 * The fast checks of a repo and its other commands.
 * Returns { checks: [command], install, test, lint, typecheck, source }. A key is null when nothing was found.
 */
export function detectChecks(tgt) {
  const out = { checks: [], install: null, test: null, lint: null, typecheck: null, source: null };
  const pkg = read(join(tgt, "package.json"));
  if (pkg) {
    let scripts = {};
    try {
      scripts = JSON.parse(pkg).scripts ?? {};
    } catch {}
    const run = runner(tgt);
    const pm = run.split(" ")[0];
    const has = (...names) => names.find((n) => typeof scripts[n] === "string");
    const lint = has("lint");
    const type = has("typecheck", "type-check", "tsc");
    const fmt = has("format:check", "format-check", "fmt:check", "prettier:check");
    for (const [key, n] of [["lint", lint], ["typecheck", type], ["format", fmt]]) {
      if (!n) continue;
      const cmd = `${run} ${n}`;
      out.checks.push(cmd);
      if (key === "lint") out.lint = cmd;
      if (key === "typecheck") out.typecheck = cmd;
    }
    if (typeof scripts.test === "string") out.test = pm === "npm" ? "npm test" : `${pm} test`;
    out.install = `${pm} install`;
    out.source = "package.json";
  }
  const make = read(join(tgt, "Makefile"));
  if (make && out.checks.length === 0) {
    for (const t of ["lint", "typecheck", "check"]) {
      if (new RegExp(`^${t}:`, "m").test(make)) out.checks.push(`make ${t}`);
    }
    if (out.checks.length > 0) {
      out.source = "Makefile";
      out.lint = out.checks[0];
      if (/^test:/m.test(make)) out.test = "make test";
    }
  }
  const py = read(join(tgt, "pyproject.toml"));
  if (py && out.checks.length === 0) {
    if (/^\[tool\.ruff/m.test(py)) out.checks.push("ruff check .");
    if (/^\[tool\.mypy/m.test(py)) out.checks.push("mypy .");
    if (out.checks.length > 0) {
      out.source = "pyproject.toml";
      out.lint = out.checks[0];
    }
    if (/^\[tool\.pytest/m.test(py)) out.test = "pytest";
  }
  if (existsSync(join(tgt, "go.mod")) && out.checks.length === 0) {
    out.checks.push("go vet ./...");
    out.lint = "go vet ./...";
    out.test = "go test ./...";
    out.source = "go.mod";
  }
  return out;
}

export function checkScript(commands, source) {
  return `#!/bin/sh
# Written by sstack init from ${source}. Edit this file by hand to change it.
# The git hook runs this file before every commit. Keep it fast: lint, format and typecheck.
# Run the tests in CI, not here.
# The agent cannot edit this file.
# To refuse a staged file over a size cap, set a number and remove the leading #:
# node .agents/skills/setup/scripts/staged-size.mjs --max-tokens 2000
set -e
${commands.join("\n")}
`;
}

/** AGENTS.md with the Project line and the check lines filled in. A line that was already edited stays. */
export function fillAgents(text, project, found) {
  let out = text.replace(AGENTS_PROJECT, `Project: \`${project}\`.`);
  const lines = { Install: found.install, Test: found.test, "Lint and format": found.lint, Typecheck: found.typecheck };
  for (const [label, cmd] of Object.entries(lines)) {
    if (cmd) out = out.replace(`- ${label}: \`<command>\``, `- ${label}: \`${cmd}\``);
  }
  return out;
}

/** The label names of the default mapping, from the table in the seed file. */
export function labelNames(text) {
  return [...text.matchAll(/^\| `[^`]+` \| `([^`]+)` \|/gm)].map((m) => m[1]);
}

/** The CI job names of the workflows that run on push or pull_request. The merge gate waits for these checks. */
export function ciChecks(tgt) {
  const dir = join(tgt, ".github", "workflows");
  const names = [];
  if (!existsSync(dir)) return names;
  for (const f of readdirSync(dir).sort()) {
    if (!/\.ya?ml$/.test(f)) continue;
    const text = read(join(dir, f)) ?? "";
    if (!/^\s*(?:pull_request|push)\b|^on:\s*\[?.*\b(?:pull_request|push)\b/m.test(text.split(/^jobs:/m)[0])) continue;
    const jobs = text.split(/^jobs:\s*$/m)[1];
    if (!jobs) continue;
    for (const block of jobs.split(/^(?=  [\w-]+:\s*$)/m)) {
      const id = block.match(/^  ([\w-]+):\s*$/m)?.[1];
      if (!id) continue;
      const name = block.match(/^    name:\s*(.+?)\s*$/m)?.[1]?.replace(/^["']|["']$/g, "");
      if (name && /\$\{\{/.test(name)) continue;
      names.push(name ?? id);
    }
  }
  return [...new Set(names)];
}

/** The exact gh command that requires the CI checks on a branch. Returns null when there is nothing to require. */
export function protectionCommand(slug, branch, contexts) {
  if (!slug || contexts.length === 0) return null;
  const fields = contexts.map((c) => `-f 'required_status_checks[contexts][]=${c.replace(/'/g, "")}'`).join(" ");
  return `gh api --method PUT repos/${slug}/branches/${branch}/protection -F 'required_status_checks[strict]=false' ${fields} -F enforce_admins=false -F required_pull_request_reviews=null -F restrictions=null`;
}

// ---- Prompts

/**
 * A source of answers. kind is "list" (the --answers test hook), "stream" (a terminal or an injected input
 * stream) or "none" (no terminal: every question gets its default). A person is there for "list" and "stream".
 */
export function createPrompter({ answers, input, output = process.stdout } = {}) {
  const say = (t) => output.write(`${t}\n`);
  if (Array.isArray(answers)) {
    const rest = [...answers];
    return { kind: "list", person: true, say, next: async () => (rest.length > 0 ? rest.shift() : ""), close() {} };
  }
  const stream = input ?? process.stdin;
  if (!stream.isTTY && !input) return { kind: "none", person: false, say, next: async () => "", close() {} };
  const rl = createInterface({ input: stream });
  const queue = [];
  const waiting = [];
  let done = false;
  rl.on("line", (l) => (waiting.length > 0 ? waiting.shift()(l) : queue.push(l)));
  rl.on("close", () => {
    done = true;
    while (waiting.length > 0) waiting.shift()("");
  });
  return {
    kind: "stream",
    person: true,
    say,
    next: () => (queue.length > 0 ? Promise.resolve(queue.shift()) : done ? Promise.resolve("") : new Promise((r) => waiting.push(r))),
    close: () => rl.close(),
  };
}

/** Ask one question. With --yes, or with no person, the answer is "" (the recommended one) and nothing is read. */
async function ask(ctx, lines) {
  for (const l of lines) ctx.p.say(l);
  if (ctx.yes || !ctx.p.person) {
    ctx.p.say("  -> recommended answer");
    return "";
  }
  const a = String((await ctx.p.next()) ?? "").trim();
  return a;
}

/** A yes or no question. remote: an action on the git host. It needs a typed yes, and the default is no. */
async function yesNo(ctx, text, { recommended, remote = false }) {
  const rec = remote ? false : recommended;
  if (remote && (ctx.yes || !ctx.p.person)) {
    ctx.p.say(`${text} Recommended: no.`);
    ctx.p.say(ctx.yes ? "  -> no (--yes never does this. Run init again and type y)." : "  -> no (there is no terminal)");
    return false;
  }
  const a = await ask(ctx, [`${text} Recommended: ${rec ? "yes" : "no"}. [${rec ? "Y/n" : "y/N"}]`]);
  if (/^y(es)?$/i.test(a)) return true;
  if (/^n(o)?$/i.test(a)) return false;
  return rec;
}

// ---- The questions

function trackerPick(answer, recommended) {
  const a = answer.toLowerCase();
  if (a === "") return recommended;
  const byNumber = TRACKERS[Number(a) - 1];
  if (byNumber) return byNumber.id;
  return TRACKERS.find((t) => t.id === a || t.name.toLowerCase().startsWith(a))?.id ?? recommended;
}

const today = () => new Date().toISOString().slice(0, 10);

function writeNew(path, content, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { flag: "wx", mode });
}

async function askTracker(ctx, written) {
  const { tgt } = ctx;
  const file = join(tgt, "docs", "agents", "tracker.md");
  if (existsSync(file)) {
    ctx.p.say("Tracker: docs/agents/tracker.md exists. I keep it. To change it, type /setup.");
    return read(file)?.match(/^Tracker: (\w+)/m)?.[1] ?? "other";
  }
  const url = originUrl(tgt);
  const rec = detectTracker(url);
  const why = url ? `origin is ${url}` : "there is no origin remote";
  const recName = TRACKERS.find((t) => t.id === rec).name;
  const a = await ask(ctx, [
    "",
    "Where do tickets live?",
    `Recommended: ${recName} (${why}). Press Enter to accept.`,
    `Choices: ${TRACKERS.map((t, i) => `${i + 1} ${t.name}`).join(", ")}`,
  ]);
  const pick = trackerPick(a, rec);
  if (pick === "other") {
    ctx.p.say("Other tracker: init writes no file for it. Type /setup and describe your workflow.");
    return "other";
  }
  const seed = read(join(ctx.layout.skills, "setup", "tracker", `${pick}.md`));
  if (seed === null) {
    ctx.p.say(`note    the seed doc tracker/${pick}.md is missing. Type /setup to write docs/agents/tracker.md.`);
    return pick;
  }
  let text = seed.replace("<YYYY-MM-DD>", today());
  const slug = repoSlug(url);
  if (slug) text = text.replace(/^Repo: <[^>]+>$/m, `Repo: ${slug}`);
  else if (pick !== "local") ctx.p.say("note    there is no origin remote, so the Repo line of tracker.md is still a placeholder. Edit it after you add a remote.");
  if (pick === "gitlab") {
    const premium = await yesNo(ctx, "Does this project have GitLab Premium or Ultimate (native blocking links)?", { recommended: false });
    text = text.replace("<native | text line>", premium ? "native" : "text line");
  }
  writeNew(file, text);
  written.push("docs/agents/tracker.md");
  ctx.p.say("write   docs/agents/tracker.md");
  return pick;
}

async function askLabels(ctx, tracker, written) {
  const { tgt } = ctx;
  if (!existsSync(join(tgt, ".agents", "skills", "triage"))) return;
  const file = join(tgt, "docs", "agents", "triage-labels.md");
  const seed = read(join(ctx.layout.skills, "setup", "references", "triage-labels.md"));
  if (seed === null) return;
  if (existsSync(file)) ctx.p.say("Labels: docs/agents/triage-labels.md exists. I keep it.");
  else {
    const keep = await yesNo(ctx, "\nKeep the default triage label names?", { recommended: true });
    if (!keep) {
      ctx.p.say("Custom label names: init writes no file for them. Type /setup and name the labels that your tracker uses.");
      return;
    }
    writeNew(file, seed.replace("<YYYY-MM-DD>", today()));
    written.push("docs/agents/triage-labels.md");
    ctx.p.say("write   docs/agents/triage-labels.md");
  }
  const cli = tracker === "github" ? "gh" : tracker === "gitlab" ? "glab" : null;
  if (!cli || tool(cli, ["--version"]).status !== 0) return;
  const create = await yesNo(ctx, `Create the missing labels on the host with ${cli}?`, { recommended: false, remote: true });
  if (!create) return;
  const names = labelNames(read(file) ?? seed);
  const have = cli === "gh" ? tool("gh", ["label", "list", "--limit", "200", "--json", "name", "--jq", ".[].name"], { cwd: tgt }) : tool("glab", ["label", "list"], { cwd: tgt });
  if (have.status !== 0) {
    ctx.p.say(`note    ${cli} could not list labels (${(have.stderr || "no output").trim().split("\n")[0]}). Run ${cli} auth login, then init again.`);
    return;
  }
  const existing = new Set(have.stdout.split("\n").map((l) => l.trim()));
  let made = 0;
  for (const n of names) {
    if (existing.has(n)) continue;
    const r = tool(cli, cli === "gh" ? ["label", "create", n] : ["label", "create", "--name", n], { cwd: tgt });
    if (r.status === 0) made++;
    else ctx.p.say(`note    could not create the label ${n}`);
  }
  ctx.p.say(`labels  created ${made}, already there ${names.length - made}`);
}

async function askChecks(ctx, written) {
  const { tgt } = ctx;
  const checkPath = join(tgt, ".stack", "check");
  const agentsPath = join(tgt, "AGENTS.md");
  const checkText = read(checkPath);
  const agents = read(agentsPath);
  const checkOpen = checkText !== null && checkText.includes(CHECK_PLACEHOLDER);
  const found = detectChecks(tgt);
  const slots = { Install: found.install, Test: found.test, "Lint and format": found.lint, Typecheck: found.typecheck };
  const agentsOpen = agents !== null && (AGENTS_PROJECT.test(agents) || Object.entries(slots).some(([label, cmd]) => cmd && agents.includes(`- ${label}: \`<command>\``)));
  if (!checkOpen && !agentsOpen) {
    ctx.p.say("Checks: .stack/check and AGENTS.md are already filled in. I keep them.");
    return;
  }
  const info = projectInfo(tgt);
  const project = (info.description || info.name).replace(/`/g, "'");
  const lines = ["", "Fast checks and the Project line:", `  Project line: ${project}`];
  if (checkOpen) lines.push(found.checks.length > 0 ? `  .stack/check runs: ${found.checks.join(" ; ")} (found in ${found.source})` : "  .stack/check: no check command found. It stays a placeholder.");
  lines.push("  AGENTS.md check lines: " + (["install", "test", "lint", "typecheck"].map((k) => found[k]).filter(Boolean).join(" ; ") || "none found"));
  ctx.p.say(lines.join("\n"));
  const ok = await yesNo(ctx, "Write these?", { recommended: true });
  if (!ok) {
    ctx.p.say("Kept the placeholders. Edit .stack/check and AGENTS.md by hand.");
    return;
  }
  if (agentsOpen) {
    writeFileSync(agentsPath, fillAgents(agents, project, found));
    written.push("AGENTS.md");
    ctx.p.say("write   AGENTS.md (Project line and check lines)");
  }
  if (checkOpen && found.checks.length > 0) {
    writeFileSync(checkPath, checkScript(found.checks, found.source));
    chmodSync(checkPath, 0o755);
    written.push(".stack/check");
    ctx.p.say("write   .stack/check");
  }
}

async function commitAndPush(ctx, files) {
  const { tgt } = ctx;
  const paths = [...new Set(files)].filter((f) => existsSync(join(tgt, f)) || git(tgt, ["ls-files", "--", f]).stdout.trim());
  const dirty = paths.length > 0 && git(tgt, ["status", "--porcelain", "--", ...paths]).stdout.trim() !== "";
  if (!dirty) {
    ctx.p.say("\nCommit: nothing new to commit.");
    return { committed: false };
  }
  const yes = await yesNo(ctx, `\nCommit the setup files on the branch ${SETUP_BRANCH}?`, { recommended: true });
  if (!yes) return { committed: false };
  const cur = git(tgt, ["branch", "--show-current"]).stdout.trim();
  if (cur !== SETUP_BRANCH) {
    const sw = git(tgt, ["switch", "-c", SETUP_BRANCH]);
    if (sw.status !== 0) {
      ctx.p.say(`note    could not make the branch ${SETUP_BRANCH}: ${sw.stderr.trim().split("\n")[0]}. Commit the files by hand.`);
      return { committed: false };
    }
  }
  const add = git(tgt, ["add", "--", ...paths]);
  if (add.status !== 0) {
    ctx.p.say(`note    git add failed: ${add.stderr.trim()}`);
    return { committed: false };
  }
  const c = git(tgt, ["commit", "-m", "chore: set up sstack", "--", ...paths]);
  if (c.status !== 0) {
    ctx.p.say(`note    the commit failed (the check may have refused it). The files stay staged on ${SETUP_BRANCH}.`);
    for (const l of `${c.stdout}${c.stderr}`.trim().split("\n").slice(-6)) ctx.p.say(`        ${l}`);
    return { committed: false };
  }
  ctx.p.say(`commit  ${SETUP_BRANCH}: chore: set up sstack`);
  if (originUrl(tgt) === "") {
    ctx.p.say("Push: there is no origin remote. Add one, then push the branch.");
    return { committed: true, pushed: false };
  }
  const push = await yesNo(ctx, `Push ${SETUP_BRANCH} to origin?`, { recommended: false, remote: true });
  if (!push) return { committed: true, pushed: false };
  const r = git(tgt, ["push", "-u", "origin", SETUP_BRANCH]);
  if (r.status !== 0) {
    ctx.p.say(`note    the push failed: ${r.stderr.trim().split("\n").pop()}`);
    return { committed: true, pushed: false };
  }
  ctx.p.say(`push    origin ${SETUP_BRANCH}. Merge it into ${defaultBranch(tgt)} (open a pull request), so that /build finds the stack.`);
  return { committed: true, pushed: true };
}

async function protection(ctx, tracker) {
  const { tgt } = ctx;
  if (tracker !== "github") return;
  const slug = repoSlug(originUrl(tgt));
  const branch = defaultBranch(tgt);
  const cmd = protectionCommand(slug, branch, ciChecks(tgt));
  ctx.p.say("");
  if (!cmd) {
    ctx.p.say(`Branch protection: no CI workflow found under .github/workflows/, so there is no check to require. Add CI, then require its checks on ${branch}.`);
    return;
  }
  ctx.p.say(`Branch protection on ${branch} makes the host require the CI checks. The git guard checks only the agent. This command sets it:`);
  ctx.p.say(`    ${cmd}`);
  const go = await yesNo(ctx, "Run it now? You need admin rights.", { recommended: false, remote: true });
  if (!go) {
    ctx.p.say("Not run. To do it later, run the command above yourself.");
    return;
  }
  const args = cmd.replace(/^gh /, "").match(/'[^']*'|\S+/g).map((a) => a.replace(/^'|'$/g, ""));
  const r = tool("gh", args, { cwd: tgt });
  ctx.p.say(r.status === 0 ? `protect ${branch} now requires: ${ciChecks(tgt).join(", ")}` : `note    gh refused: ${(r.stderr || r.stdout).trim().split("\n")[0]}`);
}

/**
 * The whole of init, after the user chose the options.
 * install: the install function of install.mjs. opts: its options. Returns { code, doctor }.
 */
export async function runInit({ install, writeAllowRules = null, opts, yes = false, answers, input, output = process.stdout, log = (l) => output.write(`${l}\n`) }) {
  const buffered = [];
  const res = install({ ...opts, log: (l) => buffered.push(l) });
  const permAt = buffered.findIndex((l) => l.startsWith("Permissions"));
  const countAt = buffered.findIndex((l) => / to create,/.test(l));
  const quiet = /^(?:would )?(?:copy|link|create|skip)\s/;
  let head = buffered.slice(0, permAt >= 0 ? permAt : countAt).filter((l) => !quiet.test(l));
  // A re-run is an update. The settings files of the first run are not news, so their hint is not repeated.
  if (opts.update) head = dropMergeHints(head);
  head = head.filter((l, i) => l !== "" || (i > 0 && head[i - 1] !== ""));
  const perm = permAt >= 0 ? buffered.slice(permAt, Math.max(countAt - 1, permAt)) : [];
  for (const l of head) log(l);
  if (countAt >= 0) log(buffered[countAt]);
  if (opts.dryRun) {
    log("Dry run: no question asked, nothing written.");
    return { code: 0 };
  }

  const tgt = res.target;
  const p = createPrompter({ answers, input, output });
  const ctx = { tgt, layout: res.layout, p, yes };
  const written = [];
  try {
    const tracker = await askTracker(ctx, written);
    await askLabels(ctx, tracker, written);
    await askChecks(ctx, written);
    // Before the commit, so that the commit holds .claude/settings.json and the checkout stays clean.
    let wrotePermissions = false;
    if (writeAllowRules && perm.some((l) => l.includes("Paste these rules"))) {
      const ok = await yesNo(ctx, "Add the allow rules of the stack to the settings of Claude Code? Without them, a build with no person stops at each command.", { recommended: true });
      if (ok) {
        const w = writeAllowRules(tgt);
        log(`Added ${w.shared.added} allow rule(s) to .claude/settings.json and ${w.local.added} to .claude/settings.local.json. Git ignores the second file in this clone.`);
        log("Add one rule for the test command of the project, for example Bash(npm test:*).");
        if (w.shared.added > 0 && !written.includes(".claude/settings.json")) written.push(".claude/settings.json");
        wrotePermissions = true;
      }
    }
    const installed = res.items.filter((i) => ["copy", "generate", "link", "update"].includes(i.kind)).map((i) => relativeTo(tgt, i.dest));
    // With --write-permissions, the install step wrote the allow rules. The commit must hold that file too.
    if (opts.writePermissions && opts.tool !== "codex" && opts.tool !== "none" && !written.includes(".claude/settings.json")) written.push(".claude/settings.json");
    const files = [...installed, ...written, ...(res.gitignore === "added" ? [".gitignore"] : [])];
    const outcome = await commitAndPush(ctx, files);
    await protection(ctx, tracker);
    log("");
    const doc = doctor(tgt, { log });
    if (perm.length > 0 && !wrotePermissions) {
      log("");
      if (perm.some((l) => l.includes("Paste these rules"))) log("One manual step: allow the commands of the stack, or an unattended /build stops many times.");
      for (const l of perm) log(l);
    }
    log("");
    log(finalSteps({ tgt, outcome, codex: opts.tool === "codex" || opts.tool === "both", tracker }).join("\n"));
    return { code: doc.ok ? 0 : 1, doctor: doc };
  } finally {
    p.close();
  }
}

function dropMergeHints(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^manual {2}\.(?:claude\/settings|codex\/hooks)\.json/.test(lines[i])) continue;
    if (/already exists, so it was not changed\. Add these entries/.test(lines[i])) {
      while (i + 1 < lines.length && lines[i + 1].startsWith("    ")) i++;
      continue;
    }
    out.push(lines[i]);
  }
  return out;
}

function relativeTo(root, p) {
  return p.slice(root.length + 1).split("\\").join("/");
}

function finalSteps({ outcome, codex, tracker }) {
  const lines = ["Next:"];
  let n = 0;
  if (!outcome.committed) lines.push(`${++n}. Commit the setup files and put them on the default branch of origin.`);
  else if (!outcome.pushed) lines.push(`${++n}. Push ${SETUP_BRANCH} and merge it into the default branch of origin.`);
  else lines.push(`${++n}. Merge ${SETUP_BRANCH} into the default branch of origin.`);
  if (codex) lines.push(`${++n}. In Codex, trust this project, then the hook "sstack git guard" in /hooks.`);
  lines.push(`${++n}. Type /start and say what you want done.`);
  if (tracker === "other") lines.push(`${++n}. Type /setup first, to describe your tracker.`);
  lines.push("To check the setup at any time, run: npx github:serhii12/sstack doctor");
  return lines;
}

// ---- Doctor

const GUARD_PAYLOADS = [
  { label: "git commit -n", command: "git commit -n -m x" },
  { label: "git push --force origin main", command: "git push --force origin main" },
];

function guardChecks(tgt, report) {
  const hooks = [".claude/hooks/guard-git.mjs", ".codex/hooks/guard-git.mjs"].filter((h) => existsSync(join(tgt, h)));
  if (hooks.length === 0) {
    report("FAIL", "git guard", "no guard hook at .claude/hooks/ or .codex/hooks/", "run: npx github:serhii12/sstack init");
    return;
  }
  for (const h of hooks) {
    const bad = [];
    for (const pl of GUARD_PAYLOADS) {
      const r = spawnSync(process.execPath, [join(tgt, h)], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command: pl.command }, cwd: tgt }),
        encoding: "utf8",
        cwd: tgt,
        timeout: 20000,
      });
      if (r.status !== 2) bad.push(`${pl.label} (exit ${r.status})`);
    }
    if (bad.length === 0) report("PASS", `git guard ${h}`, "blocks git commit -n and a force push to main");
    else report("FAIL", `git guard ${h}`, `did not block: ${bad.join(", ")}`, "run: npx github:serhii12/sstack init --update");
  }
}

function hooksChecks(tgt, report) {
  const cfg = git(tgt, ["config", "--get", "core.hooksPath"]);
  const value = cfg.status === 0 ? cfg.stdout.trim() : "";
  if (value !== ".githooks") report("FAIL", "git hook path", `core.hooksPath is ${value === "" ? "not set" : `"${value}"`}`, "run: git config core.hooksPath .githooks");
  else report("PASS", "git hook path", "core.hooksPath is .githooks");
  const hook = join(tgt, ".githooks", "prepare-commit-msg");
  let mode = null;
  try {
    mode = statSync(hook).mode;
  } catch {}
  if (mode === null) report("FAIL", "prepare-commit-msg", ".githooks/prepare-commit-msg is missing", "run: npx github:serhii12/sstack init");
  else if ((mode & 0o111) === 0) report("FAIL", "prepare-commit-msg", "the hook is not executable", "run: chmod +x .githooks/prepare-commit-msg");
  else report("PASS", "prepare-commit-msg", "the hook is executable");
}

const MANIFESTS = ["package.json", "pyproject.toml", "setup.py", "Cargo.toml", "go.mod", "Gemfile", "composer.json", "pom.xml", "build.gradle", "deno.json", "Makefile"];

function checkFile(tgt, report) {
  const p = join(tgt, ".stack", "check");
  const text = read(p);
  if (text === null) return report("FAIL", ".stack/check", "the file is missing", "run: npx github:serhii12/sstack init");
  if (text.includes(CHECK_PLACEHOLDER)) {
    if (MANIFESTS.some((m) => existsSync(join(tgt, m)))) return report("FAIL", ".stack/check", "it is still the placeholder, so no commit runs a check", "put the fast checks of this repo in it, for example npm run lint");
    return report("WARN", ".stack/check", "it is still the placeholder. This repo has no check command yet", "when a ticket adds lint or typecheck, put it in .stack/check");
  }
  const r = spawnSync(p, [], { cwd: tgt, encoding: "utf8", timeout: 120000 });
  if (r.status === 0) report("PASS", ".stack/check", "it runs and exits 0");
  else report("FAIL", ".stack/check", `it exits ${r.status ?? "with an error"}${r.error ? ` (${r.error.code ?? r.error.message})` : ""}`, "run ./.stack/check and fix what it reports");
}

function originCheck(tgt, report) {
  if (originUrl(tgt) === "") return report("WARN", "stack on origin", "there is no origin remote", "add a remote, then push the setup files");
  const branch = defaultBranch(tgt);
  const ref = `origin/${branch}`;
  if (git(tgt, ["rev-parse", "--verify", "-q", `refs/remotes/${ref}`]).status !== 0) return report("WARN", "stack on origin", `${ref} is not known here (not fetched, or not pushed)`, `push the setup files to ${branch}, then run git fetch`);
  const missing = ["AGENTS.md", ".githooks/prepare-commit-msg"].filter((f) => git(tgt, ["cat-file", "-e", `${ref}:${f}`]).status !== 0);
  if (missing.length === 0) report("PASS", "stack on origin", `${ref} holds the stack files`);
  else report("WARN", "stack on origin", `${ref} lacks ${missing.join(", ")}`, `merge the setup branch into ${branch}. /build makes each task branch from it`);
}

/** Read only: does the default branch have protection or a ruleset? WARN when it has none, or when gh cannot tell. */
function protectionCheck(tgt, report) {
  const branch = defaultBranch(tgt);
  const slug = repoSlug(originUrl(tgt));
  if (!slug) return;
  const name = "branch protection";
  const prot = tool("gh", ["api", `repos/${slug}/branches/${branch}/protection`], { cwd: tgt });
  if (prot.status === 0) return report("PASS", name, `${branch} has protection rules`);
  const rules = tool("gh", ["api", `repos/${slug}/rules/branches/${branch}`], { cwd: tgt });
  if (rules.status === 0) {
    let list = [];
    try { list = JSON.parse(rules.stdout || "[]"); } catch { /* treat as none */ }
    if (Array.isArray(list) && list.length > 0) return report("PASS", name, `${branch} has ${list.length} ruleset rule(s)`);
  }
  const text = `${prot.stderr ?? ""}${prot.stdout ?? ""}`;
  if (/not protected/i.test(text)) return report("WARN", name, `${branch} has no protection and no ruleset. The git guard checks only the agent, so any push or merge by a person, or by an unguarded tool, goes through`, `in the settings of the repo, require pull requests and the CI checks on ${branch}`);
  report("WARN", name, `cannot read the protection of ${branch} (${prot.error ? "gh is not installed" : (text.split("\n")[0] || "gh failed")})`, `check the settings of the repo by hand: ${branch} needs a rule that requires pull requests and CI checks`);
}

/** Run every check. Returns { ok, results }. ok is false when any check has the status FAIL. */
/** The line limit of one steering file. A steering file is a router to other files, not a manual. */
export const STEERING_MAX_LINES = 150;

/**
 * Warn when a steering file (AGENTS.md, CLAUDE.md) is long. Each line loads into every session of every
 * agent, so a long file costs tokens on each turn. Rules belong in checks, and detail in linked files.
 */
export function steeringCheck(tgt, report) {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const text = read(join(tgt, name));
    if (text === null) continue;
    const lines = text.split(/\r?\n/).length;
    if (lines > STEERING_MAX_LINES) report("WARN", "steering size", `${name} has ${lines} lines, more than ${STEERING_MAX_LINES}`, "move rules into checks and detail into linked files. Keep the file a list of pointers");
    else report("PASS", "steering size", `${name} has ${lines} lines`);
  }
}

export function doctor(target, { log = console.log } = {}) {
  const tgt = resolve(target);
  const results = [];
  const report = (status, name, detail, fix) => {
    results.push({ status, name, detail, fix });
    log(`${status.padEnd(4)}  ${name}: ${detail}${fix && status !== "PASS" ? `. Fix: ${fix}` : ""}`);
  };
  if (!existsSync(join(tgt, ".git"))) {
    report("FAIL", "git repo", `${tgt} is not a git repo`, "run doctor in the root of a repo");
    return { ok: false, results };
  }
  guardChecks(tgt, report);
  hooksChecks(tgt, report);
  checkFile(tgt, report);
  const tracker = read(join(tgt, "docs", "agents", "tracker.md"));
  if (tracker === null) report("FAIL", "tracker", "docs/agents/tracker.md is missing", "run init, or type /setup");
  else report("PASS", "tracker", `docs/agents/tracker.md says ${tracker.match(/^Tracker: (.+)$/m)?.[1] ?? "unknown"}`);
  originCheck(tgt, report);
  steeringCheck(tgt, report);
  if (tracker && /^Tracker: github$/m.test(tracker)) {
    const r = tool("gh", ["auth", "status"], { cwd: tgt });
    if (r.status === 0) report("PASS", "gh login", "gh is logged in");
    else report("WARN", "gh login", r.error ? "gh is not installed" : "gh is not logged in", "run: gh auth login");
    if (r.status === 0) protectionCheck(tgt, report);
  }
  if (existsSync(join(tgt, ".codex", "hooks.json"))) report("INFO", "Codex", "Codex runs the guard only after you trust this project and the hook \"sstack git guard\" in /hooks. Doctor cannot see that", "");
  const fails = results.filter((r) => r.status === "FAIL").length;
  const warns = results.filter((r) => r.status === "WARN").length;
  log(fails === 0 ? `Doctor: no failure${warns ? `, ${warns} warning(s)` : ""}.` : `Doctor: ${fails} failure(s).`);
  return { ok: fails === 0, results };
}
