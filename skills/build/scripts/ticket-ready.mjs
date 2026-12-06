#!/usr/bin/env node
// ticket-ready: checks that every blocker of one LOCAL ticket is closed.
//
// The ticket format is in skills/tickets/TICKET-FORMAT.md. The `Blocked by:` line says
// `none` or names ticket files, separated by commas. The line parser and the fence scanner are
// copies of the ones in skills/tickets/scripts/tickets-lint.mjs, because a skill ships only its own
// folder. The checks are new code.
//
// A blocker counts as closed only when it has exactly one `Status:` line and that line says
// `closed`. Two or more lines (a stale copy, or one in a comment or indented code) count as open.
//
// Tracker tickets (GitHub, GitLab) are not read here. The `build` skill checks those by hand.
//
// The skill folder ships to projects. So this file runs from the project root as
//   node .agents/skills/build/scripts/ticket-ready.mjs <ticket file>
// In the stack repo, the path is skills/build/scripts/ticket-ready.mjs.
//
// A blocker name is a path that starts in the folder of the ticket file. A bare file name
// names a ticket in the same folder. A name with a folder part, such as `../other/01-a.md`,
// names a ticket in another folder.
//
// The base ref is the default branch of `origin`. In the folder of the blocker, the check uses the
// first ref that resolves to a commit: the target of `origin/HEAD`, then `origin/main`, then
// `origin/master`. A message names the ref that the check used, when one resolves.
//
// A closed blocker is done only when its work is in the base ref. `/build` closes a local ticket when
// the branch is built, before anybody merges it, and writes `Built on branch <b>, last commit <sha>.`
// under `## Comments`. So when a closed blocker has that line, the check runs
// `git merge-base --is-ancestor <sha> <base ref>` in the folder of the blocker. A squash or rebase
// merge leaves the commit out of the base ref. Then a line that starts with `Merged` marks the blocker
// done. A closed blocker with no `Built on branch` line was closed by a person and counts as done.
// When no base ref resolves, git cannot tell if the commit is merged, so the blocker counts as not done.
// Run `git fetch origin` first, or the check reads an old base ref.
//
// Exit codes:
//   0  ready: the ticket has no blocker, or every blocker is closed and its work is in the base ref
//   1  a blocker is open (its `Status:` line is missing or is not `closed`), or it is closed and its
//      built commit is not in the base ref, or no base ref resolves
//   2  usage error
//   3  a blocker file is missing or cannot be read
//   4  the ticket file cannot be read, or its `Blocked by:` line is empty, mixed or repeated
//   5  the ticket has no `Blocked by:` line, so no check ran

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node .agents/skills/build/scripts/ticket-ready.mjs <ticket file>";
// The next three patterns match the forms that skills/tickets/scripts/tickets-lint.mjs accepts.
// A line can start with a list marker and can bold the key. The key is not case sensitive.
const BLOCKED_BY = /^\s*(?:[-*]\s+)?(?:\*\*)?Blocked by:(?:\*\*)?\s*(.*\S|)\s*$/i;
const STATUS = /^\s*(?:[-*]\s+)?(?:\*\*)?Status:(?:\*\*)?\s*(.*\S|)\s*$/i;
const NONE = /^none(?:\s*\([^)]*\))?\.?$/i;
// The close line that skills/build/SKILL.md step 9 writes, and a line that records a merge by hand.
const BUILT = /^\s*(?:[-*]\s+)?Built on branch\s+(\S+?),?\s+(?:last\s+)?commit\s+`?([0-9a-f]{7,40})`?/i;
const MERGED = /^\s*(?:[-*]\s+)?Merged\b/i;

export const EXIT = { READY: 0, OPEN: 1, USAGE: 2, BLOCKER_UNREADABLE: 3, TICKET_UNREADABLE: 4, NO_LINE: 5 };

/**
 * Lines outside fenced code blocks, with their line numbers.
 * A fence opens with 3 or more backticks or tildes. It closes only on a line of the same
 * character, at least as long, with nothing after it.
 */
function proseLines(text) {
  const raw = text.split(/\r?\n/);
  let open = null;
  const out = [];
  raw.forEach((t, i) => {
    const m = t.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (open === null) {
      if (m && !(m[1][0] === "`" && m[2].includes("`"))) open = { ch: m[1][0], len: m[1].length };
      else out.push({ n: i + 1, t });
      return;
    }
    if (m && m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === "") open = null;
  });
  return out;
}

/** One entry of a `Blocked by:` list, reduced to a path. */
function entryTarget(entry) {
  let e = entry.trim().replace(/^`+|`+$/g, "").trim();
  const link = e.match(/^\[[^\]]*\]\(([^)\s]+)\)$/);
  if (link) e = link[1];
  return e.replace(/^\.\//, "");
}

