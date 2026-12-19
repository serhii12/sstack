#!/usr/bin/env node
// build-queue: starts one agent run of `/build` for each ready ticket. A person or a cron job runs it
// from the repo root. The agent never runs it.
//
// The idea (a ticket label is the queue, a run never waits for a human, every loop has a cap) is from
// mattpocock/skills skills/in-progress/software-factory/SKILL.md. The code is new. See NOTICE.
//
// Tracker: `docs/agents/tracker.md` has a line `Tracker: local` or `Tracker: github`. Other trackers
// stop the script with a message.
//   local   a ticket is a file `.scratch/*/tickets/*.md` with one `Status:` line that says `open`.
//   github  a ticket is an open issue with the label of the `ready-for-agent` role. The label is
//           in the table of `docs/agents/triage-labels.md`. The default is `ready-for-agent`.
//
// For each ticket the script:
//   1. skips it when a blocker is not merged (ticket-ready.mjs, or `issue_dependencies_summary` on GitHub)
//   2. skips it when another worktree or branch already builds it (ticket-in-work.mjs)
//   3. runs `git fetch origin`, then `git worktree add --detach <dir>/<task key> <base ref>`
//   4. runs the agent in that worktree with the prompt `/build <ticket>`, and writes its output to
//      `<dir>/<task key>.log`. A local ticket is passed by absolute path, because the worktree does not hold it.
// The script never passes a flag that skips hooks or permissions.
//
// A worktree is never deleted, except by `--cleanup`. That removes a queue worktree only when its
// task branch is in the base ref, and it never uses `--force`.
//
// Usage: node skills/build/scripts/build-queue.mjs [options]
//   --agent claude|codex   the agent to run (default claude): `claude -p <prompt>` or `codex exec <prompt>`
//   --agent-cmd '<cmd>'    any command. It must contain {prompt}. It is split in words, with no shell.
//   --parallel <n>         run up to n agents at the same time (default 1)
//   --max <n>              start at most n tickets in one pass (default: no cap)
//   --dir <folder>         the folder for the worktrees and logs (default ../<repo>-queue)
//   --once                 do one pass (default)
//   --watch <seconds>      repeat the pass after this many seconds, until you stop the script
//   --cleanup              first remove queue worktrees whose task branch is in the base ref
//   --dry-run              print the plan and change nothing
//
// Exit codes:
//   0  the pass is done. No agent failed, or no ticket was ready.
//   1  an agent run exited with a code that is not 0
//   2  usage error
//   3  the tracker or git cannot be read, or a worktree cannot be made

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { baseRef, checkTicket, parseStatus } from "./ticket-ready.mjs";
import { checkInWork, parseWorktrees, taskKey } from "./ticket-in-work.mjs";

const USAGE = "Usage: node skills/build/scripts/build-queue.mjs [--agent claude|codex | --agent-cmd '<cmd with {prompt}>'] [--parallel <n>] [--max <n>] [--dir <folder>] [--once | --watch <seconds>] [--cleanup] [--dry-run]";
export const EXIT = { OK: 0, AGENT_FAILED: 1, USAGE: 2, ENV: 3 };
export const TRACKER_FILE = "docs/agents/tracker.md";
export const LABEL_FILE = "docs/agents/triage-labels.md";
const DEFAULT_LABEL = "ready-for-agent";
const AGENTS = { claude: ["claude", "-p", "{prompt}"], codex: ["codex", "exec", "{prompt}"] };

class UsageError extends Error {}

/** Split a command line in words. Single and double quotes group words. There is no shell. */
export function splitCommand(text) {
  const words = [];
  let cur = null;
  let quote = null;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur ??= "";
    } else if (/\s/.test(ch)) {
      if (cur !== null) words.push(cur);
      cur = null;
    } else {
      cur = (cur ?? "") + ch;
    }
  }
  if (quote) throw new UsageError("The --agent-cmd value has a quote that never closes.");
  if (cur !== null) words.push(cur);
  return words;
}

