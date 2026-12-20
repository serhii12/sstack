import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { heartbeat, ownsLock, parseArgs, splitCommand, takeLock } from "../../skills/build/scripts/build-queue.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "..", "skills", "build", "scripts", "build-queue.mjs");
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
};

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function sh(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const TICKET = (status, blocked = "none") => `# Ticket\n\nStatus: ${status}\nBlocked by: ${blocked}\n\n## Comments\n`;

/** A clone of a bare origin, on main, with a local tracker and a fake agent. */
function world(tracker = "local") {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "build-queue-")));
  dirs.push(base);
  const origin = join(base, "origin.git");
  sh(base, "init", "-q", "--bare", "-b", "main", origin);
  const root = join(base, "repo");
  sh(base, "clone", "-q", origin, root);
  sh(root, "checkout", "-q", "-b", "main");
  mkdirSync(join(root, "docs", "agents"), { recursive: true });
  writeFileSync(join(root, "docs", "agents", "tracker.md"), `# Tracker\n\nTracker: ${tracker}\n`);
  writeFileSync(join(root, ".gitignore"), ".scratch/\n");
  sh(root, "add", "-A");
  sh(root, "commit", "-q", "-m", "init");
  sh(root, "push", "-q", "-u", "origin", "main");
  sh(root, "remote", "set-head", "origin", "main");
  const rec = join(base, "rec");
  mkdirSync(rec);
  const agent = join(base, "agent.mjs");
  writeFileSync(agent, `import { writeFileSync } from "node:fs";
import { join } from "node:path";
const key = process.argv[2].split("/").pop().replace(/\\W+/g, "_");
writeFileSync(join(${JSON.stringify(rec)}, key + ".json"), JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2), headless: process.env.SSTACK_HEADLESS ?? null }));
console.log("agent output");
`);
  return { base, root, rec, agent, queue: join(base, "q") };
}

function ticket(w, name, text, feature = "feat") {
  const dir = join(w.root, ".scratch", feature, "tickets");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
  return join(dir, name);
}

