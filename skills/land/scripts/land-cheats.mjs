#!/usr/bin/env node
// land-cheats: finds the ways that a branch can pass the checks without fixing the code.
//
// It reads ONLY the lines that the branch adds (and, for deleted assertions, the lines that it removes).
// A hit is not a ruling. A hit needs a line `Allowed: <file:line> <reason>` in the peer-review file, and
// the reviewer writes that line (peer-review, step 5). land-check.mjs uses the same functions for exit 23.
//
// Hits, by rule:
//   lint-disable      a comment that turns a linter or formatter off (eslint-disable, oxlint-disable,
//                     biome-ignore, prettier-ignore, noqa, pylint: disable, rubocop:disable, #nosec,
//                     nolint, type: ignore)
//   ts-suppress       @ts-ignore, @ts-expect-error, @ts-nocheck
//   test-skip         .skip(, .only(, xit(, xdescribe(, fit(, fdescribe(, test.todo, it.todo,
//                     pytest.mark.skip
//   snapshot          a file under __snapshots__/ or a *.snap file changed. Reported as file:1
//   baseline-growth   a lint exemption or baseline file got more added lines than removed lines. Reported
//                     at its first added line
//   assertion-removed a removed line with expect( or assert. Reported at the new line number where the
//                     line stood
//   no-patch          GitHub sent no patch for a file with added lines, so the script cannot scan it
// The rules that read a line (lint-disable, ts-suppress, test-skip, assertion-removed) skip prose files
// (.md, .mdx, .markdown, .rst, .adoc, .txt). A doc that names one of these comments passes no check.
//
// Usage (from the project root, or the checkout of the task):
//   node scripts/land-cheats.mjs [--base <ref>] [--head <ref>] [--review <file>] [--repo <dir>] [--json]
// The diff is the merge base of --base and --head to --head (git diff base...head). Defaults: --base is
// origin/main (or origin/master), --head is HEAD. With --review, a hit that has an `Allowed:` line is not
// listed as open.
// Exit 0: no open hit. Exit 1: at least one open hit, one line each: "<file>:<line> <rule>: <text>".
// Exit 2: usage error. Exit 3: git failed.
//
// New code. The rule list comes from the "do not cheat the checks" rules of this repo.

import { readFileSync } from "node:fs";
import { git, isMain, msg, quoteName } from "./land-lib.mjs";

const USAGE = "Usage: node scripts/land-cheats.mjs [--base <ref>] [--head <ref>] [--review <file>] [--repo <dir>] [--json]";
export const RULES = ["lint-disable", "ts-suppress", "test-skip", "snapshot", "baseline-growth", "assertion-removed", "no-patch"];

