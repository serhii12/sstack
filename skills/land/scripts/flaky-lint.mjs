#!/usr/bin/env node
// flaky-lint: checks the quarantine of flaky tests against skills/land/SKILL.md.
//
// The quarantine is a folder with one markdown file for each test (default docs/agents/flaky/).
// Two branches that each add a flaky test add two different files, so the quarantine never makes a
// merge conflict. The older single file (default docs/agents/flaky.md) is still read.
// An entry is a markdown table row or list item with five fields in this order, separated by `|`:
// test path, added date, owner, exit date, reason.
//   | Test | Added | Owner | Exit | Reason |
//   - tests/a.test.mjs | 2026-12-01 | @kim | 2026-12-15 | times out on a slow disk
//
//   field         each of the five fields is present
//   path          the test path is relative, stays inside `--root` and exists
//   date          added and exit dates are real `yyyy-mm-dd` dates
//   window        the exit date is not before the added date and at most 30 days after it
//   expired       the exit date has not passed (compared with `--today`, default today)
//   duplicate     each test path appears once, in the file and the folder together
//   one-entry     each file in the folder holds exactly one entry
//   server-error  the reason names no server error (an HTTP status from 500 to 599). A server error
//                 is a real failure, never a flake.
//
// Usage (from project root):
//   node scripts/flaky-lint.mjs [--root <dir>] [--dir <path>] [--file <path>] [--today <yyyy-mm-dd>]
// With no `--root`, the root is the top folder of the git repo of the working folder, or the working
// folder outside a git repo. So a run from the skill folder still reads the quarantine of the project.
// A missing file and a missing folder are clean. Exit 0 clean, 1 problems found, 2 usage or read error.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node scripts/flaky-lint.mjs [--root <dir>] [--dir <path>] [--file <path>] [--today <yyyy-mm-dd>]";
export const DEFAULT_FILE = "docs/agents/flaky.md";
export const DEFAULT_DIR = "docs/agents/flaky";
export const MAX_DAYS = 30;
export const FIELDS = ["path", "added", "owner", "exit", "reason"];

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// A server error in the reason: a 5xx status next to a status word, or the name of a 5xx status.
// "500 ms" is a time, not a status, so a bare number does not match.
const SERVER_ERROR_RE = /\b(?:status|http|code|error|returned|returns|answered|answers|got|with)\s*:?\s*5\d\d\b|\b5\d\d\s+(?:error|response|status|internal|bad gateway|service unavailable|gateway timeout)\b|server error|bad gateway|service unavailable|gateway timeout/i;

/** True when the text names a server error (an HTTP status from 500 to 599). */
export const namesServerError = (text) => SERVER_ERROR_RE.test(String(text));

export class FlakyLintError extends Error {}

/** Days since epoch for a valid yyyy-mm-dd, else null. */
export function dayNumber(s) {
  const m = DATE_RE.exec(String(s).trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return Math.round(t / 86400000);
}

function todayString() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function cleanCell(s) {
  return s.trim().replace(/^`+|`+$/g, "").trim();
}

/** Split text into entries: { line, cells[] }. Skips code fences, headings, header and separator rows. */
export function parseEntries(text) {
  const raw = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
  const entries = [];
  let fence = null;
  raw.forEach((t, i) => {
    const line = t.trim();
    const fm = /^(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (fm && fm[1][0] === fence.ch && fm[1].length >= fence.len) fence = null;
      return;
    }
    if (fm) {
      fence = { ch: fm[1][0], len: fm[1].length };
      return;
    }
    let body = null;
    if (line.startsWith("|")) {
      body = line.replace(/^\|/, "").replace(/\|$/, "");
      if (/^[\s:|-]+$/.test(body)) return; // separator row
    } else if (/^[-*]\s+\S/.test(line)) {
      body = line.replace(/^[-*]\s+/, "");
    }
    if (body === null) return;
    const cells = body.split("|").map(cleanCell);
    if (/^(test|path|test path)$/i.test(cells[0]) && !DATE_RE.test(cells[1] ?? "")) return; // header row
    entries.push({ line: i + 1, cells });
  });
  return entries;
}

function pathError(rawPath, rootDir) {
  const p = rawPath;
  if (isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p)) return `absolute path \`${p}\` is not allowed`;
  const full = resolve(rootDir, p);
  const rel = relative(rootDir, full);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return `path \`${p}\` leaves the project root`;
  try {
    if (!statSync(full).isFile()) return `path \`${p}\` is not a file`;
    const real = relative(realpathSync(rootDir), realpathSync(full));
    if (real === ".." || real.startsWith(`..${sep}`) || isAbsolute(real)) return `path \`${p}\` links outside the project root`;
  } catch {
    return `path \`${p}\` does not exist`;
  }
  return null;
}

