import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, parseArgs, probePort } from "../../skills/build/scripts/wait-for.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "..", "skills", "build", "scripts", "wait-for.mjs");

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wait-for-")));
  dirs.push(root);
  const r = spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return root;
}

const lockDir = (root, name) => join(root, ".git", "sstack", "locks", name);

function run(cwd, ...args) {
  const r = spawnSync("node", [SCRIPT, ...args], { cwd, encoding: "utf8" });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { status: r.status, json, stdout: r.stdout, stderr: r.stderr };
}

/** Start the script and resolve with its result when it ends. */
function start(cwd, ...args) {
  const child = spawn("node", [SCRIPT, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (c) => (stdout += c));
  child.stderr.on("data", (c) => (stderr += c));
  const done = new Promise((resolve) =>
    child.on("close", (status) => {
      let json = null;
      try {
        json = JSON.parse(stdout);
      } catch {}
      resolve({ status, json, stdout, stderr, at: Date.now() });
    }),
  );
  return { child, done };
}

const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

const ticketCount = (root, name) => {
  try {
    return readdirSync(join(lockDir(root, name), "tickets")).filter((f) => f.endsWith(".json")).length;
  } catch {
    return 0;
  }
};

test("--help prints the usage and exits 0", () => {
  const r = run(tmpdir(), "--help");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /lock acquire/);
  assert.match(r.stdout, /Never write your own sleep loop/);
});

test("a bad call is a usage error with JSON, a fix line and exit 2", () => {
  for (const args of [[], ["bogus"], ["lock", "grab", "x"], ["lock", "acquire", "../x"], ["port", "99999", "--free"], ["port", "80"], ["file"], ["file", "x", "--timeout", "0"], ["file", "x", "--timeout", "99999"], ["file", "x", "--nope"]]) {
    const r = run(tmpdir(), ...args);
    if (args.length === 0) {
      assert.equal(r.status, EXIT.USAGE);
      continue;
    }
    assert.equal(r.status, EXIT.USAGE, args.join(" "));
    assert.equal(r.json.ok, false);
    assert.ok(r.json.fix.length > 0);
    assert.match(r.stderr, /^Fix: /m);
  }
});

test("a lock command outside a git repo exits 3", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wait-for-norepo-")));
  dirs.push(dir);
  const r = run(dir, "lock", "acquire", "x", "--timeout", "1");
  assert.equal(r.status, EXIT.NOT_A_REPO);
  assert.match(r.json.fix, /inside the repo/);
});

test("acquire then release works and the lock is free again", () => {
  const root = repo();
  const a = run(root, "lock", "acquire", "bun-check", "--holder", "a");
  assert.equal(a.status, 0, a.stderr);
  assert.equal(a.json.ok, true);
  assert.equal(a.json.holder, "a");
  assert.ok(existsSync(join(lockDir(root, "bun-check"), "holder.json")));
  const r = run(root, "lock", "release", "bun-check", "--holder", "a");
  assert.equal(r.status, 0);
  assert.equal(r.json.released, true);
  assert.equal(existsSync(join(lockDir(root, "bun-check"), "holder.json")), false);
  assert.equal(run(root, "lock", "release", "bun-check", "--holder", "a").json.released, false);
});

test("two waiters get the lock in the order that they came", async () => {
  const root = repo();
  assert.equal(run(root, "lock", "acquire", "q", "--holder", "h0").status, 0);
  const a = start(root, "lock", "acquire", "q", "--holder", "A", "--timeout", "30");
  assert.ok(await until(() => ticketCount(root, "q") === 1), "A took a ticket");
  const b = start(root, "lock", "acquire", "q", "--holder", "B", "--timeout", "30");
  assert.ok(await until(() => ticketCount(root, "q") === 2), "B took a ticket");

  // Nobody gets the lock while h0 holds it.
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(a.child.exitCode, null);
  assert.equal(b.child.exitCode, null);

  assert.equal(run(root, "lock", "release", "q", "--holder", "h0").status, 0);
  const ra = await a.done;
  assert.equal(ra.status, 0, ra.stderr);
  assert.equal(ra.json.holder, "A");
  assert.equal(b.child.exitCode, null, "B still waits while A holds");

  assert.equal(run(root, "lock", "release", "q", "--holder", "A").status, 0);
  const rb = await b.done;
  assert.equal(rb.status, 0, rb.stderr);
  assert.equal(rb.json.holder, "B");
  assert.ok(ra.at <= rb.at);
  assert.ok(rb.json.ticket > ra.json.ticket);
  assert.equal(run(root, "lock", "release", "q", "--holder", "B").json.released, true);
});

test("a hold with a dead pid is freed", () => {
  const root = repo();
  const dead = spawnSync("node", ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const pid = Number(dead.stdout);
  const dir = lockDir(root, "dead");
  mkdirSync(join(dir, "tickets"), { recursive: true });
  writeFileSync(join(dir, "holder.json"), JSON.stringify({ name: "dead", holder: "ghost", ticket: 1, pid, at: Date.now() }));
  const r = run(root, "lock", "acquire", "dead", "--holder", "me", "--timeout", "10");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.holder, "me");
  assert.match(r.json.freed.join(" "), /ghost/);
  assert.match(r.json.freed.join(" "), /dead/);
});

