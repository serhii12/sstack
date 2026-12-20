#!/usr/bin/env node
// review-lint: checks the review file of a task against skills/peer-review/SKILL.md.
//
// Rules:
//   title       first non-empty line is `# Review: <task>`
//   range       initial and `## Follow-up` blocks each have `Range: <ref> (merge base <sha>) to <sha>`,
//               and follow-up ranges chain contiguously (previous end sha == next merge base). Each
//               `Range:` line has the exact form, and the file has no more of them than rounds
//   mode        exactly one `Mode:` line, with one value of MODES, in the exact form (no indent, this case)
//   spec        `Spec:` is `no spec available` or a relative path that exists under `--root`
//   section     both `## Standards` and `## Spec` exist as separate sections
//   finding-id  headings under Standards are `### S<n>: <title>`, under Spec are `### P<n>: <title>`,
//               with unique IDs across the whole file
//   field       each finding has Status (`open`, `fixed`, `won't fix: <reason>`), Severity (`high`,
//               `medium`, `low`), Where (`<path>:<line>`), Finding, Cite, and Resolution when `fixed`
//   where       the file in `Where:` is relative, stays inside `--root` and exists
//   empty       a section with zero findings writes `No findings.`
//   rounds      the file holds no more review rounds (the first review plus each `## Follow-up`) than
//               `--max-rounds` (default 2, the default `maxReviewRounds` of the merge gate)
//   follow-up-low  a `## Follow-up` block adds no finding of severity `low`. A low finding never
//               starts a round. The reviewer puts it in the report, not in the file
//   inputs      each path on the header `Inputs: <path>@<sha256 prefix>, ...` line still has that hash,
//               so the ticket, the spec and the standards did not change between rounds. A follow-up
//               has no `Inputs:` line of its own. `inputs <path>...` prints the line to copy
//   follow-up-checked  each `## Follow-up` block has a `Checked:` line with one verdict (`fixed` or `open`)
//               for each high and medium finding of round 1, also one that the builder set to fixed
//   follow-up-new  a finding in a `## Follow-up` block has `Caused by: <sha>`, a commit of that follow-up
//               range in the git repo at `--root`: the fix commit that made
//               the break. A follow-up checks only the open findings, and finds nothing else new
//
// Usage (from project root):
//   node scripts/review-lint.mjs [--root <dir>] [--max-rounds <n>] <review.md>
//   node scripts/review-lint.mjs inputs <path>...   print the `Inputs:` line for the frozen files
// Exit 0 clean, 1 problems found, 2 usage or read error.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node scripts/review-lint.mjs [--root <dir>] [--max-rounds <n>] <review.md> | inputs <path>...";

/** The first 12 hex digits of the sha256 of a file. */
export function fileHash(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12);
}

/** The `Inputs:` line for the frozen files of a review: the ticket, the spec and the standards. */
export function inputsLine(paths, rootDir = ".") {
  return `Inputs: ${paths.map((p) => `${p}@${fileHash(resolve(rootDir, p))}`).join(", ")}`;
}
/** The default cap of review rounds. It matches the default `maxReviewRounds` of the merge gate. */
export const DEFAULT_MAX_ROUNDS = 2;
export const MODES = ["parallel subagents", "one subagent (low risk)", "same context (weaker)"];
export const SEVERITIES = ["high", "medium", "low"];
export const STATUSES = ["open", "fixed", "won't fix: <reason>"];

const RANGE_RE = /^Range:\s+\S.*?\(merge base ([0-9a-f]{7,40})\)\s+to\s+([0-9a-f]{7,40})\s*$/i;
const FINDING_HEAD = /^###\s+([SP])(\d+):\s*(\S.*)$/;
const FIELD_RE = /^(Status|Severity|Where|Finding|Cite|Resolution|Caused by):\s*(.*)$/;
const WHERE_RE = /^`?([^`:\s]+)(?::(\d+(?:-\d+)?))?`?/;

export class ReviewLintError extends Error {}

/**
 * Split a review text into lines and mark each line inside a ``` or ~~~ fence. review-lint (peer-review) and
 * land-check (land) hold the same copy, so the lint and the gate count the same `Range:` lines.
 */