function run(w, args = [], env = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, "--dir", w.queue, "--agent-cmd", `node ${w.agent} {prompt}`, ...args], { cwd: w.root, encoding: "utf8", env: { ...GIT_ENV, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const records = (w) => readdirSync(w.rec).map((f) => JSON.parse(readFileSync(join(w.rec, f), "utf8")));

test("a ready local ticket starts in a detached worktree at the base ref, with an absolute ticket path", () => {
  const w = world();
  const t = ticket(w, "01-slugify.md", TICKET("open"));
  const r = run(w);
  assert.equal(r.code, 0, r.out + r.err);
  const recs = records(w);
  assert.equal(recs.length, 1);
  const wt = join(w.queue, "slugify");
  assert.equal(realpathSync(recs[0].cwd), realpathSync(wt));
  assert.deepEqual(recs[0].argv, [`/build ${t}`]);
  assert.equal(sh(wt, "rev-parse", "HEAD"), sh(w.root, "rev-parse", "origin/main"));
  assert.equal(sh(wt, "branch", "--show-current"), "");
  assert.match(readFileSync(join(w.queue, "slugify.log"), "utf8"), /agent output/);
  assert.match(r.out, /started, exit 0, log /);
});

test("a closed ticket is skipped", () => {
  const w = world();
  ticket(w, "01-done.md", TICKET("closed"));
  const r = run(w);
  assert.equal(r.code, 0);
  assert.equal(records(w).length, 0);
  assert.match(r.out, /0 ready, 0 started/);
});

test("a ticket with an open blocker is skipped and the blocker starts", () => {
  const w = world();
  ticket(w, "01-first.md", TICKET("open"));
  ticket(w, "02-second.md", TICKET("open", "01-first.md"));
  const r = run(w);
  assert.equal(r.code, 0);
  assert.match(r.out, /skip .*02-second\.md: blocked: .*01-first\.md is still open/);
  assert.equal(records(w).length, 1);
  assert.ok(existsSync(join(w.queue, "first")));
  assert.ok(!existsSync(join(w.queue, "second")));
});

test("a ticket that is already in work is skipped", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  sh(w.root, "branch", "agent/slugify-0a1");
  const r = run(w);
  assert.equal(r.code, 0);
  assert.match(r.out, /skip .*01-slugify\.md: already in work/);
  assert.equal(records(w).length, 0);
});

test("--max caps the tickets of one pass", () => {
  const w = world();
  ticket(w, "01-a.md", TICKET("open"));
  ticket(w, "02-b.md", TICKET("open"));
  const r = run(w, ["--max", "1"]);
  assert.equal(r.code, 0);
  assert.equal(records(w).length, 1);
  assert.match(r.out, /--max 1 reached/);
});

test("--parallel limits the agents that run at the same time", () => {
  const w = world();
  for (const n of ["a", "b", "c"]) ticket(w, `0${n === "a" ? 1 : n === "b" ? 2 : 3}-${n}.md`, TICKET("open"));
  const slow = join(w.base, "slow.mjs");
  const lock = join(w.base, "lock");
  mkdirSync(lock);
  writeFileSync(slow, `import { mkdirSync, readdirSync, rmSync, appendFileSync } from "node:fs";
import { join } from "node:path";
const me = join(${JSON.stringify(lock)}, String(process.pid));
mkdirSync(me);
appendFileSync(join(${JSON.stringify(w.base)}, "peak.log"), readdirSync(${JSON.stringify(lock)}).length + "\\n");
await new Promise((r) => setTimeout(r, 400));
rmSync(me, { recursive: true });
`);
  const peak = (p) => {
    rmSync(join(w.base, "peak.log"), { force: true });
    const r = spawnSync(process.execPath, [SCRIPT, "--dir", join(w.base, `q${p}`), "--agent-cmd", `node ${slow} {prompt}`, "--parallel", String(p)], { cwd: w.root, encoding: "utf8", env: GIT_ENV });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return Math.max(...readFileSync(join(w.base, "peak.log"), "utf8").trim().split("\n").map(Number));
  };
  assert.equal(peak(1), 1);
  // Start again with clean worktrees and branches: remove the first run.
  for (const k of ["a", "b", "c"]) sh(w.root, "worktree", "remove", "--force", join(w.base, "q1", k));
  assert.equal(peak(2), 2);
});

test("--parallel: the default is 2, and a value over 2 fails, so a brief cannot loosen the cap", async () => {
  const { parseArgs, MAX_PARALLEL } = await import("../../skills/build/scripts/build-queue.mjs");
  assert.equal(MAX_PARALLEL, 2);
  assert.equal(parseArgs([]).parallel, 2);
  assert.equal(parseArgs(["--parallel", "1"]).parallel, 1);
  assert.throws(() => parseArgs(["--parallel", "3"]), /over the limit of 2[\s\S]*Fix: /);
  const r = spawnSync(process.execPath, [SCRIPT, "--parallel", "5", "--dry-run"], { encoding: "utf8", env: GIT_ENV });
  assert.equal(r.status, 2);
});

test("--dry-run prints the plan and changes nothing", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const before = sh(w.root, "worktree", "list");
  const r = run(w, ["--dry-run"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /would start .*01-slugify\.md: worktree .*slugify at origin\/main/);
  assert.equal(sh(w.root, "worktree", "list"), before);
  assert.ok(!existsSync(w.queue));
  assert.equal(records(w).length, 0);
});

test("--cleanup keeps a worktree with unmerged work and removes a merged one", () => {
  const w = world();
  ticket(w, "01-a.md", TICKET("open"));
  ticket(w, "02-b.md", TICKET("open"));
  assert.equal(run(w).code, 0);
  const a = join(w.queue, "a");
  const b = join(w.queue, "b");
  sh(a, "switch", "-q", "-c", "agent/a-0a1");
  writeFileSync(join(a, "work.txt"), "work\n");
  sh(a, "add", "-A");
  sh(a, "commit", "-q", "-m", "work");
  sh(b, "switch", "-q", "-c", "agent/b-0a1");
  const r = run(w, ["--cleanup", "--dry-run"]);
  assert.match(r.out, /would remove .*\/b: /);
  assert.equal(existsSync(b), true);
  const c = run(w, ["--cleanup"]);
  assert.equal(c.code, 0, c.out + c.err);
  assert.match(c.out, /keep .*\/a: branch agent\/a-0a1 is not in origin\/main/);
  assert.equal(existsSync(a), true);
  assert.equal(existsSync(b), false);
});

test("the agent of a run gets SSTACK_HEADLESS=1, so the merge gate refuses the word of a user", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  assert.equal(run(w, [], { SSTACK_HEADLESS: "" }).code, 0);
  assert.deepEqual(records(w).map((r) => r.headless), ["1"]);
});