/** Read the options. Throws UsageError. */
export function parseArgs(argv) {
  const o = { agent: "claude", agentCmd: null, parallel: 1, max: Infinity, dir: null, watch: null, cleanup: false, dryRun: false, help: false };
  const need = (i, name) => {
    if (i + 1 >= argv.length) throw new UsageError(`${name} needs a value.`);
    return argv[i + 1];
  };
  const posInt = (v, name) => {
    if (!/^[1-9]\d*$/.test(v)) throw new UsageError(`${name} needs a whole number of 1 or more, not "${v}".`);
    return Number(v);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--agent") o.agent = need(i++, a);
    else if (a === "--agent-cmd") o.agentCmd = need(i++, a);
    else if (a === "--parallel") o.parallel = posInt(need(i++, a), a);
    else if (a === "--max") o.max = posInt(need(i++, a), a);
    else if (a === "--dir") o.dir = need(i++, a);
    else if (a === "--watch") o.watch = posInt(need(i++, a), a);
    else if (a === "--once") o.watch = null;
    else if (a === "--cleanup") o.cleanup = true;
    else if (a === "--dry-run") o.dryRun = true;
    else throw new UsageError(`Unknown option ${a}.`);
  }
  if (!o.agentCmd && !AGENTS[o.agent]) throw new UsageError(`--agent says "${o.agent}". Use claude or codex, or give --agent-cmd.`);
  o.argv = o.agentCmd ? splitCommand(o.agentCmd) : AGENTS[o.agent];
  if (o.argv.length === 0 || !o.argv.some((w) => w.includes("{prompt}"))) throw new UsageError("--agent-cmd needs a non-empty command with {prompt} in it.");
  return o;
}

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0 && !r.error, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.error?.message ?? "").trim() };
}

/** The tracker name from docs/agents/tracker.md, or null. */
export function readTracker(root) {
  let text;
  try {
    text = readFileSync(join(root, TRACKER_FILE), "utf8");
  } catch {
    return null;
  }
  const m = text.match(/^\s*Tracker:\s*(\S+)\s*$/im);
  return m ? m[1].toLowerCase() : "";
}

/** The label of the `ready-for-agent` role. Falls back to the default role name. */
export function readyLabel(root) {
  try {
    for (const line of readFileSync(join(root, LABEL_FILE), "utf8").split(/\r?\n/)) {
      const cells = line.split("|").map((c) => c.trim().replace(/^`+|`+$/g, ""));
      if (cells.length >= 3 && cells[1] === "ready-for-agent" && cells[2] !== "") return cells[2];
    }
  } catch {
    // No mapping file: use the default.
  }
  return DEFAULT_LABEL;
}

/** Open local tickets, as absolute paths in a stable order. */
export function listLocal(root) {
  const out = [];
  const scratch = join(root, ".scratch");
  if (!existsSync(scratch)) return out;
  for (const f of readdirSync(scratch, { withFileTypes: true }).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const tdir = join(scratch, f.name, "tickets");
    if (!existsSync(tdir)) continue;
    for (const e of readdirSync(tdir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".md")).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(tdir, e.name);
      const status = parseStatus(readFileSync(file, "utf8"));
      if (status !== null && status.toLowerCase() === "open") out.push(file);
    }
  }
  return out;
}

function gh(args, cwd) {
  const r = spawnSync("gh", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0 && !r.error, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.error?.message ?? "").trim() };
}

/** Candidate tickets. Returns { items: [{ id, key, arg, path? }], error }. */
function candidates(root, tracker) {
  if (tracker === "local") {
    return { items: listLocal(root).map((p) => ({ id: p, key: taskKey(p), arg: p, path: p })) };
  }
  const label = readyLabel(root);
  const r = gh(["issue", "list", "--state", "open", "--label", label, "--json", "number,title"], root);
  if (!r.ok) return { items: [], error: `Cannot list issues with the label "${label}" (${r.err || "gh failed"}). Fix: run \`gh auth status\`, then run this script again.` };
  let list;
  try {
    list = JSON.parse(r.out || "[]");
  } catch {
    return { items: [], error: "Cannot read the output of `gh issue list`. Fix: update `gh`, then run this script again." };
  }
  return { items: list.map((i) => ({ id: `#${i.number}`, key: `issue-${i.number}`, arg: String(i.number), number: i.number })) };
}