const ADDED_LINE_RULES = [
  ["lint-disable", /(?:eslint-disable|oxlint-disable|biome-ignore|prettier-ignore|\bnoqa\b|pylint:\s*disable|rubocop:\s*disable|#\s*nosec\b|\bnolint\b|type:\s*ignore)/i],
  ["ts-suppress", /@ts-(?:ignore|expect-error|nocheck)\b/],
  ["test-skip", /(?:\.(?:skip|only)\(|(?<![\w.])(?:xit|xdescribe|fit|fdescribe)\(|\b(?:test|it)\.todo\b|pytest\.mark\.skip)/],
];
const REMOVED_ASSERT = /(?:\bexpect\(|\bassert[\w.]*\s*[.(]|\bassert\s)/;
const SNAPSHOT_PATH = /(?:^|\/)__snapshots__\/|\.snap$/;
const BASELINE_PATH = /(?:^|\/)(?:\.eslintignore|\.prettierignore|\.oxlintignore|\.biomeignore|\.rubocop_todo\.yml|eslint-suppressions\.json|[\w.-]*baseline[\w.-]*|[\w.-]*(?:exemptions?|suppressions?)[\w.-]*)$/i;

// A prose file names these patterns, but no check runs it. So the line rules skip it. The path rules
// (snapshot, baseline) still apply. Without this, each update of a doc that lists the rules gives hits.
const PROSE_PATH = /\.(?:md|mdx|markdown|rst|adoc|txt)$/i;

const trim = (s) => String(s).trim().replace(/\s+/g, " ").slice(0, 100);

/**
 * Walk one patch (a unified diff of one file, hunks only). Returns the added lines
 * [{ line, text }] and the removed lines [{ line, text }]. A removed line gets the number that
 * the next new line has. A hunk of zero new lines starts after the line that its header names.
 */
export function walkPatch(patch) {
  const added = [];
  const removed = [];
  let next = 0;
  for (const raw of String(patch ?? "").split("\n")) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (h) {
      next = Number(h[1]) + (h[2] === "0" ? 1 : 0);
      continue;
    }
    if (next === 0 || raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) added.push({ line: next++, text: raw.slice(1) });
    else if (raw.startsWith("-")) removed.push({ line: next, text: raw.slice(1) });
    else next++;
  }
  return { added, removed };
}

/** The hits of one changed file. `file` is { filename, patch, additions, status }. */
export function scanFile(file) {
  const path = String(file?.filename ?? "");
  const hits = [];
  const hit = (line, rule, text) => hits.push({ file: path, line, rule, text: trim(text) });
  const { added, removed } = walkPatch(file?.patch);
  if (SNAPSHOT_PATH.test(path)) hit(1, "snapshot", "a snapshot file changed");
  if (BASELINE_PATH.test(path) && added.length > removed.length) hit(added[0].line, "baseline-growth", `${added.length} line(s) added and ${removed.length} removed in an exemption or baseline file`);
  if (typeof file?.patch !== "string" && Number(file?.additions) > 0) hit(1, "no-patch", "GitHub sent no patch for this file");
  if (PROSE_PATH.test(path)) return hits;
  for (const a of added) {
    for (const [rule, re] of ADDED_LINE_RULES) if (re.test(a.text)) hit(a.line, rule, a.text);
  }
  for (const r of removed) if (REMOVED_ASSERT.test(r.text)) hit(r.line, "assertion-removed", r.text);
  return hits;
}

/** The hits of a list of changed files, in the shape of the GitHub pull request files list. */
export function scanFiles(files) {
  return (Array.isArray(files) ? files : []).flatMap(scanFile);
}

/**
 * The `Allowed: <file:line> <reason>` lines of a review file. A line with no reason does not count.
 * Returns [{ file, line, reason }].
 */
export function parseAllowed(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(/^Allowed:[ \t]*(\S+):(\d+)[ \t]+(\S.*)$/gm)) out.push({ file: m[1], line: Number(m[2]), reason: m[3].trim() });
  return out;
}

/** The hits that no `Allowed:` line covers. */
export function openHits(hits, allowed) {
  return hits.filter((h) => !allowed.some((a) => a.file === h.file && a.line === h.line));
}

/** The diff of a branch as a list of files with patches, from local git: merge base of base and head, to head. */
export function filesFromGit(root, base, head) {
  const r = git(root, ["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", `${base}...${head}`]);
  if (!r.ok) return { error: msg(`git diff ${quoteName(`${base}...${head}`)} failed (${quoteName(r.err, 160)})`, "run git fetch origin, or pass --base <ref> and --head <ref>") };
  const files = [];
  let cur = null;
  let inHunk = false;
  for (const line of r.out.split("\n")) {
    if (line.startsWith("diff --git ")) {
      cur = { filename: "", patch: "", additions: 0 };
      files.push(cur);
      inHunk = false;
    } else if (!cur) continue;
    else if (!inHunk && line.startsWith("+++ ")) cur.filename = line.slice(4).replace(/^b\//, "").replace(/\t.*$/, "");
    else if (!inHunk && line.startsWith("--- ") && cur.filename === "") cur.old = line.slice(4).replace(/^a\//, "");
    else if (line.startsWith("@@")) {
      inHunk = true;
      cur.patch += `${line}\n`;
    } else if (inHunk) {
      cur.patch += `${line}\n`;
      if (line.startsWith("+")) cur.additions++;
    }
  }
  // A deleted file has `+++ /dev/null`. Use the old name.
  for (const f of files) if (f.filename === "/dev/null" || f.filename === "") f.filename = f.old ?? "";
  return { files: files.filter((f) => f.filename !== "") };
}

function defaultBase(root) {
  for (const ref of ["origin/main", "origin/master"]) if (git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok) return ref;
  return null;
}

export function main(argv, { out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  const o = { repo: ".", head: "HEAD" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") o.base = argv[++i];
    else if (a === "--head") o.head = argv[++i];
    else if (a === "--review") o.review = argv[++i];
    else if (a === "--repo") o.repo = argv[++i];
    else if (a === "--json") o.json = true;
    else if (a === "-h" || a === "--help") {
      out(USAGE);
      return 0;
    } else {
      err(`land-cheats: ${msg(`unknown argument ${quoteName(String(a))}`, "use --base, --head, --review, --repo or --json")}`);
      err(USAGE);
      return 2;
    }
  }
  const base = o.base ?? defaultBase(o.repo);
  if (!base || !o.head) {
    err(`land-cheats: ${msg("no base ref found", "run git fetch origin, or pass --base <ref>")}`);
    return 2;
  }
  let allowed = [];
  if (o.review) {
    try {
      allowed = parseAllowed(readFileSync(o.review, "utf8"));
    } catch {
      err(`land-cheats: ${msg(`cannot read the review file ${quoteName(o.review, 200)}`, "pass the path of the peer-review file")}`);
      return 2;
    }
  }
  const diff = filesFromGit(o.repo, base, o.head);
  if (diff.error) {
    err(`land-cheats: ${diff.error}`);
    return 3;
  }
  const hits = scanFiles(diff.files);
  const open = openHits(hits, allowed);
  if (o.json) out(JSON.stringify({ hits, open }, null, 2));
  else for (const h of open) out(`${h.file}:${h.line} ${h.rule}: ${h.text}`);
  if (open.length > 0) {
    err(`FAIL: ${open.length} hit(s) in the lines that this branch adds. ${msg("a reviewer reads each one", "peer-review writes `Allowed: <file:line> <reason>` for a hit that is justified. Remove each other hit")}`);
    return 1;
  }
  return 0;
}

if (isMain(import.meta.url, process.argv[1])) process.exitCode = main(process.argv.slice(2));