/** A fake agent that builds a ticket: it sets `Status: closed` in the ticket file of the prompt. */
function closingAgent(w) {
  const f = join(w.base, "closer.mjs");
  writeFileSync(f, `import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
const t = process.argv[2].replace(/^\\/build /, "");
appendFileSync(${JSON.stringify(join(w.base, "order.txt"))}, t.split("/").pop() + "\\n");
if (t.endsWith("-bad.md")) process.exit(7);
writeFileSync(t, readFileSync(t, "utf8").replace("Status: open", "Status: closed"));
`);
  return `node ${f} {prompt}`;
}

test("--drain repeats the pass until nothing starts: a blocked ticket starts after its blocker closes", () => {
  const w = world();
  ticket(w, "01-first.md", TICKET("open"));
  ticket(w, "02-second.md", TICKET("open", "01-first.md"));
  ticket(w, "03-third.md", TICKET("open", "02-second.md"));
  const r = runWith(w, closingAgent(w), ["--drain"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(readFileSync(join(w.base, "order.txt"), "utf8").trim().split("\n"), ["01-first.md", "02-second.md", "03-third.md"]);
  assert.match(r.out, /drain done: 4 pass\(es\), 3 run\(s\), 0 failed, 0 ticket\(s\) not started\. Stopped because a pass started no ticket\./);
  const rep = JSON.parse(readFileSync(join(w.queue, "report.json"), "utf8"));
  assert.equal(rep.passes, 4);
  assert.deepEqual(rep.runs.map((x) => [x.pass, x.key, x.exit]), [[1, "first", 0], [2, "second", 0], [3, "third", 0]]);
  assert.deepEqual(rep.waiting, []);
});

test("--drain goes on after a failed ticket, and the report names what waits and why", () => {
  const w = world();
  ticket(w, "01-bad.md", TICKET("open"));
  ticket(w, "02-needs-bad.md", TICKET("open", "01-bad.md"));
  ticket(w, "03-free.md", TICKET("open"));
  ticket(w, "04-needs-free.md", TICKET("open", "03-free.md"));
  const r = runWith(w, closingAgent(w), ["--drain"]);
  assert.equal(r.code, 1, r.out + r.err);
  const rep = JSON.parse(readFileSync(join(w.queue, "report.json"), "utf8"));
  assert.deepEqual(rep.runs.map((x) => [x.key, x.exit]).sort(), [["bad", 7], ["free", 0], ["needs-free", 0]]);
  // The failed ticket is in `runs` with its exit code. The ticket that it blocks is in `waiting` with the reason.
  assert.equal(rep.waiting.length, 1, JSON.stringify(rep.waiting));
  assert.match(rep.waiting[0].ticket, /02-needs-bad\.md$/);
  assert.match(rep.waiting[0].why, /blocked: .*01-bad\.md/);
  assert.match(r.out, /drain done: 3 pass\(es\), 3 run\(s\), 1 failed, 1 ticket\(s\) not started/);
});

test("--drain stops at --max-passes, does one pass in a dry run, and refuses --watch", () => {
  const w = world();
  ticket(w, "01-first.md", TICKET("open"));
  ticket(w, "02-second.md", TICKET("open", "01-first.md"));
  ticket(w, "03-third.md", TICKET("open", "02-second.md"));
  const dry = runWith(w, closingAgent(w), ["--drain", "--dry-run"]);
  assert.equal(dry.code, 0, dry.out + dry.err);
  assert.match(dry.out, /drain done: 1 pass\(es\), 0 run\(s\)/);
  assert.ok(!existsSync(join(w.queue, "report.json")), "a dry run writes no report");
  assert.ok(!existsSync(join(w.base, "order.txt")), "a dry run starts no agent");
  const r = runWith(w, closingAgent(w), ["--drain", "--max-passes", "2"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Stopped because --max-passes 2 reached\./);
  const rep = JSON.parse(readFileSync(join(w.queue, "report.json"), "utf8"));
  assert.equal(rep.runs.length, 2);
  assert.equal(rep.stopped, "--max-passes 2 reached");
  assert.equal(run(w, ["--drain", "--watch", "5"]).code, 2);
  assert.equal(run(w, ["--drain", "--max-passes", "0"]).code, 2);
  assert.equal(parseArgs(["--drain"]).drain, true);
  assert.equal(parseArgs(["--drain"]).maxPasses, 50);
  assert.equal(parseArgs([]).drain, false);
});

test("the outcome of a run: closed, nothing or failed, and a run that left nothing gets a warning", () => {
  const w = world();
  ticket(w, "01-done.md", TICKET("open"));
  ticket(w, "02-bad.md", TICKET("open"));
  const closed = runWith(w, closingAgent(w), []);
  const byKey = Object.fromEntries(JSON.parse(readFileSync(join(w.queue, "summary.json"), "utf8")).map((x) => [x.key, x.outcome]));
  assert.deepEqual(byKey, { done: "closed", bad: "failed" });
  assert.doesNotMatch(closed.out, /^warn /m);
  // The default fake agent exits 0 and does no work: no branch on origin, and the ticket stays open.
  const w2 = world();
  ticket(w2, "01-idle.md", TICKET("open"));
  const idle = run(w2);
  assert.equal(idle.code, 0, "an exit 0 stays an exit 0 of the pass");
  assert.equal(JSON.parse(readFileSync(join(w2.queue, "summary.json"), "utf8"))[0].outcome, "nothing");
  assert.match(idle.out, /^warn .*01-idle\.md: the run ended with exit 0, but no branch agent\/idle\* is on origin and the ticket is open/m);
});

test("the lock of a process that no longer runs is taken at once", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const lock = join(w.root, ".git", "sstack-queue.lock");
  // A process id that no process has: the pid of a child that already ended.
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  writeFileSync(lock, JSON.stringify({ pid: dead, time: new Date().toISOString() }));
  const r = run(w);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(records(w).length, 1, "the pass ran");
  // The lock of a live process still holds.
  const w2 = world();
  ticket(w2, "01-slugify.md", TICKET("open"));
  writeFileSync(join(w2.root, ".git", "sstack-queue.lock"), JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
  assert.equal(run(w2).code, 4);
  assert.equal(records(w2).length, 0);
});

test("the prompt names the skill as each agent tool does: /build for Claude Code, $build for Codex", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const base = [SCRIPT, "--dir", w.queue, "--dry-run"];
  const out = (args) => spawnSync(process.execPath, [...base, ...args], { cwd: w.root, encoding: "utf8", env: GIT_ENV }).stdout;
  assert.match(out([]), /run `claude -p \/build .*01-slugify\.md`/);
  assert.match(out(["--agent", "codex"]), /run `codex exec \$build .*01-slugify\.md`/);
  assert.match(out(["--agent-cmd", "my-agent {prompt}"]), /run `my-agent \/build .*01-slugify\.md`/);
});

test("a failing agent gives exit 1 and the log path", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const r = spawnSync(process.execPath, [SCRIPT, "--dir", w.queue, "--agent-cmd", `node -e process.exit(7) {prompt}`], { cwd: w.root, encoding: "utf8", env: GIT_ENV });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /exit 7, log .*slugify\.log/);
});

