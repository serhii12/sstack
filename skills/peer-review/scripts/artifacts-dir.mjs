#!/usr/bin/env node
// artifacts-dir: prints the folder where the files of one task live: <git common dir>/sstack/<task>.
// Nothing in the git dir is ever committed, so these files never show in the working tree.
// All worktrees of a clone share the git common dir. The task name keeps tasks apart.
//
// Usage: node scripts/artifacts-dir.mjs <task>
//
// Exit codes: 0 printed the folder, 2 usage error, 3 not in a git repo.

import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** A task name is one safe folder name. */
export const validTask = (t) => typeof t === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(t) && !t.endsWith(".") && !t.endsWith(".lock") && !t.includes("..");

/** The git common dir of the repo that holds `cwd`, as an absolute path. Returns null outside a repo. */
export function gitCommonDir(cwd = ".") {
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** The folder of the task. Throws an Error with a `Fix:` hint for a bad name or a folder outside a repo. */
export function artifactsDir(task, cwd = ".") {
  if (!validTask(task)) throw new Error(`the task name ${JSON.stringify(String(task ?? ""))} is not valid. Fix: use letters, digits, dots, dashes and underscores, and start with a letter or digit.`);
  const common = gitCommonDir(cwd);
  if (!common) throw new Error("this folder is not in a git repo. Fix: run the command inside the repo.");
  return join(common, "sstack", task);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "-h" || args[0] === "--help") {
    console.log("Usage: node scripts/artifacts-dir.mjs <task>");
    process.exit(0);
  }
  if (args.length !== 1) {
    console.error("artifacts-dir: give one task name. Fix: node scripts/artifacts-dir.mjs <task>");
    process.exit(2);
  }
  try {
    console.log(artifactsDir(args[0]));
  } catch (e) {
    console.error(`artifacts-dir: ${e.message}`);
    process.exit(e.message.includes("not in a git repo") ? 3 : 2);
  }
}
