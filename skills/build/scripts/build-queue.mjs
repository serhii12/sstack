#!/usr/bin/env node
// build-queue: starts one agent run of `/build` for each ready ticket. A person or a cron job runs it
// from the repo root. The all mode of `build` runs it with `--drain`, after the user approved the tickets.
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
//   --agent claude|codex   the agent to run (default claude): `claude -p "/build <ticket>"` or `codex exec "$build <ticket>"`
//   --agent-cmd '<cmd>'    any command. It must contain {prompt}. It is split in words, with no shell.
//   --parallel <n>         run up to n agents at the same time, 1 or 2 (default 2)
//   --max <n>              start at most n tickets in one pass (default: no cap)
//   --dir <folder>         the folder for the worktrees and logs (default ../<repo>-queue)
//   --once                 do one pass (default)
//   --watch <seconds>      repeat the pass after this many seconds, until you stop the script
//   --drain                repeat the pass until a pass starts no ticket, then write report.json and stop
//   --max-passes <n>       the cap of passes for --drain (default 50)
//   --cleanup              first remove queue worktrees whose task branch is in the base ref
//   --dry-run              print the plan and change nothing
//   --timeout <minutes>    kill an agent run (the whole process tree) after this time (default: no cap)
//   --retries <0|1>        start the run once more after a timeout, or after an exit with no push (default 0)
//   --lock-minutes <n>     a lock with no sign of life for this long is stale and the pass takes it (default 20)
//   --lock-hours <n>       the same limit in hours (the older option)
//
// A pass writes `summary.json` in the queue folder (ticket, exit, outcome, duration, log for each run). The
// outcome is `failed`, `pushed` (a branch is on origin), `closed` (a local ticket is closed) or `nothing`
// (exit 0, no branch and an open ticket: the agent stopped by itself, so read the log). A pass takes a
// lock file in the git common dir (`sstack-queue.lock`), so two passes cannot run at once. The pass that
// holds the lock writes a sign of life to it each minute. A lock is stale, and the next pass takes it, when
// the process that wrote it no longer runs, or when it has had no sign of life for `--lock-minutes`. So a
// long run keeps its lock for hours, and a run that died or hangs frees it in at most 20 minutes. A pass
// that lost its lock starts no more tickets.
//
// `--drain` builds a whole set of tickets with no person. A ticket that a blocker holds starts in the pass
// after the blocker merges. The run ends when a pass starts nothing: each ticket is then built, in work,
// blocked or waiting for a person. `report.json` in the queue folder lists each run of each pass (`runs`),
// each ticket that the last pass did not start with the reason (`waiting`), and the number of passes.
//
// A ticket with the line `Door: one-way` waits for a person. It starts only with the label `human-approved`
// (GitHub) or an `Approved-by:` line (local). A ticket with no Door line is not blocked by this rule.
//
// When a run fails, the script marks the ticket so that it is visible and the next pass skips it:
//   github  adds the label `agent-blocked`, removes the ready label, and comments on the issue.
//           To try again, a person adds the ready label (or `agent-rebuild` in the Actions workflow).
//   local   adds the line `agent-blocked: ...` under `## Comments`. Status stays `open`. The next pass
//           skips a ticket with that line. A person deletes the line to try again.
//
// Exit codes:
//   0  the pass is done. No agent failed, or no ticket was ready.
//   1  an agent run exited with a code that is not 0
//   2  usage error
//   3  the tracker or git cannot be read, or a worktree cannot be made
//   4  another pass holds the lock

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { baseRef, checkTicket, parseStatus } from "./ticket-ready.mjs";
import { checkInWork, isMain, matchesKey, parseWorktrees, real, taskKey } from "./ticket-in-work.mjs";