test("a tracker that is not local or GitHub stops with a message", () => {
  const w = world("jira");
  const r = run(w);
  assert.equal(r.code, 3);
  assert.match(r.out, /"jira" is not supported/);
});

test("GitHub tracker: lists issues by the mapped label and skips blocked ones", () => {
  const w = world("github");
  writeFileSync(join(w.root, "docs", "agents", "triage-labels.md"), "| Role | Label in this tracker | Meaning |\n| --- | --- | --- |\n| `ready-for-agent` | `agent-ready` | x |\n");
  const bin = join(w.base, "bin");
  mkdirSync(bin);
  const gh = join(bin, "gh");
  writeFileSync(gh, `#!/bin/sh
echo "$@" >> "${w.base}/gh.log"
case "$1" in
  issue) echo '[{"number":4,"title":"a"},{"number":5,"title":"b"}]' ;;
  api) case "$2" in *issues/5) echo 1 ;; *) echo 0 ;; esac ;;
esac
`);
  chmodSync(gh, 0o755);
  const r = run(w, [], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(readFileSync(join(w.base, "gh.log"), "utf8"), /issue list --state open --label agent-ready/);
  assert.match(r.out, /skip #5: blocked: 1 open blocker/);
  assert.deepEqual(records(w).map((x) => x.argv), [["/build 4"]]);
  assert.ok(existsSync(join(w.queue, "issue-4")));
});

test("usage errors exit 2", () => {
  const w = world();
  for (const args of [["--parallel", "0"], ["--agent", "vim"], ["--bogus"], ["--agent-cmd", "echo hi"]]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: w.root, encoding: "utf8", env: GIT_ENV });
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /Fix:/);
  }
});

