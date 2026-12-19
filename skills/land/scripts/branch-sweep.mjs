#!/usr/bin/env node
// branch-sweep: keeps the open agent pull requests current with the default branch. No agent runs here.
//
// The rebase workflow (templates/github/agent-rebase.yml) runs this script each night. For each open
// pull request from a branch with the prefix (default `agent/`) in this repo, it runs
// `gh pr update-branch <n>`. That merges the base branch into the pull request branch. The stack never
// rebases a pushed branch, so this is a merge and never a force push.
//   - It skips a draft, a pull request not updated for --max-age-days days (default 14), and a pull
//     request that has the label `agent-rework` (a rework run is on it) or `agent-blocked` (a person has it).
//   - If the merge conflicts and --rework is true, it adds the label `agent-rework` and posts a comment.
//     The rework job then resolves the conflict. With --rework false, it adds `agent-blocked` and posts
//     a comment, and a person resolves the conflict.
//   - Any other gh failure is printed and counted. It never stops the sweep.
// It prints one line for each pull request. The branch names and titles are data. They print JSON-quoted.
//
// Usage: node scripts/branch-sweep.mjs [--max-age-days <n>] [--prefix <branch prefix>] [--rework <true|false>] [--dry-run]
//
// Exit codes:
//   0  the sweep ran (conflicts and skips are normal)
//   1  at least one pull request failed with an error that is not a conflict
//   2  usage error
//   3  the list of pull requests cannot be read

import { spawnSync } from "node:child_process";
import { isMain, msg, quoteName } from "./land-lib.mjs";

const USAGE = "Usage: node scripts/branch-sweep.mjs [--max-age-days <n>] [--prefix <branch prefix>] [--rework <true|false>] [--dry-run]";
export const EXIT = { ok: 0, failed: 1, usage: 2, data: 3 };
export const REWORK_LABEL = "agent-rework";
export const BLOCKED_LABEL = "agent-blocked";
const DAY = 86400000;

class UsageError extends Error {}

export function parseArgs(argv) {
  const o = { maxAgeDays: 14, prefix: "agent/", rework: false, dryRun: false, help: false };
  const need = (i, name) => {
    if (argv[i + 1] === undefined) throw new UsageError(`${name} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--prefix") o.prefix = need(i++, a);
    else if (a === "--max-age-days") {
      const v = need(i++, a);
      if (!/^[1-9]\d*$/.test(v)) throw new UsageError("--max-age-days takes a whole number above 0");
      o.maxAgeDays = Number(v);
    } else if (a === "--rework") {
      const v = need(i++, a);
      if (v !== "true" && v !== "false") throw new UsageError("--rework takes true or false");
      o.rework = v === "true";
    } else throw new UsageError(`unknown argument ${JSON.stringify(a)}`);
  }
  if (o.prefix === "") throw new UsageError("--prefix must not be empty");
  return o;
}

/** Run gh with an argument list. Never a shell string. */
export function runGh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", timeout: 120000, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", GH_PAGER: "cat" } });
  if (r.error) return { ok: false, out: "", err: r.error.code === "ENOENT" ? "gh is not installed" : r.error.message };
  return { ok: r.status === 0, out: String(r.stdout ?? ""), err: String(r.stderr ?? "").trim() };
}

/** The decision for one pull request before any call: "skip: <why>" or null. */
export function skipReason(pr, { prefix, maxAgeDays, now }) {
  const labels = (pr.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name));
  if (!String(pr.headRefName ?? "").startsWith(prefix)) return "not-agent";
  if (pr.isCrossRepository) return "fork";
  if (pr.isDraft) return "draft";
  if (labels.includes(REWORK_LABEL)) return "rework-running";
  if (labels.includes(BLOCKED_LABEL)) return "blocked";
  const t = Date.parse(pr.updatedAt);
  if (!Number.isFinite(t)) return "no-date";
  if (now - t > maxAgeDays * DAY) return `older than ${maxAgeDays} days`;
  return null;
}

export const isConflict = (text) => /conflict/i.test(text);

export function sweep(o, { gh = runGh, now = Date.now(), out = (s) => process.stdout.write(s + "\n") } = {}) {
  const list = gh(["pr", "list", "--state", "open", "--limit", "200", "--json", "number,headRefName,updatedAt,isDraft,isCrossRepository,labels"]);
  let prs;
  try {
    if (!list.ok) throw new Error(list.err);
    prs = JSON.parse(list.out);
    if (!Array.isArray(prs)) throw new Error("the list is not an array");
  } catch (e) {
    out(msg(`Cannot read the open pull requests (${String(e.message).slice(0, 200)})`, "check gh auth status and the token, then run again"));
    return EXIT.data;
  }
  let failed = 0;
  const counts = { updated: 0, conflict: 0, skipped: 0 };
  for (const pr of prs) {
    const why = skipReason(pr, { ...o, now });
    const name = `#${pr.number} ${quoteName(pr.headRefName)}`;
    if (why === "not-agent") continue;
    if (why !== null) {
      counts.skipped++;
      out(`SKIP ${name}: ${why}`);
      continue;
    }
    if (o.dryRun) {
      out(`WOULD UPDATE ${name}`);
      continue;
    }
    const r = gh(["pr", "update-branch", String(pr.number)]);
    if (r.ok) {
      counts.updated++;
      out(`UPDATED ${name}`);
      continue;
    }
    if (!isConflict(r.err)) {
      failed++;
      out(`ERROR ${name}: ${quoteName(r.err.split("\n").pop(), 200)}`);
      continue;
    }
    counts.conflict++;
    const label = o.rework ? REWORK_LABEL : BLOCKED_LABEL;
    const body = o.rework
      ? "The nightly sweep tried to merge the base branch into this branch, and it conflicts. The label `agent-rework` is set, so the rework job resolves the conflict. It keeps the changes of this pull request."
      : "The nightly sweep tried to merge the base branch into this branch, and it conflicts. A person must resolve the conflict. Remove the label `agent-blocked` when the branch is current, so the sweep takes it again.";
    const a = gh(["pr", "edit", String(pr.number), "--add-label", label]);
    const c = a.ok ? gh(["pr", "comment", String(pr.number), "--body", body]) : a;
    if (!a.ok || !c.ok) failed++;
    out(`CONFLICT ${name}: ${a.ok && c.ok ? `label ${label} added` : `could not label or comment (${quoteName(c.err.split("\n").pop(), 200)})`}`);
  }
  out(`SWEEP ${counts.updated} updated, ${counts.conflict} conflict, ${counts.skipped} skipped, ${failed} failed.`);
  return failed > 0 ? EXIT.failed : EXIT.ok;
}

export function main(argv, deps = {}) {
  const err = deps.err ?? ((s) => process.stderr.write(s + "\n"));
  try {
    const o = parseArgs(argv);
    if (o.help) {
      (deps.out ?? ((s) => process.stdout.write(s + "\n")))(USAGE);
      return EXIT.ok;
    }
    return sweep(o, deps);
  } catch (e) {
    if (e instanceof UsageError) {
      err(`branch-sweep: ${e.message}. ${USAGE}`);
      return EXIT.usage;
    }
    throw e;
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`branch-sweep: ${msg(`unexpected error (${String(e?.message).slice(0, 200)})`, "report this bug with the command that you ran")}\n`);
    process.exitCode = 3;
  }
}