export function scan(text) {
  const raw = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
  if (raw.length && raw[raw.length - 1] === "") raw.pop();
  let open = null;
  return raw.map((t, i) => {
    const m = t.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (open === null) {
      if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
        open = { ch: m[1][0], len: m[1].length };
        return { n: i + 1, t, fence: true };
      }
      return { n: i + 1, t, fence: false };
    }
    if (m && m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === "") open = null;
    return { n: i + 1, t, fence: true };
  });
}

function checkExistingRelPath(rawPath, rootDir) {
  const p = rawPath.trim().replace(/^`+|`+$/g, "");
  if (!p) return "path is empty";
  if (isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p)) return `absolute path \`${p}\` is not allowed`;
  const full = resolve(rootDir, p);
  const rel = relative(rootDir, full);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return `path \`${p}\` leaves the project root`;
  try {
    const st = statSync(full);
    if (!st.isFile()) return `path \`${p}\` is not a file`;
    const realRel = relative(realpathSync(rootDir), realpathSync(full));
    if (realRel === ".." || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) return `path \`${p}\` links outside the project root`;
  } catch {
    return `path \`${p}\` does not exist`;
  }
  return null;
}

function validStatus(val) {
  const v = val.trim();
  if (v === "open" || v === "fixed") return true;
  const m = /^won't fix:\s*(\S.*)$/i.exec(v);
  return Boolean(m);
}

/**
 * True when `sha` is a commit of `git rev-list <start>..<end>` at `root`: a commit that `end` reaches and
 * `start` does not. A commit that a merge brought into the range counts. Each failure of git reads as false.
 */