test("a repeat acquire by the same holder does not keep a hold with a dead pid", () => {
  const root = repo();
  const dead = Number(spawnSync("node", ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
  const live = process.pid;
  assert.equal(run(root, "lock", "acquire", "re", "--holder", "A", "--pid", String(dead)).status, 0);
  const again = run(root, "lock", "acquire", "re", "--holder", "A", "--pid", String(live), "--timeout", "10");
  assert.equal(again.status, 0, again.stderr);
  const hold = JSON.parse(readFileSync(join(lockDir(root, "re"), "holder.json"), "utf8"));
  assert.equal(hold.pid, live, "the hold has the live pid");
  // B must not free the hold of A and take the lock too.
  const b = run(root, "lock", "acquire", "re", "--holder", "B", "--timeout", "1");
  assert.equal(b.status, EXIT.TIMEOUT, b.stdout);
  assert.equal(b.json.heldBy.holder, "A");
  // A repeat acquire of a live hold is still reentrant.
  const live2 = run(root, "lock", "acquire", "re", "--holder", "A", "--pid", String(live));
  assert.equal(live2.status, 0, live2.stderr);
  assert.equal(live2.json.reentrant, true);
});

test("a hold older than the stale limit is freed", () => {
  const root = repo();
  const dir = lockDir(root, "old");
  mkdirSync(join(dir, "tickets"), { recursive: true });
  writeFileSync(join(dir, "holder.json"), JSON.stringify({ name: "old", holder: "slow", ticket: 1, pid: null, at: Date.now() - 60_000 }));
  const r = run(root, "lock", "acquire", "old", "--holder", "me", "--stale", "30", "--timeout", "10");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.json.freed.join(" "), /older than 30 s/);
  // A young hold is not freed.
  const young = run(root, "lock", "acquire", "old", "--holder", "other", "--stale", "30", "--timeout", "1");
  assert.equal(young.status, EXIT.TIMEOUT);
});

test("a waiter whose process died loses its place", () => {
  const root = repo();
  const dead = spawnSync("node", ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const dir = lockDir(root, "ghosts");
  mkdirSync(join(dir, "tickets"), { recursive: true });
  // The host name that the script reads is os.hostname(). Use it through node to match.
  const host = spawnSync("node", ["-p", "require('os').hostname()"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(dir, "tickets", "00000001.json"), JSON.stringify({ ticket: 1, holder: "ghost", pid: Number(dead.stdout), host, at: Date.now() }));
  const r = run(root, "lock", "acquire", "ghosts", "--holder", "me", "--timeout", "10");
  assert.equal(r.status, 0, r.stderr);
});

test("a timeout exits 4 with the holder and a fix, and drops the ticket", () => {
  const root = repo();
  assert.equal(run(root, "lock", "acquire", "busy", "--holder", "owner").status, 0);
  const t0 = Date.now();
  const r = run(root, "lock", "acquire", "busy", "--holder", "late", "--timeout", "1");
  assert.equal(r.status, EXIT.TIMEOUT);
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.heldBy.holder, "owner");
  assert.match(r.json.fix, /Do not loop|do not loop/i);
  assert.match(r.stderr, /^Fix: /m);
  assert.equal(ticketCount(root, "busy"), 0);
});

test("release refuses a hold of another holder", () => {
  const root = repo();
  assert.equal(run(root, "lock", "acquire", "mine", "--holder", "A", "--pid", String(process.pid)).status, 0);
  const r = run(root, "lock", "release", "mine", "--holder", "B");
  assert.equal(r.status, EXIT.REFUSED);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.heldBy.holder, "A");
  assert.ok(existsSync(join(lockDir(root, "mine"), "holder.json")), "the hold stays");
  // A matching pid also counts as the same holder.
  const byPid = run(root, "lock", "release", "mine", "--holder", "C", "--pid", String(process.pid));
  assert.equal(byPid.status, 0, byPid.stderr);
  assert.equal(byPid.json.released, true);
});

test("the default holder is the work tree, so release in a later command works", () => {
  const root = repo();
  assert.equal(run(root, "lock", "acquire", "wt").status, 0);
  assert.equal(run(root, "lock", "release", "wt").json.released, true);
});

test("port --open and --free wait for the wanted state", async () => {
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    assert.equal(await probePort(port), "open");
    const open = await start(tmpdir(), "port", String(port), "--open", "--timeout", "5").done;
    assert.equal(open.status, 0, open.stderr);
    assert.equal(open.json.state, "open");
    const busy = await start(tmpdir(), "port", String(port), "--free", "--timeout", "1").done;
    assert.equal(busy.status, EXIT.TIMEOUT);
    assert.match(busy.json.fix, /lsof -i/);

    const freeWait = start(tmpdir(), "port", String(port), "--free", "--timeout", "10");
    await new Promise((r) => setTimeout(r, 300));
    await new Promise((r) => server.close(r));
    const free = await freeWait.done;
    assert.equal(free.status, 0, free.stderr);
    assert.equal(free.json.state, "free");
  } finally {
    server.close();
  }
});

test("file waits until the file exists, and times out with exit 4", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wait-for-file-")));
  dirs.push(dir);
  const target = join(dir, "ready.txt");
  const waiting = start(dir, "file", target, "--timeout", "10");
  await new Promise((r) => setTimeout(r, 300));
  writeFileSync(target, "x");
  const r = await waiting.done;
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.path, target);
  const miss = run(dir, "file", join(dir, "never"), "--timeout", "1");
  assert.equal(miss.status, EXIT.TIMEOUT);
  assert.match(miss.json.fix, /Do not loop/);
});

test("parseArgs rejects a bad number", () => {
  assert.throws(() => parseArgs(["--timeout", "abc"]), /needs a number/);
  assert.throws(() => parseArgs(["--pid", "1.5"]), /whole number/);
  assert.deepEqual(parseArgs(["lock", "acquire", "x", "--timeout", "5"]).pos, ["lock", "acquire", "x"]);
});