/**
 * Check the text of one quarantine file. Returns { entries, problems }.
 * `seen` maps each test path to where it was first listed. Share one map across files to find a
 * test that two files list. `file` names this file in a duplicate message.
 */
export function checkFlaky(text, { root = ".", today = todayString(), seen = new Map(), file = null } = {}) {
  const rootDir = resolve(root);
  const todayN = dayNumber(today);
  const problems = [];
  const add = (line, rule, message, fix) => problems.push({ line, rule, message, fix });
  const entries = parseEntries(text);

  for (const e of entries) {
    const [path, added, owner, exit, ...rest] = e.cells;
    const reason = rest.join(" | ").trim();
    const vals = { path, added, owner, exit, reason };
    let complete = true;
    for (const f of FIELDS) {
      if (!vals[f]) {
        complete = false;
        add(e.line, "field", `entry is missing the ${f}`, `write all five fields: ${FIELDS.join(" | ")}.`);
      }
    }
    if (path) {
      const err = pathError(path, rootDir);
      if (err) add(e.line, "path", err, "write the path of an existing test file, relative to the project root. Remove the entry if the test is gone.");
      if (seen.has(path)) {
        const first = seen.get(path);
        const where = first.file === file ? `line ${first.line}` : `${first.file}:${first.line}`;
        add(e.line, "duplicate", `test \`${path}\` is already listed at ${where}`, "keep one entry for each test.");
      } else seen.set(path, { file, line: e.line });
    }
    if (reason && namesServerError(reason)) {
      add(e.line, "server-error", "the reason names a server error, and a server error is a real failure, not a flake", "remove the entry. Report the server error as a real failure.");
    }
    const addN = added ? dayNumber(added) : null;
    const exitN = exit ? dayNumber(exit) : null;
    if (added && addN === null) add(e.line, "date", `added date \`${added}\` is not a valid yyyy-mm-dd date`, "write the date as yyyy-mm-dd.");
    if (exit && exitN === null) add(e.line, "date", `exit date \`${exit}\` is not a valid yyyy-mm-dd date`, "write the date as yyyy-mm-dd.");
    if (addN !== null && exitN !== null) {
      if (exitN < addN) add(e.line, "window", `exit date \`${exit}\` is before the added date \`${added}\``, "set an exit date after the added date.");
      else if (exitN - addN > MAX_DAYS) add(e.line, "window", `exit date \`${exit}\` is ${exitN - addN} days after the added date \`${added}\`, over the ${MAX_DAYS} day limit`, `set an exit date at most ${MAX_DAYS} days after the added date.`);
    }
    if (addN !== null && todayN !== null && addN > todayN) {
      add(e.line, "date", `added date \`${added}\` is after today`, "write the date when the test went into the quarantine. A date in the future would keep the entry past its window.");
    }
    if (exitN !== null && todayN !== null && exitN < todayN) {
      add(e.line, "expired", `exit date \`${exit}\` has passed`, "fix the test and remove the entry, or hand the test to a person. Do not extend the date.");
    }
    void complete;
  }
  problems.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
  return { entries: entries.length, problems };
}

function readText(full, name) {
  try {
    if (!statSync(full).isFile()) throw new Error("not a file");
    return readFileSync(full, "utf8");
  } catch (e) {
    throw new FlakyLintError(`cannot read ${name}: ${e.message}`);
  }
}