const USAGE = "Usage: node skills/build/scripts/build-queue.mjs [--agent claude|codex | --agent-cmd '<cmd with {prompt}>'] [--parallel <n>] [--max <n>] [--dir <folder>] [--once | --watch <seconds> | --drain [--max-passes <n>]] [--cleanup] [--dry-run] [--timeout <minutes>] [--retries <0|1>] [--lock-minutes <n>]";
export const EXIT = { OK: 0, AGENT_FAILED: 1, USAGE: 2, ENV: 3, LOCKED: 4 };
export const TRACKER_FILE = "docs/agents/tracker.md";
export const LABEL_FILE = "docs/agents/triage-labels.md";
const DEFAULT_LABEL = "ready-for-agent";
export const BLOCKED_LABEL = "agent-blocked";
export const LOCK_FILE = "sstack-queue.lock";
// The line that a failed run leaves in a local ticket. A person deletes it to try again.
const BLOCKED_LINE = /^agent-blocked:/m;
export const APPROVED_LABEL = "human-approved";
const ONE_WAY = /^\s*Door:\s*one-way/im;
const APPROVED_LINE = /^\s*Approved-by:\s*\S/im;

/** Does a one-way door still wait for a person? text: the ticket file or the issue body. */
export function doorWaits(text, labels = [], tracker = "local") {
  if (!ONE_WAY.test(text ?? "")) return false;
  return tracker === "github" ? !labels.includes(APPROVED_LABEL) : !APPROVED_LINE.test(text);
}
const AGENTS = { claude: ["claude", "-p", "{prompt}"], codex: ["codex", "exec", "{prompt}"] };
// How each agent tool names the typed skill in a prompt. Codex uses `$<name>`, the other tools use `/<name>`.
const SKILL_PREFIX = { claude: "/", codex: "$" };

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

/** The most builders that run at the same time. A brief or a command cannot raise it. */
export const MAX_PARALLEL = 2;

/** Read the options. Throws UsageError. */
export function parseArgs(argv) {
  const o = { agent: "claude", agentCmd: null, parallel: MAX_PARALLEL, max: Infinity, dir: null, watch: null, cleanup: false, dryRun: false, help: false, timeout: null, retries: 0, lockMinutes: 20, drain: false, maxPasses: 50 };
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
    else if (a === "--parallel") {
      o.parallel = posInt(need(i++, a), a);
      if (o.parallel > MAX_PARALLEL) throw new UsageError(`--parallel ${o.parallel} is over the limit of ${MAX_PARALLEL} agents at the same time. More builders on one machine slow each other down and wait on shared locks. Fix: pass --parallel 1 or --parallel ${MAX_PARALLEL}.`);
    }
    else if (a === "--max") o.max = posInt(need(i++, a), a);
    else if (a === "--dir") o.dir = need(i++, a);
    else if (a === "--watch") o.watch = posInt(need(i++, a), a);
    else if (a === "--once") o.watch = null;
    else if (a === "--drain") o.drain = true;
    else if (a === "--max-passes") o.maxPasses = posInt(need(i++, a), a);
    else if (a === "--cleanup") o.cleanup = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--timeout") {
      const v = need(i++, a);
      if (!/^(?:[1-9]\d*|0?\.\d+|[1-9]\d*\.\d+)$/.test(v) || Number(v) <= 0) throw new UsageError(`--timeout needs minutes above 0, not "${v}".`);
      o.timeout = Number(v);
    }
    else if (a === "--lock-minutes") o.lockMinutes = posInt(need(i++, a), a);
    else if (a === "--lock-hours") o.lockMinutes = posInt(need(i++, a), a) * 60;
    else if (a === "--retries") {
      const v = need(i++, a);
      if (v !== "0" && v !== "1") throw new UsageError(`--retries needs 0 or 1, not "${v}".`);
      o.retries = Number(v);
    }
    else throw new UsageError(`Unknown option ${a}.`);
  }
  if (o.drain && o.watch !== null) throw new UsageError("--drain and --watch do not go together. --drain stops by itself.");
  if (!o.agentCmd && !AGENTS[o.agent]) throw new UsageError(`--agent says "${o.agent}". Use claude or codex, or give --agent-cmd.`);
  o.argv = o.agentCmd ? splitCommand(o.agentCmd) : AGENTS[o.agent];
  o.prefix = o.agentCmd ? "/" : SKILL_PREFIX[o.agent];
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
      if (status !== null && status.toLowerCase() === "open" && !BLOCKED_LINE.test(readFileSync(file, "utf8"))) out.push(file);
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
  const r = gh(["issue", "list", "--state", "open", "--label", label, "--json", "number,title,body,labels"], root);
  if (!r.ok) return { items: [], error: `Cannot list issues with the label "${label}" (${r.err || "gh failed"}). Fix: run \`gh auth status\`, then run this script again.` };
  let list;
  try {
    list = JSON.parse(r.out || "[]");
  } catch {
    return { items: [], error: "Cannot read the output of `gh issue list`. Fix: update `gh`, then run this script again." };
  }
  return { items: list.map((i) => ({ id: `#${i.number}`, key: `issue-${i.number}`, arg: String(i.number), number: i.number, body: i.body ?? "", labels: (i.labels ?? []).map((l) => l.name ?? l) })) };
}