/** Is the ticket ready to start? Returns { ok, why }. */
function readiness(root, item, tracker) {
  if (item.key === null) return { ok: false, why: "its file name gives no task key (lowercase letters, digits, hyphens)" };
  if (tracker === "local") {
    const r = checkTicket(item.path);
    if (r.code !== 0) return { ok: false, why: `blocked: ${r.messages[0] ?? "the blocker check failed"}` };
  } else {
    const r = gh(["api", `repos/{owner}/{repo}/issues/${item.number}`, "--jq", ".issue_dependencies_summary.blocked_by"], root);
    if (!r.ok) return { ok: false, why: `cannot read the blockers (${r.err || "gh failed"})` };
    if (r.out !== "0" && r.out !== "" && r.out !== "null") return { ok: false, why: `blocked: ${r.out} open blocker(s)` };
  }
  return { ok: true };
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** Remove queue worktrees whose task branch is in the base ref. Never forces. Returns lines to print. */
export function cleanup(root, queueDir, base, dryRun) {
  const lines = [];
  const wt = git(root, ["worktree", "list", "--porcelain"]);
  if (!wt.ok) return [`Cannot list worktrees (${wt.err}).`];
  const q = real(queueDir);
  for (const w of parseWorktrees(wt.out)) {
    const p = real(w.path);
    if (dirname(p) !== q) continue;
    if (!w.branch) {
      lines.push(`keep ${w.path}: detached HEAD, so no task branch to compare`);
      continue;
    }
    const merged = git(root, ["merge-base", "--is-ancestor", w.branch, base]);
    if (!merged.ok) {
      lines.push(`keep ${w.path}: branch ${w.branch} is not in ${base}`);
      continue;
    }
    if (dryRun) {
      lines.push(`would remove ${w.path}: branch ${w.branch} is in ${base}`);
      continue;
    }
    const rm = git(root, ["worktree", "remove", w.path]);
    lines.push(rm.ok ? `removed ${w.path}: branch ${w.branch} is in ${base}` : `keep ${w.path}: git refused to remove it (${rm.err.split("\n")[0]})`);
  }
  return lines;
}

/** Run the agent and wait. Returns { code, log }. */
function runAgent(o, prompt, cwd, logPath) {
  const [cmd, ...rest] = o.argv.map((w) => w.replaceAll("{prompt}", prompt));
  const fd = openSync(logPath, "a");
  return new Promise((done) => {
    const child = spawn(cmd, rest, { cwd, stdio: ["ignore", fd, fd] });
    child.on("error", (e) => {
      closeSync(fd);
      done({ code: 127, log: logPath, note: e.message });
    });
    child.on("close", (code, signal) => {
      closeSync(fd);
      done({ code: code ?? (signal ? 128 : 1), log: logPath });
    });
  });
}

/** One pass. Returns { code, started }. */
export async function pass(root, o, say = console.log) {
  const tracker = readTracker(root);
  if (tracker === null) {
    say(`Cannot read ${TRACKER_FILE}. Fix: run the setup skill, then run this script again.`);
    return { code: EXIT.ENV, started: 0 };
  }
  if (tracker !== "local" && tracker !== "github") {
    say(`The tracker "${tracker}" is not supported by this script. Fix: use a local or GitHub tracker, or start /build by hand for each ticket.`);
    return { code: EXIT.ENV, started: 0 };
  }
  const repoName = basename(real(root));
  const queueDir = resolve(root, o.dir ?? join("..", `${repoName}-queue`));
  if (!o.dryRun) {
    const f = git(root, ["fetch", "origin"]);
    if (!f.ok) {
      say(`Cannot run \`git fetch origin\` (${f.err.split("\n")[0]}). Fix: check the remote, then run this script again.`);
      return { code: EXIT.ENV, started: 0 };
    }
  }
  const b = baseRef(root);
  if (b.ref === null) {
    say(`No base ref: ${b.why}. Fix: run \`git fetch origin\` and \`git remote set-head origin --auto\`, then run this script again.`);
    return { code: EXIT.ENV, started: 0 };
  }
  if (o.cleanup) for (const l of cleanup(root, queueDir, b.ref, o.dryRun)) say(`cleanup: ${l}`);

  const found = candidates(root, tracker);
  if (found.error) {
    say(found.error);
    return { code: EXIT.ENV, started: 0 };
  }
  const plan = [];
  for (const item of found.items) {
    const label = item.path ? relativeTo(root, item.path) : item.id;
    const r = readiness(root, item, tracker);
    if (!r.ok) {
      say(`skip ${label}: ${r.why}`);
      continue;
    }
    plan.push({ ...item, label });
  }

  let code = EXIT.OK;
  let started = 0;
  const running = new Set();
  const results = [];
  for (const item of plan) {
    if (started >= o.max) {
      say(`skip ${item.label}: --max ${o.max} reached for this pass`);
      continue;
    }
    // Check just before the start, so two tickets with one task key do not both start.
    const w = checkInWork(item.key, root);
    if (w.code !== 0) {
      say(`skip ${item.label}: ${w.code === 1 ? "already in work (" + w.messages[0].split(". Fix:")[0] + ")" : w.messages[0]}`);
      continue;
    }
    const wtDir = join(queueDir, item.key);
    const logPath = join(queueDir, `${item.key}.log`);
    const prompt = `/build ${item.arg}`;
    if (o.dryRun) {
      say(`would start ${item.label}: worktree ${wtDir} at ${b.ref}, run \`${o.argv.map((x) => x.replaceAll("{prompt}", prompt)).join(" ")}\`, log ${logPath}`);
      started++;
      continue;
    }
    mkdirSync(queueDir, { recursive: true });
    const add = git(root, ["worktree", "add", "--detach", wtDir, b.ref]);
    if (!add.ok) {
      say(`skip ${item.label}: cannot make the worktree ${wtDir} (${add.err.split("\n")[0]})`);
      code = EXIT.ENV;
      continue;
    }
    started++;
    while (running.size >= o.parallel) await Promise.race(running);
    const p = runAgent(o, prompt, wtDir, logPath).then((r) => {
      running.delete(p);
      results.push({ item, r });
      say(`done ${item.label}: started, exit ${r.code}${r.note ? ` (${r.note})` : ""}, log ${r.log}`);
      if (r.code !== 0) code = Math.max(code, EXIT.AGENT_FAILED);
    });
    running.add(p);
  }
  await Promise.all(running);
  say(`pass done: ${plan.length} ready, ${started} ${o.dryRun ? "would start" : "started"}.`);
  return { code, started };
}

function relativeTo(root, p) {
  const r = real(root);
  const q = real(p);
  return q.startsWith(`${r}/`) ? q.slice(r.length + 1) : p;
}

async function main(argv) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`Usage error: ${e.message} Fix: run it as shown below.\n${USAGE}`);
    return EXIT.USAGE;
  }
  if (o.help) {
    console.log(USAGE);
    return EXIT.OK;
  }
  const top = git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    console.error(`Cannot find the repo (${top.err}). Fix: run this script from the repo root.`);
    return EXIT.ENV;
  }
  const root = top.out;
  let worst = EXIT.OK;
  for (;;) {
    const r = await pass(root, o);
    worst = Math.max(worst, r.code);
    if (o.watch === null || r.code === EXIT.ENV) break;
    await new Promise((res) => setTimeout(res, o.watch * 1000));
  }
  return worst;
}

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