/**
 * Read the `Blocked by:` line of a ticket text.
 * Returns { kind: "none" | "list" | "missing" | "bad", blockers, why }.
 */
export function parseBlockedBy(text) {
  const lines = proseLines(text).filter((l) => BLOCKED_BY.test(l.t));
  if (lines.length === 0) return { kind: "missing", blockers: [], why: "" };
  if (lines.length > 1) return { kind: "bad", blockers: [], why: `the ticket has ${lines.length} \`Blocked by:\` lines (lines ${lines.map((l) => l.n).join(", ")})` };
  const value = lines[0].t.match(BLOCKED_BY)[1].trim();
  if (value === "") return { kind: "bad", blockers: [], why: `\`Blocked by:\` on line ${lines[0].n} is empty` };
  if (NONE.test(value)) return { kind: "none", blockers: [], why: "" };
  const blockers = [];
  for (const entry of value.split(/\s*,\s*/)) {
    const target = entryTarget(entry);
    if (target === "" || NONE.test(target)) {
      return { kind: "bad", blockers: [], why: `\`Blocked by:\` on line ${lines[0].n} mixes \`none\` or an empty entry with ticket names` };
    }
    blockers.push(target);
  }
  return { kind: "list", blockers, why: "" };
}

/** The `Status:` lines outside code blocks: { n, value } for each. */
export function statusLines(text) {
  return proseLines(text)
    .filter((x) => STATUS.test(x.t))
    .map((x) => ({ n: x.n, value: x.t.match(STATUS)[1].trim() }));
}

/** The value of the only `Status:` line outside code blocks, or null when there is none or more than one. */
export function parseStatus(text) {
  const lines = statusLines(text);
  return lines.length === 1 ? lines[0].value : null;
}

/** The branch and commit of the last `Built on branch` line outside code blocks, or null. */
export function parseBuilt(text) {
  const lines = proseLines(text).filter((l) => BUILT.test(l.t));
  if (lines.length === 0) return null;
  const m = lines[lines.length - 1].t.match(BUILT);
  return { branch: m[1], commit: m[2] };
}

/** True when a line outside code blocks starts with `Merged`. */
export function saysMerged(text) {
  return proseLines(text).some((l) => MERGED.test(l.t));
}

// The base refs to try when `origin/HEAD` does not resolve. This order is the same as in
// skills/land/scripts/land-risk.mjs. It is a copy, because a skill ships only its own folder.
const FALLBACK_BASES = ["origin/main", "origin/master"];
export const BASES_TRIED = "the target of `origin/HEAD`, `origin/main` and `origin/master`";

const firstLine = (r) => (r.stderr ?? "").trim().split(/\r?\n/)[0] || `git exit ${r.status}`;

/**
 * The default branch ref of `origin`, seen from `dir`. Returns { ref } or { ref: null, why }.
 * It takes the first ref that resolves to a commit: the target of `origin/HEAD`, `origin/main`, `origin/master`.
 */