/**
 * Check the quarantine file and the quarantine folder together.
 * Returns { missing, entries, files, problems }. Each problem names its `file`.
 */
export function lint(file = DEFAULT_FILE, { root = ".", today = todayString(), dir = DEFAULT_DIR } = {}) {
  const rootDir = resolve(root);
  let isDir = false;
  try {
    isDir = statSync(rootDir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw new FlakyLintError(`the root ${rootDir} is not a folder`);
  const sources = [];
  const fileFull = resolve(rootDir, file);
  if (existsSync(fileFull)) sources.push({ name: file, text: readText(fileFull, file), single: false });
  const dirFull = resolve(rootDir, dir);
  if (existsSync(dirFull)) {
    if (!statSync(dirFull).isDirectory()) throw new FlakyLintError(`${dir} is not a folder`);
    for (const n of readdirSync(dirFull).filter((n) => n.endsWith(".md")).sort()) {
      const name = join(dir, n);
      sources.push({ name, text: readText(join(dirFull, n), name), single: true });
    }
  }
  if (sources.length === 0) return { missing: true, entries: 0, files: 0, problems: [] };
  const seen = new Map();
  const problems = [];
  let entries = 0;
  for (const src of sources) {
    const r = checkFlaky(src.text, { root: rootDir, today, seen, file: src.name });
    entries += r.entries;
    if (src.single && r.entries !== 1) {
      problems.push({ file: src.name, line: 1, rule: "one-entry", message: `the file holds ${r.entries} entries`, fix: "write exactly one entry in each file of the folder. Put each other test in a file of its own." });
    }
    for (const p of r.problems) problems.push({ file: src.name, ...p });
  }
  return { missing: false, entries, files: sources.length, problems };
}

export function formatProblem(file, p) {
  return `${p.file ?? file}:${p.line}  ${p.rule}  ${p.message}. Fix: ${p.fix}`;
}

/** The top folder of the git repo of `cwd`, or `cwd` when git gives none. */
export function projectRoot(cwd = ".") {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const top = r.status === 0 ? r.stdout.trim() : "";
  return top || cwd;
}

export function main(argv, out = console.log, err = console.error) {
  let file = DEFAULT_FILE;
  let dir = DEFAULT_DIR;
  let root = null;
  let today = todayString();
  const need = (name, v, what) => {
    if (!v) {
      err(`flaky-lint: ${name} needs ${what}. Fix: pass ${name} <value>.\n${USAGE}`);
      return false;
    }
    return true;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      out(USAGE);
      return 0;
    }
    if (a === "--root") {
      root = argv[++i];
      if (!need(a, root, "a folder")) return 2;
    } else if (a === "--file") {
      file = argv[++i];
      if (!need(a, file, "a path")) return 2;
    } else if (a === "--dir") {
      dir = argv[++i];
      if (!need(a, dir, "a path")) return 2;
    } else if (a === "--today") {
      today = argv[++i];
      if (!need(a, today, "a date")) return 2;
      if (dayNumber(today) === null) {
        err(`flaky-lint: --today \`${today}\` is not a valid date. Fix: use yyyy-mm-dd.\n${USAGE}`);
        return 2;
      }
    } else {
      err(`flaky-lint: ${a.startsWith("-") ? "unknown option" : "unexpected argument"} ${a}. Fix: use only --root, --dir, --file and --today.\n${USAGE}`);
      return 2;
    }
  }
  let r;
  try {
    r = lint(file, { root: root ?? projectRoot(), today, dir });
  } catch (e) {
    err(`flaky-lint: ${e.message}. Fix: check the path and run again.\n${USAGE}`);
    return 2;
  }
  if (r.missing) {
    out(`${dir}/, ${file}: no quarantine file or folder.`);
    return 0;
  }
  for (const p of r.problems) out(formatProblem(file, p));
  out(`quarantine (${r.files} file(s)): ${r.entries} entry(ies), ${r.problems.length} problem(s).`);
  return r.problems.length === 0 ? 0 : 1;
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
  process.exitCode = main(process.argv.slice(2));
}