function inRange(root, sha, start, end) {
  const git = (...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const full = (ref) => {
    const r = git("rev-parse", "--verify", "-q", `${ref}^{commit}`);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const [c, a, b] = [full(sha), full(start), full(end)];
  if (!c || !a || !b) return false;
  const r = git("rev-list", `${a}..${b}`);
  return r.status === 0 && r.stdout.split("\n").includes(c);
}

/** Check one review.md text. Returns { findings, ranges, problems }. */
export function checkReview(text, rootDir = ".", { maxRounds = DEFAULT_MAX_ROUNDS } = {}) {
  const root = resolve(rootDir);
  const problems = [];
  const add = (line, rule, message, fix) => problems.push({ line, rule, message, fix });
  const lines = scan(text);
  const prose = lines.filter((l) => !l.fence);

  const first = prose.find((l) => l.t.trim() !== "");
  if (!first || !/^#\s+Review:\s*\S/.test(first.t.trim())) {
    add(first ? first.n : 1, "title", "first line is not `# Review: <task>`", "start the file with `# Review: <task>`.");
  }

  const h2s = prose.filter((l) => /^##\s+\S/.test(l.t.trim())).map((l) => ({ n: l.n, name: l.t.trim().slice(3).trim() }));
  const firstH2 = h2s.length ? h2s[0].n : Infinity;
  const header = prose.filter((l) => l.n < firstH2);

  // The gate reads `Range:` and `Mode:` in any case and indent. Allow only the exact form, so that the
  // lint and the gate count the same rounds and read the same mode.
  for (const l of prose) {
    const m = /^\s*(range|mode):/i.exec(l.t);
    if (m && !/^(Range|Mode):/.test(l.t)) add(l.n, m[1].toLowerCase(), `\`${l.t.trim().slice(0, 40)}\` is not in the exact form`, `write \`${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()}:\` at the start of the line, with no indent.`);
  }
  const modeCount = prose.filter((l) => /^\s*mode:/i.test(l.t)).length;
  if (modeCount > 1) add(1, "mode", `the file has ${modeCount} \`Mode:\` lines`, "keep one `Mode:` line in the review header.");

  // Header metadata: Range, Mode, Spec
  const ranges = [];
  const headerRange = header.find((l) => /^Range:/i.test(l.t.trim()));
  if (!headerRange) {
    add(1, "range", "no `Range:` line in the review header", "add `Range: <ref> (merge base <sha>) to <head sha>`.");
  } else {
    const rm = RANGE_RE.exec(headerRange.t.trim());
    if (!rm) add(headerRange.n, "range", `malformed \`Range:\` line \`${headerRange.t.trim()}\``, "write `Range: <ref> (merge base <sha>) to <head sha>`.");
    else ranges.push({ n: headerRange.n, start: rm[1].toLowerCase(), end: rm[2].toLowerCase() });
  }

  const modeLine = header.find((l) => /^Mode:/i.test(l.t.trim()));
  if (!modeLine) {
    add(1, "mode", "no `Mode:` line in the review header", `add \`Mode: ${MODES[0]}\` or \`Mode: ${MODES[1]}\`.`);
  } else {
    const val = modeLine.t.trim().replace(/^Mode:\s*/i, "").trim();
    if (!MODES.includes(val)) {
      add(modeLine.n, "mode", `\`Mode: ${val}\` is not one of ${MODES.join(", ")}`, `write \`Mode: ${MODES[0]}\` or \`Mode: ${MODES[1]}\`.`);
    }
  }

  const specLine = header.find((l) => /^Spec:/i.test(l.t.trim()));
  if (!specLine) {
    add(1, "spec", "no `Spec:` line in the review header", "add `Spec: <path>` or `Spec: no spec available`.");
  } else {
    const val = specLine.t.trim().replace(/^Spec:\s*/i, "").trim();
    if (!val) {
      add(specLine.n, "spec", "`Spec:` line is empty", "write the spec path or `no spec available`.");
    } else if (val.toLowerCase() !== "no spec available" && !/^https?:\/\//i.test(val) && !/^#\d+$/.test(val)) {
      const err = checkExistingRelPath(val, root);
      if (err) add(specLine.n, "spec", `\`Spec:\` ${err}`, "write an existing relative spec path or `no spec available`.");
    }
  }

  // Frozen inputs: the bar of the review cannot move between rounds.
  const inputsHead = header.find((l) => /^Inputs:/i.test(l.t.trim()));
  if (inputsHead) {
    const items = inputsHead.t.trim().replace(/^Inputs:\s*/i, "").split(/,\s*/).filter(Boolean);
    if (items.length === 0) add(inputsHead.n, "inputs", "`Inputs:` line is empty", "write `node scripts/review-lint.mjs inputs <ticket> <spec> <standards>` and copy its line.");
    for (const item of items) {
      const m = /^(\S+)@([0-9a-f]{12})$/.exec(item.trim());
      if (!m) {
        add(inputsHead.n, "inputs", `\`${item.trim()}\` is not \`<path>@<12 hex digits>\``, "copy the line that `node scripts/review-lint.mjs inputs <path>...` prints.");
        continue;
      }
      let now = null;
      try {
        now = fileHash(resolve(root, m[1]));
      } catch {
        add(inputsHead.n, "inputs", `frozen input \`${m[1]}\` cannot be read`, "restore the file. The review judges against the inputs of round 1.");
        continue;
      }
      if (now !== m[2]) add(inputsHead.n, "inputs", `frozen input \`${m[1]}\` changed after round 1 (${m[2]} is now ${now})`, "restore the file as it was in round 1. The bar of a review cannot move between rounds. A person can start a new review on the new inputs.");
    }
  }

  // Required Standards and Spec sections (before any Follow-up).
  const followUpIdx = h2s.findIndex((h) => /^Follow-up\b/i.test(h.name));
  const initialH2s = followUpIdx === -1 ? h2s : h2s.slice(0, followUpIdx);
  for (const req of ["Standards", "Spec"]) {
    const hits = initialH2s.filter((h) => h.name.toLowerCase() === req.toLowerCase());
    if (hits.length === 0) add(1, "section", `missing \`## ${req}\` section`, `keep Standards and Spec separate with a \`## ${req}\` heading.`);
    for (const extra of hits.slice(1)) add(extra.n, "section", `duplicate \`## ${req}\` section`, "merge duplicate sections into one.");
  }

  // Everything after the first follow-up is follow-up content. A later Standards or Spec section would
  // escape the follow-up rules.
  for (const h of followUpIdx === -1 ? [] : h2s.slice(followUpIdx)) {
    if (!/^Follow-up\b/i.test(h.name)) add(h.n, "section", `\`## ${h.name}\` comes after a \`## Follow-up\` block`, "put each finding of a follow-up inside its `## Follow-up` block.");
  }

  // Follow-up range chaining.
  const followRanges = new Map();
  for (const h of h2s.filter((x) => /^Follow-up\b/i.test(x.name))) {
    const nextH2 = h2s.find((x) => x.n > h.n)?.n ?? Infinity;
    const block = prose.filter((l) => l.n > h.n && l.n < nextH2);
    const ownInputs = block.find((l) => /^Inputs:/i.test(l.t.trim()));
    if (ownInputs) add(ownInputs.n, "inputs", "a `## Follow-up` block has its own `Inputs:` line", "remove it. A follow-up judges against the inputs of round 1.");
    const rLine = block.find((l) => /^Range:/i.test(l.t.trim()));
    if (!rLine) {
      add(h.n, "range", "`## Follow-up` has no `Range:` line", "add `Range: <prev sha> (merge base <prev sha>) to <head sha>`.");
      continue;
    }
    const rm = RANGE_RE.exec(rLine.t.trim());
    if (!rm) {
      add(rLine.n, "range", `malformed follow-up \`Range:\` line \`${rLine.t.trim()}\``, "write `Range: <ref> (merge base <sha>) to <head sha>`.");
      continue;
    }
    const prev = ranges[ranges.length - 1];
    const start = rm[1].toLowerCase();
    const end = rm[2].toLowerCase();
    if (prev && !(prev.end.startsWith(start) || start.startsWith(prev.end))) {
      add(rLine.n, "range", `follow-up merge base \`${start}\` does not match previous end sha \`${prev.end}\``, `start the follow-up range from \`${prev.end}\`.`);
    }
    ranges.push({ n: rLine.n, start, end });
    followRanges.set(h.n, { start, end });
  }

  const followUps = h2s.filter((x) => /^Follow-up\b/i.test(x.name));
  const rounds = 1 + followUps.length;
  const rangeCount = prose.filter((l) => /^\s*range:/i.test(l.t)).length;
  if (rangeCount > rounds) add(1, "range", `the file has ${rangeCount} \`Range:\` lines for ${rounds} review round(s)`, "keep one `Range:` line in the header and one in each `## Follow-up` block. The gate counts each `Range:` line as one round.");
  if (rounds > maxRounds) {
    add(followUps[maxRounds - 1]?.n ?? followUps[followUps.length - 1].n, "rounds", `the file holds ${rounds} review rounds, more than the cap of ${maxRounds}`, "stop. Do not add another round. Report the open findings to a person. Hitting the cap is not approval.");
  }

  // Validate findings inside each Standards, Spec, and Follow-up section.
  const seenIds = new Map();
  const round1Blocking = [];
  let totalFindings = 0;
  for (let i = 0; i < h2s.length; i++) {
    const h = h2s[i];
    const end = h2s[i + 1]?.n ?? Infinity;
    const sectionLines = prose.filter((l) => l.n > h.n && l.n < end);
    const axis = h.name.toLowerCase() === "standards" ? "S" : h.name.toLowerCase() === "spec" ? "P" : null;
    const isFollowUp = /^Follow-up\b/i.test(h.name);
    if (!axis && !isFollowUp) continue;

    const h3s = sectionLines.filter((l) => /^###\s/.test(l.t.trim()));
    if (h3s.length === 0) {
      const hasNoFindings = sectionLines.some((l) => /^No findings\.?$/i.test(l.t.trim()));
      if (!hasNoFindings) {
        add(h.n, "empty", `\`## ${h.name}\` has no findings and does not say \`No findings.\``, "write `No findings.` when a reviewer reports nothing.");
      }
      continue;
    }

    for (let j = 0; j < h3s.length; j++) {
      const fHead = h3s[j];
      const fEnd = h3s[j + 1]?.n ?? end;
      const hm = FINDING_HEAD.exec(fHead.t.trim());
      if (!hm) {
        add(fHead.n, "finding-id", `finding heading \`${fHead.t.trim()}\` is not \`### S<n>: <title>\` or \`### P<n>: <title>\``, "number Standards findings `S1`, `S2` and Spec findings `P1`, `P2`.");
        continue;
      }
      const prefix = hm[1];
      const id = `${prefix}${hm[2]}`;
      if (axis && prefix !== axis) {
        add(fHead.n, "finding-id", `finding \`${id}\` is under \`## ${h.name}\` (expected \`${axis}<n>\`)`, `use \`${axis}<n>\` under \`## ${h.name}\`.`);
      }
      if (isFollowUp) {
        const sevLine = sectionLines.find((x) => x.n > fHead.n && x.n < fEnd && /^Severity:/i.test(x.t.trim()));
        if (sevLine && /^Severity:\s*low\s*$/i.test(sevLine.t.trim())) {
          add(fHead.n, "follow-up-low", `follow-up finding \`${id}\` is of severity low`, "remove it from the file. A low finding never starts a round. Name it in the report under `Deferred lows:`.");
        }
        const caused = sectionLines.find((x) => x.n > fHead.n && x.n < fEnd && /^Caused by:/i.test(x.t.trim()));
        const cm = caused && /^Caused by:\s*`?([0-9a-f]{7,40})`?(\s|$)/i.exec(caused.t.trim());
        const fr = followRanges.get(h.n);
        if (!cm) {
          add(fHead.n, "follow-up-new", `follow-up finding \`${id}\` has no \`Caused by: <sha>\` line`, "a follow-up checks only the open findings. Keep a new finding only when a fix commit made the break, and name that commit in `Caused by: <sha>`. Else remove it, and name it in the report.");
        } else if (fr && !inRange(root, cm[1], fr.start, fr.end)) {
          add(caused.n, "follow-up-new", `\`Caused by: ${cm[1]}\` is not a commit of the follow-up range ${fr.start}..${fr.end}`, "name the fix commit that made the break. It must be after the start and at or before the end of the follow-up range.");
        }
      }
      if (!isFollowUp) {
        const sevLine = sectionLines.find((x) => x.n > fHead.n && x.n < fEnd && /^Severity:/i.test(x.t.trim()));
        if (sevLine && /^Severity:\s*(high|medium)\s*$/i.test(sevLine.t.trim())) round1Blocking.push(id);
      }
      if (seenIds.has(id)) {
        add(fHead.n, "finding-id", `duplicate finding id \`${id}\` (first on line ${seenIds.get(id)})`, "give every finding a unique number.");
      } else {
        seenIds.set(id, fHead.n);
      }
      totalFindings++;

      const fields = new Map();
      for (const l of sectionLines.filter((x) => x.n > fHead.n && x.n < fEnd)) {
        const fm = FIELD_RE.exec(l.t.trim());
        if (fm && !fields.has(fm[1])) fields.set(fm[1], { n: l.n, value: fm[2].trim() });
      }
      for (const reqField of ["Status", "Severity", "Where", "Finding", "Cite"]) {
        const f = fields.get(reqField);
        if (!f || !f.value) {
          add(f ? f.n : fHead.n, "field", `finding \`${id}\` is missing \`${reqField}:\``, `add \`${reqField}: <value>\` to \`${id}\`.`);
        }
      }
      const st = fields.get("Status");
      if (st?.value) {
        if (!validStatus(st.value)) {
          add(st.n, "field", `finding \`${id}\` has invalid status \`${st.value}\``, "use `open`, `fixed` or `won't fix: <reason>`.");
        } else if (st.value === "fixed") {
          const res = fields.get("Resolution");
          if (!res || !res.value) {
            add(st.n, "field", `fixed finding \`${id}\` has no \`Resolution:\` line`, "add `Resolution: <commit sha or short note>` when marking a finding `fixed`.");
          }
        }
      }
      const sev = fields.get("Severity");
      if (sev?.value && !SEVERITIES.includes(sev.value.toLowerCase())) {
        add(sev.n, "field", `finding \`${id}\` has invalid severity \`${sev.value}\``, `use one of ${SEVERITIES.join(", ")}.`);
      }
      const wh = fields.get("Where");
      if (wh?.value) {
        const wm = WHERE_RE.exec(wh.value);
        if (!wm) {
          add(wh.n, "where", `finding \`${id}\` has invalid \`Where:\` value`, "write `<relative path>:<line>`.");
        } else {
          const err = checkExistingRelPath(wm[1], root);
          if (err) add(wh.n, "where", `finding \`${id}\` \`Where:\` ${err}`, "cite an existing relative file path from the project root.");
        }
      }
    }
  }

  // A follow-up confirms or reopens each high and medium finding of round 1, also one that the
  // builder set to fixed. The status of the builder alone does not close it.
  for (const h of followUps) {
    const nextH2 = h2s.find((x) => x.n > h.n)?.n ?? Infinity;
    const checkedLines = prose.filter((l) => l.n > h.n && l.n < nextH2 && /^Checked:/.test(l.t));
    const checked = checkedLines[0];
    const verdicts = new Map();
    for (const line of checkedLines) {
      for (const item of line.t.replace(/^Checked:\s*/, "").split(/,\s*/)) {
        const m = /^([SP]\d+)\s+(fixed|open)$/.exec(item.trim());
        if (m && verdicts.has(m[1])) add(line.n, "follow-up-checked", `the follow-up gives a second verdict for ${m[1]}`, `keep one verdict for ${m[1]}. The merge gate keeps a finding open when any verdict calls it open.`);
        else if (m) verdicts.set(m[1], m[2]);
        else if (item.trim()) add(line.n, "follow-up-checked", `\`${item.trim().slice(0, 40)}\` is not \`<id> fixed\` or \`<id> open\``, "write `Checked: S1 fixed, P2 open`.");
      }
    }
    const missing = round1Blocking.filter((id) => !verdicts.has(id));
    if (missing.length) add(checked?.n ?? h.n, "follow-up-checked", `the follow-up gives no verdict for ${missing.join(", ")}`, "check each high and medium finding of round 1 in the fix commits, also one that is set to fixed. Write `Checked: <id> fixed` or `Checked: <id> open` for each one.");
  }

  problems.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
  return { findings: totalFindings, ranges: ranges.length, rounds, problems };
}

export function lint(file, { root = ".", maxRounds = DEFAULT_MAX_ROUNDS } = {}) {
  const rootDir = resolve(root);
  let isDir = false;
  try {
    isDir = statSync(rootDir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw new ReviewLintError(`the root ${rootDir} is not a folder`);
  let text;
  try {
    if (!statSync(file).isFile()) throw new Error("not a file");
    text = readFileSync(file, "utf8");
  } catch (e) {
    throw new ReviewLintError(`cannot read ${file}: ${e.message}`);
  }
  return checkReview(text, rootDir, { maxRounds });
}

export function formatProblem(file, p) {
  return `${file}:${p.line}  ${p.rule}  ${p.message}. Fix: ${p.fix}`;
}

export function main(argv, out = console.log, err = console.error) {
  if (argv[0] === "inputs") {
    const paths = argv.slice(1);
    if (paths.length === 0) {
      err(`review-lint: inputs needs one or more paths. Fix: pass the ticket, the spec and the standards file.\n${USAGE}`);
      return 2;
    }
    try {
      out(inputsLine(paths));
    } catch (e) {
      err(`review-lint: cannot read a frozen input (${e.message}). Fix: check the paths and run again.\n${USAGE}`);
      return 2;
    }
    return 0;
  }
  let file;
  let root = ".";
  let maxRounds = DEFAULT_MAX_ROUNDS;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      out(USAGE);
      return 0;
    }
    if (a === "--root") {
      const v = argv[++i];
      if (!v) {
        err(`review-lint: --root needs a folder. Fix: pass --root <dir>.\n${USAGE}`);
        return 2;
      }
      root = v;
      continue;
    }
    if (a === "--max-rounds") {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v < 1 || v > 10) {
        err(`review-lint: --max-rounds needs a whole number from 1 to 10. Fix: pass --max-rounds <n>, the maxReviewRounds of .stack/risk.json.\n${USAGE}`);
        return 2;
      }
      maxRounds = v;
      continue;
    }
    if (a.startsWith("-")) {
      err(`review-lint: unknown option ${a}. Fix: use only --root <dir> and --max-rounds <n>.\n${USAGE}`);
      return 2;
    }
    if (file !== undefined) {
      err(`review-lint: too many arguments. Fix: pass one review file.\n${USAGE}`);
      return 2;
    }
    file = a;
  }
  if (!file) {
    err(`review-lint: no review file. Fix: pass the review file, which is <git common dir>/sstack/<task>/review.md (node scripts/artifacts-dir.mjs <task> prints the folder).\n${USAGE}`);
    return 2;
  }
  let r;
  try {
    r = lint(file, { root, maxRounds });
  } catch (e) {
    err(`review-lint: ${e.message}. Fix: check the path and run again.\n${USAGE}`);
    return 2;
  }
  for (const p of r.problems) out(formatProblem(file, p));
  out(`${file}: ${r.findings} finding(s), ${r.problems.length} problem(s).`);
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
