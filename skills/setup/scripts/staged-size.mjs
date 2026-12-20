#!/usr/bin/env node
// staged-size: refuses a commit that stages a file over a size cap. For use in `.stack/check`.
//
// It reads the staged files (`git diff --cached --name-only --diff-filter=ACM`) and takes the
// size from the staged blob, not from the working tree. Size in tokens is an estimate: bytes / 4,
// rounded up. A file with a NUL byte is binary and is skipped.
// The cap is a number that the user sets: `--max-tokens <n>` or the env var SSTACK_MAX_FILE_TOKENS.
// The flag wins over the env var. With no number set, the check is OFF: it prints nothing and exits 0.
//
// Usage: node staged-size.mjs [--max-tokens <n>] [repo]
// Exit 0 no cap is set, or no staged file is over the cap.
// Exit 1 a staged file is over the cap. Each one is printed with a Fix line.
// Exit 2 usage error: a bad number, an unknown flag, or not a git repo.
// Runs `git` with argument arrays only. No shell string is ever built.

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node staged-size.mjs [--max-tokens <n>] [repo]";

class UsageError extends Error {}

function fail(message) {
  throw new UsageError(message);
}

function parseCap(raw, where) {
  if (!/^[1-9][0-9]*$/.test(String(raw).trim())) {
    fail(`staged-size: ${where} must be a whole number above 0, not "${raw}". Fix: set a number such as 2000.`);
  }
  return Number(String(raw).trim());
}

/** Run the check. Returns the exit code. Never calls process.exit, so a test can import this file. */
export function main(args, env = process.env) {
  let cap = null;
  let repo = ".";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h") {
      process.stdout.write(`${USAGE}\nRefuses a staged file over the cap. Set the cap with --max-tokens or SSTACK_MAX_FILE_TOKENS. No number means off.\n`);
      return 0;
    } else if (a === "--max-tokens") {
      if (i + 1 >= args.length) fail("staged-size: --max-tokens needs a number. Fix: pass a number such as 2000.");
      cap = parseCap(args[++i], "--max-tokens");
    } else if (a.startsWith("--max-tokens=")) {
      cap = parseCap(a.slice("--max-tokens=".length), "--max-tokens");
    } else if (a.startsWith("-")) {
      fail(`staged-size: unknown flag ${a}. Fix: use only --max-tokens <n>.`);
    } else {
      repo = a;
    }
  }
  if (cap === null && env.SSTACK_MAX_FILE_TOKENS !== undefined && env.SSTACK_MAX_FILE_TOKENS !== "") {
    cap = parseCap(env.SSTACK_MAX_FILE_TOKENS, "SSTACK_MAX_FILE_TOKENS");
  }
  if (!existsSync(repo)) fail(`staged-size: ${repo} does not exist. Fix: pass the path of a git repo, or no path.`);
  if (cap === null) return 0;

  const cwd = resolve(repo);
  const run = (gitArgs, opts = {}) => spawnSync("git", gitArgs, { cwd, maxBuffer: 256 * 1024 * 1024, ...opts });

  const list = run(["diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"], { encoding: "utf8" });
  if (list.status !== 0) fail(`staged-size: could not read the staged files in ${cwd}. Fix: run it inside a git repo.`);

  const over = [];
  for (const path of list.stdout.split("\0").filter(Boolean)) {
    const blob = run(["show", `:${path}`]);
    if (blob.status !== 0) continue;
    const buf = blob.stdout;
    if (buf.includes(0)) continue;
    const tokens = Math.ceil(buf.length / 4);
    if (tokens > cap) over.push({ path, tokens });
  }

  for (const { path, tokens } of over) {
    process.stderr.write(`${path}: about ${tokens} tokens, the cap is ${cap}. Fix: split the file, or raise the cap.\n`);
  }
  return over.length > 0 ? 1 : 0;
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
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    process.stderr.write(`${e.message}\n${USAGE}\n`);
    process.exitCode = 2;
  }
}