/** Is the ticket ready to start? Returns { ok, why }. */
function readiness(root, item, tracker) {
  if (item.key === null) return { ok: false, why: "its file name gives no task key (lowercase letters, digits, hyphens)" };
  const door = tracker === "local" ? readFileSync(item.path, "utf8") : item.body;
  if (doorWaits(door, item.labels, tracker)) return { ok: false, why: "Door is one-way, a person must approve" };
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

/** Kill a process group: first TERM, then KILL after 5 seconds. */
function killTree(child) {
  const send = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      try { child.kill(sig); } catch { /* gone */ }
    }
  };
  send("SIGTERM");
  setTimeout(() => send("SIGKILL"), 5000).unref();
}

/** Run the agent and wait. Returns { code, log, timedOut, note? }. The child leads its own process group, so a timeout kills the tree. */
function runAgent(o, prompt, cwd, logPath) {
  const [cmd, ...rest] = o.argv.map((w) => w.replaceAll("{prompt}", prompt));
  const fd = openSync(logPath, "a");
  return new Promise((done) => {
    // SSTACK_HEADLESS tells the merge gate that no person is in this session. The gate then refuses
    // --owner-word, so only an approval on GitHub lets a high risk merge.
    const child = spawn(cmd, rest, { cwd, stdio: ["ignore", fd, fd], detached: true, env: { ...process.env, SSTACK_HEADLESS: "1" } });
    let timedOut = false;
    const timer = o.timeout === null ? null : setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, o.timeout * 60000);
    child.on("error", (e) => {
      clearTimeout(timer);
      closeSync(fd);
      done({ code: 127, log: logPath, note: e.message, timedOut: false });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      closeSync(fd);
      done({ code: timedOut ? 124 : (code ?? (signal ? 128 : 1)), log: logPath, timedOut, note: timedOut ? `timeout after ${o.timeout} minute(s)` : undefined });
    });
  });
}

