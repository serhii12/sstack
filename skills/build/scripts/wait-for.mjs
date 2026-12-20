#!/usr/bin/env node
// wait-for: waits for a lock, a TCP port or a file. Use it in place of a hand-written `until ...; do sleep N; done` loop.
//
// A hand-written loop has no order, no cap and no record. A fast poller can starve a slow one, and a stuck
// loop can run for hours. This script waits with a backoff, stops at a time limit, and prints one JSON object.
//
// Usage: node scripts/wait-for.mjs lock acquire <name> [--timeout <s>] [--holder <text>] [--pid <n>] [--stale <s>]
//        node scripts/wait-for.mjs lock release <name> [--holder <text>] [--pid <n>]
//        node scripts/wait-for.mjs port <n> --free|--open [--timeout <s>] [--host <host>]
//        node scripts/wait-for.mjs file <path> [--timeout <s>]
//
// Lock: a first-in first-out lock in <git common dir>/sstack/locks/<name>/. All worktrees of a clone share it.
//   tickets/<number>.json  one file for each waiter. The lowest live ticket is next in line.
//   holder.json            the hold. Only one process makes it, so two holders cannot exist.
// The holder text defaults to the path of the work tree, so `release` in a later command finds your hold.
// The script frees a hold when its pid is dead (only if you gave --pid at acquire) or when it is older
// than the stale limit (default 1800 s). A waiter whose process died loses its place.
// A lock with no holder is free. `release` of a lock that nobody holds is not an error.
//
// Backoff: the first check waits 100 ms. Each next wait is 1.5 times longer, up to 2 s.
// Default timeouts: lock 900 s, port 120 s, file 120 s. The largest timeout is 3600 s.
//
// Output: one JSON object on stdout. "ok" is true or false. A failure also has "error" and "fix".
// A failure prints the same fix on stderr, on a line that starts with "Fix:".
//
// Exit codes:
//   0  done (acquired, released, port in the wanted state, file found)
//   2  usage error
//   3  not in a git repo (lock commands)
//   4  timeout
//   5  release refused: another holder owns the lock

import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EXIT = { OK: 0, USAGE: 2, NOT_A_REPO: 3, TIMEOUT: 4, REFUSED: 5 };

const DEFAULT_TIMEOUT = { lock: 900, port: 120, file: 120 };
const MAX_TIMEOUT = 3600;
const DEFAULT_STALE = 1800;
const FIRST_WAIT_MS = 100;
const MAX_WAIT_MS = 2000;
const GROWTH = 1.5;

const HELP = `wait-for: wait for a lock, a TCP port or a file. Never write your own sleep loop.

Usage:
  node scripts/wait-for.mjs lock acquire <name> [--timeout <s>] [--holder <text>] [--pid <n>] [--stale <s>]
  node scripts/wait-for.mjs lock release <name> [--holder <text>] [--pid <n>]
  node scripts/wait-for.mjs port <n> --free|--open [--timeout <s>] [--host <host>]
  node scripts/wait-for.mjs file <path> [--timeout <s>]

lock acquire   Take a ticket, wait for your turn (first in, first out), take the lock. Prints JSON.
               The holder text defaults to the path of your work tree.
               Give --pid <n> with the pid of a process that lives as long as your work. Then a dead
               holder frees the lock. Without it, only the stale limit (--stale, default 1800 s) frees it.
lock release   Release your own hold. A hold of another holder stays, and the exit code is 5.
port           Wait until nothing listens on the port (--free) or something answers (--open).
file           Wait until the file exists.

Options:
  --timeout <s>  Seconds to wait. Defaults: lock 900, port 120, file 120. Largest 3600.
  -h, --help     Print this text.

Exit codes: 0 done, 2 usage error, 3 not in a git repo, 4 timeout, 5 release refused.
Output is one JSON object on stdout. A failure has "error" and "fix".`;

class UsageError extends Error {}

const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