test("splitCommand and parseArgs", () => {
  assert.deepEqual(splitCommand(`a 'b c' "d e" f{prompt}`), ["a", "b c", "d e", "f{prompt}"]);
  assert.deepEqual(parseArgs([]).argv, ["claude", "-p", "{prompt}"]);
  assert.deepEqual(parseArgs(["--agent", "codex"]).argv, ["codex", "exec", "{prompt}"]);
  assert.throws(() => splitCommand("a 'b"));
});

// ---- failure marker, timeout, retry, lock, summary

const runWith = (w, agentCmd, args = [], env = {}) => {
  const r = spawnSync(process.execPath, [SCRIPT, "--dir", w.queue, "--agent-cmd", agentCmd, ...args], { cwd: w.root, encoding: "utf8", env: { ...GIT_ENV, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test("summary.json lists ticket, exit, duration and log for each run", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const r = run(w);
  assert.equal(r.code, 0, r.out + r.err);
  const sum = JSON.parse(readFileSync(join(w.queue, "summary.json"), "utf8"));
  assert.equal(sum.length, 1);
  assert.equal(sum[0].exit, 0);
  assert.equal(sum[0].key, "slugify");
  assert.equal(typeof sum[0].duration_s, "number");
  assert.match(sum[0].log, /slugify\.log$/);
});

test("a failed local run writes a blocked line under ## Comments, keeps Status open, and the next pass skips the ticket", () => {
  const w = world();
  const t = ticket(w, "01-slugify.md", TICKET("open"));
  const r = runWith(w, "node -e process.exit(7) {prompt}");
  assert.equal(r.code, 1);
  const text = readFileSync(t, "utf8");
  assert.match(text, /Status: open/);
  assert.match(text, /## Comments\nagent-blocked: The agent run failed \(exit 7\)/);
  const second = run(w);
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, /0 ready, 0 started/);
  assert.equal(JSON.parse(readFileSync(join(w.queue, "summary.json"), "utf8"))[0].exit, 7);
});

test("a failed GitHub run adds agent-blocked, removes the ready label and comments", () => {
  const w = world("github");
  const bin = join(w.base, "bin");
  mkdirSync(bin);
  const gh = join(bin, "gh");
  writeFileSync(gh, `#!/bin/sh
echo "$@" >> "${w.base}/gh.log"
case "$1" in
  issue) [ "$2" = list ] && echo '[{"number":4,"title":"a"}]' ;;
  api) echo 0 ;;
esac
exit 0
`);
  chmodSync(gh, 0o755);
  const r = runWith(w, "node -e process.exit(3) {prompt}", [], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(r.code, 1, r.out + r.err);
  const log = readFileSync(join(w.base, "gh.log"), "utf8");
  assert.match(log, /issue comment 4 --body The agent run failed \(exit 3\)/);
  assert.match(log, /issue edit 4 --add-label agent-blocked --remove-label ready-for-agent/);
});

test("--timeout kills the whole process tree and exits 1 with exit 124 in the summary", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const pidFile = join(w.base, "grandchild.pid");
  const agent = join(w.base, "slow.mjs");
  writeFileSync(agent, `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
setTimeout(() => {}, 60000);
`);
  const t0 = Date.now();
  const r = runWith(w, `node ${agent} {prompt}`, ["--timeout", "0.02"]);
  assert.ok(Date.now() - t0 < 20000, "the run was not killed");
  assert.equal(r.code, 1);
  assert.match(r.out, /exit 124 \(timeout after 0\.02 minute/);
  assert.equal(JSON.parse(readFileSync(join(w.queue, "summary.json"), "utf8"))[0].timed_out, true);
  const pid = Number(readFileSync(pidFile, "utf8"));
  let alive = true;
  for (let i = 0; i < 30 && alive; i++) {
    try { process.kill(pid, 0); spawnSync("sleep", ["0.1"]); } catch { alive = false; }
  }
  assert.equal(alive, false, "the grandchild is still alive");
});

test("--retries 1 starts a failed run once more when no branch was pushed, and never more than once", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const count = join(w.base, "count");
  const agent = join(w.base, "fail.mjs");
  writeFileSync(agent, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(count)}, "x");
process.exit(5);
`);
  const r = runWith(w, `node ${agent} {prompt}`, ["--retries", "1"]);
  assert.equal(r.code, 1);
  assert.equal(readFileSync(count, "utf8"), "xx");
  assert.equal(JSON.parse(readFileSync(join(w.queue, "summary.json"), "utf8"))[0].attempts, 2);
});

test("--retries 1 does not retry an exit after a branch was pushed", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const count = join(w.base, "count");
  const agent = join(w.base, "pushfail.mjs");
  writeFileSync(agent, `import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
appendFileSync(${JSON.stringify(count)}, "x");
const run = (...a) => spawnSync("git", a, { stdio: "ignore" });
run("switch", "-c", "agent/slugify-1a");
run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "w");
run("push", "origin", "agent/slugify-1a");
process.exit(5);
`);
  const r = runWith(w, `node ${agent} {prompt}`, ["--retries", "1"]);
  assert.equal(r.code, 1);
  assert.equal(readFileSync(count, "utf8"), "x");
});

test("a second pass stops at the lock, and a stale lock is taken", () => {
  const w = world();
  ticket(w, "01-slugify.md", TICKET("open"));
  const lock = join(w.root, ".git", "sstack-queue.lock");
  writeFileSync(lock, "{}");
  const held = run(w);
  assert.equal(held.code, 4, held.out + held.err);
  assert.match(held.out, /another pass holds the lock/);
  assert.match(held.out, /after 20 minute\(s\) with no sign of life/);
  assert.equal(records(w).length, 0);
  // 19 minutes with no sign of life: the lock still holds. 21 minutes: it is stale.
  const young = new Date(Date.now() - 19 * 60000);
  utimesSync(lock, young, young);
  assert.equal(run(w).code, 4, "a lock of 19 minutes still holds");
  // --lock-minutes and the older --lock-hours move the limit.
  assert.equal(run(w, ["--lock-hours", "1"]).code, 4);
  const old = new Date(Date.now() - 21 * 60000);
  utimesSync(lock, old, old);
  assert.equal(run(w, ["--lock-minutes", "30"]).code, 4, "a longer limit keeps a lock of 21 minutes");
  const stale = run(w);
  assert.equal(stale.code, 0, stale.out);
  assert.equal(records(w).length, 1);
  assert.equal(existsSync(lock), false, "the pass must remove its lock");
});

test("the pass that holds the lock writes a sign of life, so a long run keeps it, and a pass that lost its lock stops", async () => {
  const w = world();
  const lock = takeLock(w.root, 20);
  assert.equal(lock.ok, true);
  assert.equal(ownsLock(lock.file), true);
  // An old sign of life. The heartbeat renews it.
  const old = new Date(Date.now() - 19 * 60000);
  utimesSync(lock.file, old, old);
  const stop = heartbeat(lock.file, 20);
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(Date.now() - statSync(lock.file).mtimeMs < 5000, "the heartbeat renewed the lock");
  // A second taker sees a live owner with a fresh sign of life, so it does not get the lock.
  assert.equal(takeLock(w.root, 20).ok, false);
  // Another pass took the lock. This process no longer owns it, and its heartbeat must not renew it.
  writeFileSync(lock.file, JSON.stringify({ pid: 999999999, time: "x" }));
  utimesSync(lock.file, old, old);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(ownsLock(lock.file), false);
  assert.ok(Date.now() - statSync(lock.file).mtimeMs > 60000, "the heartbeat does not renew a lock of another pass");
  stop();
  assert.equal(parseArgs([]).lockMinutes, 20);
  assert.equal(parseArgs(["--lock-minutes", "5"]).lockMinutes, 5);
  assert.equal(parseArgs(["--lock-hours", "2"]).lockMinutes, 120);
});

test("a pass that lost its lock starts no more tickets and leaves the lock of the other pass", () => {
  const w = world();
  ticket(w, "01-first.md", TICKET("open"));
  ticket(w, "02-second.md", TICKET("open"));
  const lock = join(w.root, ".git", "sstack-queue.lock");
  // The first agent hands the lock to "another pass": it writes another process id into the lock file.
  const thief = join(w.base, "thief.mjs");
  writeFileSync(thief, `import { writeFileSync, appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(join(w.base, "started.txt"))}, process.argv[2].split("/").pop() + "\\n");
writeFileSync(${JSON.stringify(lock)}, JSON.stringify({ pid: 999999999, time: "x" }));
`);
  // One agent at a time, so the second ticket starts only after the first agent took the lock.
  const r = runWith(w, `node ${thief} {prompt}`, ["--parallel", "1"]);
  assert.equal(r.code, 4, r.out + r.err);
  assert.deepEqual(readFileSync(join(w.base, "started.txt"), "utf8").trim().split("\n"), ["01-first.md"], "the second ticket must not start");
  assert.match(r.out, /skip .*02-second\.md: this pass lost its lock to another pass/);
  assert.equal(JSON.parse(readFileSync(lock, "utf8")).pid, 999999999, "the lock of the other pass stays");
});

test("--timeout, --retries, --lock-minutes and --lock-hours reject bad values", () => {
  for (const a of [["--timeout", "0"], ["--timeout", "abc"], ["--retries", "2"], ["--lock-hours", "0"], ["--lock-minutes", "0"], ["--lock-minutes", "x"]]) assert.throws(() => parseArgs(a), /needs/);
});

// ---- Door: one-way

test("a one-way ticket waits for a person; an Approved-by line, a two-way door or no Door line starts", () => {
  const w = world();
  ticket(w, "01-oneway.md", `${TICKET("open")}\nDoor: one-way\n`);
  ticket(w, "02-approved.md", `${TICKET("open")}\nDoor: one-way\nApproved-by: kolos\n`);
  ticket(w, "03-twoway.md", `${TICKET("open")}\nDoor: two-way\n`);
  ticket(w, "04-nodoor.md", TICKET("open"));
  const r = run(w);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /skip .*01-oneway\.md: Door is one-way, a person must approve/);
  assert.deepEqual(records(w).map((x) => x.argv[0].split("/").pop()).sort(), ["02-approved.md", "03-twoway.md", "04-nodoor.md"]);
});

test("GitHub: a one-way issue starts only with the label human-approved", () => {
  const w = world("github");
  const bin = join(w.base, "bin");
  mkdirSync(bin);
  const gh = join(bin, "gh");
  writeFileSync(gh, `#!/bin/sh
case "$1" in
  issue) [ "$2" = list ] && echo '[{"number":4,"title":"a","body":"Door: one-way","labels":[{"name":"ready-for-agent"}]},{"number":5,"title":"b","body":"Door: one-way","labels":[{"name":"human-approved"}]},{"number":6,"title":"c","body":"no door","labels":[]}]' ;;
  api) echo 0 ;;
esac
exit 0
`);
  chmodSync(gh, 0o755);
  const r = runWith(w, `node ${w.agent} {prompt}`, [], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /skip #4: Door is one-way, a person must approve/);
  assert.deepEqual(records(w).map((x) => x.argv[0]).sort(), ["/build 5", "/build 6"]);
});