/** Did the task branch of this ticket reach origin? */
function pushed(root, key) {
  const r = git(root, ["ls-remote", "--heads", "origin", `agent/${key}*`]);
  // The glob also gives `agent/<key>-docs` of another ticket. matchesKey keeps only the branches of this key.
  return r.ok && r.out.split("\n").some((l) => matchesKey((l.split("\t")[1] ?? "").replace(/^refs\/heads\//, ""), key));
}

/** Is the ticket closed? A local ticket by its Status line, an issue by its state on GitHub. A merge deletes the branch, so this is how a merged run shows. */
function ticketClosed(root, item) {
  if (item.path) return (parseStatus(readFileSync(item.path, "utf8")) ?? "").toLowerCase() === "closed";
  const r = gh(["issue", "view", String(item.number), "--json", "state", "--jq", ".state"], root);
  return r.ok && r.out.trim().toUpperCase() === "CLOSED";
}

/** Does a process with this id run on this machine? */
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/** How often the pass that holds the lock writes a sign of life to it. */
export const HEARTBEAT_MS = 60000;

/**
 * Take the lock of the pass. Returns { ok, file, why }. A lock is stale when the process that wrote it
 * no longer runs, or when it has had no sign of life for `minutes`. The holder renews the sign of life
 * with heartbeat(), so the age of a live lock stays small however long the pass runs.
 */
export function takeLock(root, minutes) {
  const common = git(root, ["rev-parse", "--git-common-dir"]);
  if (!common.ok) return { ok: false, why: `cannot find the git common dir (${common.err})`, env: true };
  const file = resolve(root, common.out, LOCK_FILE);
  const body = JSON.stringify({ pid: process.pid, time: new Date().toISOString() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, body, { flag: "wx" });
      return { ok: true, file };
    } catch (e) {
      if (e.code !== "EEXIST") return { ok: false, why: `cannot write the lock ${file} (${e.message})`, env: true };
      let age = 0;
      let owner = null;
      try {
        age = Date.now() - statSync(file).mtimeMs;
        owner = JSON.parse(readFileSync(file, "utf8")).pid;
      } catch { if (age === 0) continue; }
      if (age > minutes * 60000 || !alive(owner)) {
        try { unlinkSync(file); } catch { /* another pass took it */ }
        continue;
      }
      return { ok: false, why: `another pass holds the lock ${file}. Fix: wait for it. The lock frees itself when that pass ends, when its process stops, or after ${minutes} minute(s) with no sign of life` };
    }
  }
  return { ok: false, why: `cannot take the lock ${file}` };
}

/** Does this process still hold the lock? False after another pass took a lock that looked stale. */
export function ownsLock(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8")).pid === process.pid;
  } catch {
    return false;
  }
}

/** Write a sign of life to the lock at each interval, while this process holds it. Returns a function that stops it. */
export function heartbeat(file, everyMs = HEARTBEAT_MS) {
  const t = setInterval(() => {
    if (!ownsLock(file)) return;
    const now = new Date();
    try { utimesSync(file, now, now); } catch { /* the lock is gone */ }
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}

/** Make a failed run visible. Never throws. Returns a line to print. */
function markBlocked(root, tracker, item, r, readyLabelName) {
  const why = `The agent run failed (exit ${r.code}${r.note ? `, ${r.note}` : ""}). Log: ${r.log}`;
  try {
    if (tracker === "github") {
      gh(["label", "create", BLOCKED_LABEL, "--color", "B60205", "--description", "The agent run failed or stopped"], root);
      const c = gh(["issue", "comment", String(item.number), "--body", `${why}\n\nA person reads the log, then adds the label \`${readyLabelName}\` to try again.`], root);
      const e = gh(["issue", "edit", String(item.number), "--add-label", BLOCKED_LABEL, "--remove-label", readyLabelName], root);
      return c.ok && e.ok ? `marked ${item.id} as ${BLOCKED_LABEL}` : `cannot mark ${item.id} (${(c.err || e.err).split("\n")[0]})`;
    }
    let text = readFileSync(item.path, "utf8");
    if (!/^## Comments\s*$/m.test(text)) text = `${text.replace(/\s*$/, "\n")}\n## Comments\n`;
    const line = `agent-blocked: ${why} Delete this line to try again.`;
    writeFileSync(item.path, `${text.replace(/\s*$/, "\n")}${line}\n`);
    return `marked ${item.label} as blocked (a line under ## Comments, Status stays open)`;
  } catch (e) {
    return `cannot mark ${item.id} as blocked (${e.message})`;
  }
}

/** One pass. It holds the lock of the repo. Returns { code, started, results, skipped, queueDir }. */
export async function pass(root, o, say = console.log) {
  if (o.dryRun) return runPass(root, o, say);
  const lock = takeLock(root, o.lockMinutes);
  if (!lock.ok) {
    say(`Cannot start the pass: ${lock.why}.`);
    return { code: lock.env ? EXIT.ENV : EXIT.LOCKED, started: 0, results: [], skipped: [], queueDir: null };
  }
  const stop = heartbeat(lock.file);
  try {
    return await runPass(root, { ...o, lockFile: lock.file }, say);
  } finally {
    stop();
    // Remove the lock only if it is still ours. Another pass can hold it now.
    if (ownsLock(lock.file)) try { unlinkSync(lock.file); } catch { /* gone */ }
  }
}

async function runPass(root, o, say) {
  let queueDir = null;
  const tracker = readTracker(root);
  if (tracker === null) {
    say(`Cannot read ${TRACKER_FILE}. Fix: run the setup skill, then run this script again.`);
    return { code: EXIT.ENV, started: 0, results: [], skipped: [], queueDir };
  }
  if (tracker !== "local" && tracker !== "github") {
    say(`The tracker "${tracker}" is not supported by this script. Fix: use a local or GitHub tracker, or start /build by hand for each ticket.`);
    return { code: EXIT.ENV, started: 0, results: [], skipped: [], queueDir };
  }
  const repoName = basename(real(root));
  queueDir = resolve(root, o.dir ?? join("..", `${repoName}-queue`));
  if (!o.dryRun) {
    const f = git(root, ["fetch", "origin"]);
    if (!f.ok) {
      say(`Cannot run \`git fetch origin\` (${f.err.split("\n")[0]}). Fix: check the remote, then run this script again.`);
      return { code: EXIT.ENV, started: 0, results: [], skipped: [], queueDir };
    }
  }
  const b = baseRef(root);
  if (b.ref === null) {
    say(`No base ref: ${b.why}. Fix: run \`git fetch origin\` and \`git remote set-head origin --auto\`, then run this script again.`);
    return { code: EXIT.ENV, started: 0, results: [], skipped: [], queueDir };
  }
  if (o.cleanup) for (const l of cleanup(root, queueDir, b.ref, o.dryRun)) say(`cleanup: ${l}`);

  const found = candidates(root, tracker);
  if (found.error) {
    say(found.error);
    return { code: EXIT.ENV, started: 0, results: [], skipped: [], queueDir };
  }
  const plan = [];
  // Each ticket that this pass does not start, with the reason. --drain puts the last list in report.json.
  const skipped = [];
  const skip = (label, why) => {
    skipped.push({ ticket: label, why });
    say(`skip ${label}: ${why}`);
  };
  for (const item of found.items) {
    const label = item.path ? relativeTo(root, item.path) : item.id;
    const r = readiness(root, item, tracker);
    if (!r.ok) {
      skip(label, r.why);
      continue;
    }
    plan.push({ ...item, label });
  }

  let code = EXIT.OK;
  let started = 0;
  const running = new Set();
  const results = [];
  for (const item of plan) {
    // Wait for a free slot first, so each check below reads the state at the moment of the start.
    while (running.size >= o.parallel) await Promise.race(running);
    if (started >= o.max) {
      skip(item.label, `--max ${o.max} reached for this pass`);
      continue;
    }
    // Another pass took the lock (this one looked dead for too long). Start nothing more, so two passes never build one ticket.
    if (o.lockFile && !ownsLock(o.lockFile)) {
      skip(item.label, "this pass lost its lock to another pass");
      code = EXIT.LOCKED;
      continue;
    }
    // Check just before the start, so two tickets with one task key do not both start.
    const w = checkInWork(item.key, root);
    if (w.code !== 0) {
      skip(item.label, w.code === 1 ? "already in work (" + w.messages[0].split(". Fix:")[0] + ")" : w.messages[0]);
      continue;
    }
    const wtDir = join(queueDir, item.key);
    const logPath = join(queueDir, `${item.key}.log`);
    const prompt = `${o.prefix}build ${item.arg}`;
    if (o.dryRun) {
      say(`would start ${item.label}: worktree ${wtDir} at ${b.ref}, run \`${o.argv.map((x) => x.replaceAll("{prompt}", prompt)).join(" ")}\`, log ${logPath}`);
      started++;
      continue;
    }
    mkdirSync(queueDir, { recursive: true });
    const add = git(root, ["worktree", "add", "--detach", wtDir, b.ref]);
    if (!add.ok) {
      skip(item.label, `cannot make the worktree ${wtDir} (${add.err.split("\n")[0]})`);
      code = EXIT.ENV;
      continue;
    }
    started++;
    const t0 = Date.now();
    const p = (async () => {
      let r = await runAgent(o, prompt, wtDir, logPath);
      let attempts = 1;
      // One more try only for a timeout, or for an exit before any push. A branch on origin means real work exists.
      if (r.code !== 0 && o.retries > 0 && (r.timedOut || !pushed(root, item.key))) {
        say(`retry ${item.label}: exit ${r.code}${r.note ? ` (${r.note})` : ""}, ${r.timedOut ? "timeout" : "no branch pushed"}`);
        r = await runAgent(o, prompt, wtDir, logPath);
        attempts = 2;
      }
      return { r, attempts };
    })().then(({ r, attempts }) => {
      running.delete(p);
      // What the run left. An exit 0 with no branch on origin and an open ticket is a run that stopped by itself.
      const outcome = r.code !== 0 ? "failed" : pushed(root, item.key) ? "pushed" : ticketClosed(root, item) ? "closed" : "nothing";
      results.push({ ticket: item.id, key: item.key, exit: r.code, outcome, timed_out: r.timedOut, attempts, duration_s: Math.round((Date.now() - t0) / 1000), log: r.log });
      say(`done ${item.label}: started, exit ${r.code}${r.note ? ` (${r.note})` : ""}, log ${r.log}`);
      if (outcome === "nothing") say(`warn ${item.label}: the run ended with exit 0, but no branch agent/${item.key}* is on origin and the ticket is open. Read the end of the log.`);
      if (r.code !== 0) {
        code = Math.max(code, EXIT.AGENT_FAILED);
        say(`mark ${item.label}: ${markBlocked(root, tracker, { ...item, label: item.label }, r, readyLabel(root))}`);
      }
    });
    running.add(p);
  }
  await Promise.all(running);
  if (!o.dryRun && results.length > 0) writeFileSync(join(queueDir, "summary.json"), `${JSON.stringify(results, null, 2)}\n`);
  say(`pass done: ${plan.length} ready, ${started} ${o.dryRun ? "would start" : "started"}.`);
  return { code, started, results, skipped, queueDir };
}

/**
 * Repeat the pass until a pass starts no ticket. A ticket that a blocker holds starts in the pass after
 * the blocker merges. `--max-passes` is the cap. Writes report.json in the queue folder and returns the
 * worst exit code. A dry run does one pass, because it starts nothing.
 */
export async function drain(root, o, say = console.log) {
  let worst = EXIT.OK;
  let passes = 0;
  let last = { skipped: [], queueDir: null };
  const runs = [];
  let stop = "a pass started no ticket";
  for (;;) {
    const r = await pass(root, o, say);
    passes++;
    // A pass that could not run has no queue folder. Keep the folder of the pass before it, so the report is written.
    last = { ...r, queueDir: r.queueDir ?? last.queueDir, skipped: r.queueDir ? r.skipped : last.skipped };
    worst = Math.max(worst, r.code);
    for (const x of r.results) runs.push({ pass: passes, ...x });
    if (r.code === EXIT.ENV || r.code === EXIT.LOCKED) {
      stop = "a pass could not run";
      break;
    }
    if (r.started === 0 || o.dryRun) break;
    if (passes >= o.maxPasses) {
      stop = `--max-passes ${o.maxPasses} reached`;
      break;
    }
  }
  const failed = runs.filter((x) => x.exit !== 0).length;
  const file = !o.dryRun && last.queueDir ? join(last.queueDir, "report.json") : null;
  if (file) {
    mkdirSync(last.queueDir, { recursive: true });
    writeFileSync(file, `${JSON.stringify({ passes, stopped: stop, runs, waiting: last.skipped }, null, 2)}\n`);
  }
  say(`drain done: ${passes} pass(es), ${runs.length} run(s), ${failed} failed, ${last.skipped.length} ticket(s) not started. Stopped because ${stop}.${file ? ` Report: ${file}` : ""}`);
  return worst;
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
  if (o.drain) return drain(root, o);
  let worst = EXIT.OK;
  for (;;) {
    const r = await pass(root, o);
    worst = Math.max(worst, r.code);
    if (o.watch === null || r.code === EXIT.ENV) break;
    await new Promise((res) => setTimeout(res, o.watch * 1000));
  }
  return worst;
}

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