function fail(code, error, fix, extra = {}) {
  out({ ok: false, ...extra, error, fix });
  process.stderr.write(`${error}\nFix: ${fix}\n`);
  process.exit(code);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Wait with a backoff until `check` returns a truthy value or the time is up. Returns the value, or null on timeout. */
export async function poll(check, timeoutSeconds) {
  const end = Date.now() + timeoutSeconds * 1000;
  let wait = FIRST_WAIT_MS;
  for (;;) {
    const value = await check();
    if (value) return value;
    const left = end - Date.now();
    if (left <= 0) return null;
    await sleep(Math.min(wait, left));
    wait = Math.min(Math.round(wait * GROWTH), MAX_WAIT_MS);
  }
}

/** The git common dir of the repo that holds `cwd`, as an absolute path. Returns null outside a repo. */
export function gitCommonDir(cwd = ".") {
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

function workTreeRoot(cwd = ".") {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : resolve(cwd);
}

/** A lock name is one safe folder name. */
export const validName = (t) => typeof t === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(t) && !t.endsWith(".") && !t.includes("..");

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Make a file with its whole content, or fail with EEXIST. The content is written first, then linked, so no reader sees half of it. */
function createExclusive(file, obj) {
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(obj)}\n`);
  try {
    linkSync(temp, file);
    return true;
  } catch (e) {
    if (e.code === "EEXIST") return false;
    throw e;
  } finally {
    rmSync(temp, { force: true });
  }
}

const lockPaths = (common, name) => {
  const dir = join(common, "sstack", "locks", name);
  return { dir, tickets: join(dir, "tickets"), holder: join(dir, "holder.json") };
};

const ticketFiles = (dir) => {
  try {
    return readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)).sort();
  } catch {
    return [];
  }
};

/** Free a hold whose pid is dead or whose age passes the stale limit. Returns the reason, or null when the hold stays. */
function freeStaleHold(paths, staleSeconds, now = Date.now()) {
  const hold = readJson(paths.holder);
  if (hold === null) return null;
  let reason = null;
  if (hold.pid != null && !pidAlive(hold.pid)) reason = `the holder pid ${hold.pid} is dead`;
  else if (typeof hold.at === "number" && now - hold.at > staleSeconds * 1000) reason = `the hold is older than ${staleSeconds} s`;
  if (reason === null) return null;
  // Rename first. Only one process wins the rename, so two waiters do not both free and then take the hold.
  const gone = `${paths.holder}.stale.${process.pid}.${Math.random().toString(36).slice(2)}`;
  try {
    renameSync(paths.holder, gone);
  } catch {
    return null;
  }
  rmSync(gone, { force: true });
  return `${reason}. Freed the hold of ${JSON.stringify(hold.holder ?? "unknown")}`;
}

async function lockAcquire(name, opts) {
  const common = gitCommonDir();
  if (!common) fail(EXIT.NOT_A_REPO, "this folder is not in a git repo.", "run the command inside the repo.");
  const paths = lockPaths(common, name);
  mkdirSync(paths.tickets, { recursive: true });
  const holder = opts.holder ?? workTreeRoot();
  const started = Date.now();
  const freed = [];

  // Take a ticket. A number that exists already means that another waiter was faster, so try the next number.
  let ticket = 0;
  for (;;) {
    const numbers = ticketFiles(paths.tickets).map((f) => Number.parseInt(f, 10));
    ticket = Math.max(0, ...numbers) + 1;
    const file = join(paths.tickets, `${String(ticket).padStart(8, "0")}.json`);
    if (createExclusive(file, { ticket, holder, pid: process.pid, host: hostname(), at: Date.now() })) break;
  }
  const ticketFile = join(paths.tickets, `${String(ticket).padStart(8, "0")}.json`);
  const dropTicket = () => rmSync(ticketFile, { force: true });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      dropTicket();
      process.exit(128 + ({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 })[signal]);
    });
  }

  const turn = () => {
    // Remove the tickets of dead waiters. A ticket with a pid on another host stays until the stale limit.
    for (const f of ticketFiles(paths.tickets)) {
      if (f === `${String(ticket).padStart(8, "0")}.json`) continue;
      const file = join(paths.tickets, f);
      const t = readJson(file);
      const dead = t !== null && t.host === hostname() && !pidAlive(t.pid);
      const old = t !== null && typeof t.at === "number" && Date.now() - t.at > opts.stale * 1000;
      if (dead || old) rmSync(file, { force: true });
    }
    const first = ticketFiles(paths.tickets)[0];
    if (first !== `${String(ticket).padStart(8, "0")}.json`) return null;
    const reason = freeStaleHold(paths, opts.stale);
    if (reason) freed.push(reason);
    const hold = { name, holder, ticket, pid: opts.pid ?? null, host: hostname(), at: Date.now() };
    return createExclusive(paths.holder, hold) ? hold : null;
  };

  // A repeat acquire by the same holder keeps the hold it has. First free a hold with a dead pid or
  // past the stale limit, also a hold of this holder. Else the hold keeps the dead pid, and another
  // waiter frees it and takes the lock while this holder still thinks it holds it.
  const freedFirst = freeStaleHold(paths, opts.stale);
  if (freedFirst) freed.push(freedFirst);
  const existing = readJson(paths.holder);
  if (existing !== null && existing.holder === holder) {
    dropTicket();
    out({ ok: true, action: "acquire", name, holder, ticket: existing.ticket, reentrant: true, waitedMs: 0, freed });
    return;
  }

  const hold = await poll(turn, opts.timeout);
  dropTicket();
  if (hold === null) {
    const current = readJson(paths.holder);
    fail(
      EXIT.TIMEOUT,
      `timed out after ${opts.timeout} s. The lock ${JSON.stringify(name)} is held by ${JSON.stringify(current?.holder ?? "unknown")}.`,
      "do not loop. Run the command again with a larger --timeout, or ask the owner of the holder to release it. If that holder is dead, the stale limit frees the lock in time.",
      { action: "acquire", name, holder, waitedMs: Date.now() - started, heldBy: current },
    );
  }
  out({ ok: true, action: "acquire", name, holder, ticket, waitedMs: Date.now() - started, freed });
}

function lockRelease(name, opts) {
  const common = gitCommonDir();
  if (!common) fail(EXIT.NOT_A_REPO, "this folder is not in a git repo.", "run the command inside the repo.");
  const paths = lockPaths(common, name);
  const hold = readJson(paths.holder);
  if (hold === null) {
    out({ ok: true, action: "release", name, released: false, note: "nobody holds this lock" });
    return;
  }
  const holder = opts.holder ?? workTreeRoot();
  const mine = hold.holder === holder || (opts.pid != null && hold.pid != null && hold.pid === opts.pid);
  if (!mine) {
    fail(EXIT.REFUSED, `the lock ${JSON.stringify(name)} is held by ${JSON.stringify(hold.holder)}, not by ${JSON.stringify(holder)}.`, "release only a lock that you took. Pass the same --holder or --pid as at acquire. If the holder is dead, wait for the stale limit to free the lock.", {
      action: "release",
      name,
      holder,
      heldBy: hold,
    });
  }
  rmSync(paths.holder, { force: true });
  out({ ok: true, action: "release", name, holder, released: true });
}

/** One try to connect. Returns "open" when something answers, "free" when the port refuses, else "unknown". */
export function probePort(port, host = "127.0.0.1") {
  return new Promise((done) => {
    const socket = connect({ port, host });
    socket.setTimeout(1000);
    socket.once("connect", () => {
      socket.destroy();
      done("open");
    });
    socket.once("timeout", () => {
      socket.destroy();
      done("unknown");
    });
    socket.once("error", (e) => {
      socket.destroy();
      done(e.code === "ECONNREFUSED" ? "free" : "unknown");
    });
  });
}

async function waitPort(port, want, opts) {
  const started = Date.now();
  const state = await poll(async () => ((await probePort(port, opts.host)) === want ? want : null), opts.timeout);
  if (state === null) {
    fail(EXIT.TIMEOUT, `timed out after ${opts.timeout} s. Port ${port} did not become ${want}.`, want === "free" ? `find the process with lsof -i :${port}. Stop your own process, or pick another port.` : `check that the server started. Read its log. Do not loop.`, {
      action: "port",
      port,
      want,
      waitedMs: Date.now() - started,
    });
  }
  out({ ok: true, action: "port", port, state, waitedMs: Date.now() - started });
}

async function waitFile(path, opts) {
  const started = Date.now();
  const found = await poll(() => existsSync(path), opts.timeout);
  if (!found) {
    fail(EXIT.TIMEOUT, `timed out after ${opts.timeout} s. The file ${path} did not appear.`, "check the process that should make it. Read its log. Do not loop.", { action: "file", path, waitedMs: Date.now() - started });
  }
  out({ ok: true, action: "file", path, waitedMs: Date.now() - started });
}

/** Split the arguments into positional words and options. Throws UsageError for a bad option. */
export function parseArgs(argv) {
  const pos = [];
  const o = { timeout: null, holder: null, pid: null, stale: DEFAULT_STALE, host: "127.0.0.1", free: false, open: false, help: false };
  const number = (flag, value, { min = 1, integer = false } = {}) => {
    const n = Number(value);
    if (value === undefined || value === "" || !Number.isFinite(n) || n < min || (integer && !Number.isInteger(n))) {
      throw new UsageError(`${flag} needs a number of ${min} or more${integer ? " (a whole number)" : ""}.`);
    }
    return n;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--free") o.free = true;
    else if (a === "--open") o.open = true;
    else if (a === "--timeout") o.timeout = number(a, argv[++i]);
    else if (a === "--stale") o.stale = number(a, argv[++i]);
    else if (a === "--pid") o.pid = number(a, argv[++i], { integer: true });
    else if (a === "--holder") {
      o.holder = argv[++i];
      if (!o.holder) throw new UsageError("--holder needs a text.");
    } else if (a === "--host") {
      o.host = argv[++i];
      if (!o.host) throw new UsageError("--host needs a host name.");
    } else if (a.startsWith("-") && a.length > 1) throw new UsageError(`unknown option ${a}.`);
    else pos.push(a);
  }
  if (o.timeout !== null && o.timeout > MAX_TIMEOUT) throw new UsageError(`--timeout is at most ${MAX_TIMEOUT} seconds. A longer wait means that something is wrong.`);
  return { pos, o };
}

export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    fail(EXIT.USAGE, e.message, "run the script with --help to see the options.");
  }
  const { pos, o } = parsed;
  if (o.help) {
    process.stdout.write(`${HELP}\n`);
    process.exit(EXIT.OK);
  }
  if (pos.length === 0) fail(EXIT.USAGE, "no subcommand.", "run the script with --help to see the usage. Use lock, port or file.");
  const usage = (msg) => fail(EXIT.USAGE, msg, "run the script with --help to see the usage.");
  const [kind, ...rest] = pos;
  const withTimeout = (k) => ({ ...o, timeout: o.timeout ?? DEFAULT_TIMEOUT[k] });

  if (kind === "lock") {
    const [verb, name, ...extra] = rest;
    if (verb !== "acquire" && verb !== "release") usage(`lock needs acquire or release, not ${JSON.stringify(verb ?? "")}.`);
    if (!validName(name) || extra.length > 0) usage(`the lock name ${JSON.stringify(name ?? "")} is not valid. Use letters, digits, dots, dashes and underscores, and start with a letter or digit.`);
    if (verb === "acquire") await lockAcquire(name, withTimeout("lock"));
    else lockRelease(name, o);
  } else if (kind === "port") {
    const [value, ...extra] = rest;
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || extra.length > 0) usage(`port needs one number from 1 to 65535, not ${JSON.stringify(value ?? "")}.`);
    if (o.free === o.open) usage("port needs exactly one of --free or --open.");
    await waitPort(port, o.free ? "free" : "open", withTimeout("port"));
  } else if (kind === "file") {
    if (rest.length !== 1) usage("file needs one path.");
    await waitFile(resolve(rest[0]), withTimeout("file"));
  } else {
    usage(`unknown subcommand ${JSON.stringify(kind)}. Use lock, port or file.`);
  }
}

/** True when this file is the script that node started. Compares real paths, so a symlink to it still runs. */
function isMain(url) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

if (isMain(import.meta.url)) {
  await main(process.argv.slice(2));
}