export function baseRef(dir) {
  const sym = spawnSync("git", ["-C", dir, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { encoding: "utf8" });
  if (sym.error) return { ref: null, why: `git did not run (${sym.error.message})` };
  // Exit 1 means that `origin/HEAD` is not a symbolic ref. Any other failure means that git cannot read the repo.
  if (sym.status !== 0 && sym.status !== 1) return { ref: null, why: `git cannot find a base ref (${firstLine(sym)})` };
  const target = sym.status === 0 ? sym.stdout.trim() : "";
  for (const c of [...new Set([target, ...FALLBACK_BASES])].filter((c) => c !== "")) {
    const ok = spawnSync("git", ["-C", dir, "rev-parse", "--verify", "--quiet", `${c}^{commit}`], { encoding: "utf8" });
    if (ok.status === 0) return { ref: c };
  }
  return { ref: null, why: `no base ref resolves (tried ${BASES_TRIED})` };
}

/**
 * Is the commit in the base ref? Runs git in `dir`.
 * Returns { merged: true, base } or { merged: false, base, why }. `base` is null when no base ref resolves.
 */
export function inBase(dir, commit) {
  const b = baseRef(dir);
  if (b.ref === null) return { merged: false, base: null, why: `git cannot tell if that commit is merged, because ${b.why}` };
  const base = b.ref;
  const r = spawnSync("git", ["-C", dir, "merge-base", "--is-ancestor", commit, base], { encoding: "utf8" });
  if (r.error) return { merged: false, base, why: `git did not run (${r.error.message})` };
  if (r.status === 0) return { merged: true, base };
  if (r.status === 1) return { merged: false, base, why: `that commit is not in \`${base}\`` };
  return { merged: false, base, why: `git cannot tell if that commit is in \`${base}\` (${firstLine(r)})` };
}

/**
 * Check one ticket file. Returns { code, messages, closed }.
 * `messages` are lines in the form "<what failed>. Fix: <what to do>."
 */
export function checkTicket(ticketArg) {
  const ticketPath = resolve(ticketArg);
  let text;
  try {
    text = readFileSync(ticketPath, "utf8");
  } catch (e) {
    return {
      code: EXIT.TICKET_UNREADABLE,
      messages: [`Cannot read the ticket ${ticketPath} (${e.code ?? e.message}). Fix: pass the path of an existing ticket file.`],
      closed: 0,
    };
  }
  const parsed = parseBlockedBy(text);
  if (parsed.kind === "missing") {
    return {
      code: EXIT.NO_LINE,
      messages: [`The ticket ${ticketPath} has no \`Blocked by:\` line, so no blocker check ran. Fix: add \`Blocked by: none\` or the blocker file names.`],
      closed: 0,
    };
  }
  if (parsed.kind === "bad") {
    return {
      code: EXIT.TICKET_UNREADABLE,
      messages: [`Cannot read the blockers of ${ticketPath}: ${parsed.why}. Fix: keep one \`Blocked by:\` line with \`none\` or a comma-separated list of ticket files.`],
      closed: 0,
    };
  }
  const dir = dirname(ticketPath);
  const missing = [];
  const open = [];
  let closed = 0;
  for (const name of parsed.blockers) {
    const file = resolve(dir, name);
    let btext;
    try {
      btext = readFileSync(file, "utf8");
    } catch (e) {
      missing.push(`Blocker ${name} cannot be read at ${file} (${e.code ?? e.message}). Fix: correct the name, or run \`node .agents/skills/tickets/scripts/tickets-lint.mjs\`.`);
      continue;
    }
    const statuses = statusLines(btext);
    if (statuses.length > 1) {
      open.push(`Blocker ${name} counts as open, because it has ${statuses.length} \`Status:\` lines (lines ${statuses.map((l) => l.n).join(", ")}). Fix: keep one \`Status:\` line in ${name}, then run this check again.`);
      continue;
    }
    const status = parseStatus(btext);
    if (status !== null && status.toLowerCase() === "closed") {
      const built = parseBuilt(btext);
      if (built === null || saysMerged(btext)) {
        closed++;
        continue;
      }
      const m = inBase(dirname(file), built.commit);
      if (m.merged) {
        closed++;
        continue;
      }
      const squash = `After a squash merge, add a line \`Merged in <sha>.\` under \`## Comments\` of ${name}.`;
      if (m.base === null) {
        open.push(`Blocker ${name} is built on branch ${built.branch} at commit ${built.commit}, but ${m.why}. So it counts as not merged. Fix: in the repo of the blocker, make sure that the remote \`origin\` exists. Then run \`git fetch origin\` and \`git remote set-head origin --auto\`, and run this check again. ${squash}`);
        continue;
      }
      const into = m.base.replace(/^origin\//, "");
      open.push(`Blocker ${name} is built on branch ${built.branch} at commit ${built.commit}, but ${m.why}. So its work is not in the base of a new task branch. Fix: merge ${built.branch} into ${into}, run \`git fetch origin\`, then run this check again. ${squash}`);
      continue;
    }
    const seen = status === null ? "it has no `Status:` line" : `its \`Status:\` line says \`${status}\``;
    open.push(`Blocker ${name} is still open, because ${seen}. Fix: build or close ${name}, then run this check again.`);
  }
  if (missing.length > 0) return { code: EXIT.BLOCKER_UNREADABLE, messages: [...missing, ...open], closed };
  if (open.length > 0) return { code: EXIT.OPEN, messages: open, closed };
  return { code: EXIT.READY, messages: [], closed };
}

function main(argv) {
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(USAGE);
    return EXIT.READY;
  }
  if (argv.length !== 1 || argv[0].startsWith("-") || argv[0] === "") {
    console.error(`Usage error: this script needs exactly one ticket file path. Fix: run it as shown below.\n${USAGE}`);
    return EXIT.USAGE;
  }
  const r = checkTicket(argv[0]);
  for (const m of r.messages) console.error(m);
  if (r.code === EXIT.READY) {
    console.log(r.closed === 0 ? "Ready. The ticket has no blocker." : `Ready. ${r.closed} blocker(s) closed.`);
  }
  return r.code;
}

/** True when this file is the script that node started. Compares real paths, so a symlink to it still runs. */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
