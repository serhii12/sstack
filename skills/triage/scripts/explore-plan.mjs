#!/usr/bin/env node
// explore-plan: checks the JSON plan that a read-only explore agent writes, before a workflow acts on it.
//
// The explore workflow (templates/github/agent-explore.yml) lets an agent read a batch of issues and write
// one plan. The agent never labels or comments. The workflow does, and only after this script passes
// the plan. Issue text is untrusted data, so the plan is untrusted data too.
//
// Plan shape (no other key is allowed):
//   { "issues": [ { "number": 12, "verdict": "easy-call" | "needs-a-human" | "blocked",
//                   "door": "one-way" | "two-way", "blast_radius": "text", "duplicate_of": 9 (optional),
//                   "open_questions": ["text"], "comment": "markdown", "labels": ["needs-info"] } ] }
//
// Rules, for each entry:
//   json            the file is JSON
//   shape           the plan and each entry have exactly the keys above
//   number          an integer above 0, once in the plan, and in the batch when `--issues` is given
//   verdict, door   one of the values above
//   text            blast_radius and each open question are non-empty text
//   comment         non-empty, at most 8000 characters, with a `Verdict: <verdict>` line that equals the
//                   verdict field and a `Door: <door>` line
//   duplicate-of    an integer above 0 that is not the number of the entry
//   label-unknown   each label is in the allowed list (`ready-for-agent`, `ready-for-human`, `needs-info`,
//                   `needs-triage`). The agent cannot name any other label
//   ready-gate      `ready-for-agent` needs `--auto-ready true`, the verdict `easy-call` and the door
//                   `two-way`. It also needs no `duplicate_of`
//
// The output is the checked plan as JSON on stdout. The workflow reads the labels from it and from nothing else.
//
// Usage: node scripts/explore-plan.mjs [--auto-ready <true|false>] [--issues <n,n,...>] <plan.json>
//
// Exit codes:
//   0  the plan passes
//   1  a rule is broken
//   2  usage error
//   3  the file cannot be read

import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node scripts/explore-plan.mjs [--auto-ready <true|false>] [--issues <n,n,...>] <plan.json>";
export const EXIT = { OK: 0, PROBLEMS: 1, USAGE: 2, INPUT: 3 };
export const VERDICTS = ["easy-call", "needs-a-human", "blocked"];
export const DOORS = ["one-way", "two-way"];
export const ALLOWED_LABELS = ["ready-for-agent", "ready-for-human", "needs-info", "needs-triage"];
export const MAX_COMMENT = 8000;
const ENTRY_KEYS = ["number", "verdict", "door", "blast_radius", "duplicate_of", "open_questions", "comment", "labels"];
const REQUIRED_KEYS = ENTRY_KEYS.filter((k) => k !== "duplicate_of");

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isIssueNumber = (v) => Number.isInteger(v) && v > 0;
const isText = (v) => typeof v === "string" && v.trim() !== "";
const lineValue = (text, name) => [...text.matchAll(new RegExp(`^\\s*(?:[-*>]\\s+)?(?:\\*\\*)?${name}:(?:\\*\\*)?\\s*\`?([\\w-]+)\`?\\s*$`, "gim"))].map((m) => m[1].toLowerCase());

/**
 * Check a parsed plan. Returns { problems, plan }. `plan` is the checked plan, or null when a rule is broken.
 * `autoReady` is true only when the repo variable EXPLORE_AUTO_READY is `true`. `batch` is a list of issue
 * numbers, or null for no limit.
 */
export function checkPlan(raw, { autoReady = false, batch = null } = {}) {
  const problems = [];
  const bad = (where, rule, message, fix) => problems.push({ where, rule, message, fix });
  if (!isObject(raw) || Object.keys(raw).join() !== "issues" || !Array.isArray(raw.issues)) {
    bad("plan", "shape", "The plan is not an object with one key `issues` that holds a list", "write { \"issues\": [ ... ] }");
    return { problems, plan: null };
  }
  const seen = new Set();
  raw.issues.forEach((e, i) => {
    const where = isObject(e) && isIssueNumber(e.number) ? `issue #${e.number}` : `entry ${i + 1}`;
    if (!isObject(e)) return bad(where, "shape", "The entry is not an object", "write each entry as an object");
    const extra = Object.keys(e).filter((k) => !ENTRY_KEYS.includes(k));
    const lacking = REQUIRED_KEYS.filter((k) => !(k in e));
    if (extra.length) bad(where, "shape", `The entry has an unknown key: ${extra.join(", ")}`, "remove the key");
    if (lacking.length) bad(where, "shape", `The entry lacks a key: ${lacking.join(", ")}`, "add the key");
    if (!isIssueNumber(e.number)) bad(where, "number", "`number` is not an integer above 0", "use the number of the issue");
    else if (seen.has(e.number)) bad(where, "number", "The plan holds this issue two times", "keep one entry for each issue");
    else if (batch !== null && !batch.includes(e.number)) bad(where, "number", "The issue is not in the batch that the agent explored", "remove the entry");
    if (isIssueNumber(e.number)) seen.add(e.number);
    if (!VERDICTS.includes(e.verdict)) bad(where, "verdict", `\`verdict\` is not one of ${VERDICTS.join(", ")}`, "use one of the three verdicts");
    if (!DOORS.includes(e.door)) bad(where, "door", `\`door\` is not one of ${DOORS.join(", ")}`, "use one-way or two-way");
    if ("blast_radius" in e && !isText(e.blast_radius)) bad(where, "text", "`blast_radius` is empty or not text", "name what the change can touch");
    if ("open_questions" in e && (!Array.isArray(e.open_questions) || !e.open_questions.every(isText))) bad(where, "text", "`open_questions` is not a list of non-empty text", "write each question as text, or use an empty list");
    if ("duplicate_of" in e && (!isIssueNumber(e.duplicate_of) || e.duplicate_of === e.number)) bad(where, "duplicate-of", "`duplicate_of` is not the number of another issue", "use the number of the original issue, or remove the key");
    if ("comment" in e) {
      if (!isText(e.comment)) bad(where, "comment", "`comment` is empty or not text", "write the comment for the issue");
      else {
        if (e.comment.length > MAX_COMMENT) bad(where, "comment", `The comment has more than ${MAX_COMMENT} characters`, "cut the comment");
        const verdicts = lineValue(e.comment, "Verdict");
        if (verdicts.length !== 1 || verdicts[0] !== e.verdict) bad(where, "comment", "The comment needs one `Verdict:` line that equals the `verdict` field", "add the line `Verdict: <verdict>`");
        const doors = lineValue(e.comment, "Door");
        if (doors.length !== 1 || doors[0] !== e.door) bad(where, "comment", "The comment needs one `Door:` line that equals the `door` field", "add the line `Door: <door>`");
      }
    }
    if ("labels" in e) {
      if (!Array.isArray(e.labels) || !e.labels.every((l) => typeof l === "string")) bad(where, "shape", "`labels` is not a list of text", "write a list of label names, or an empty list");
      else {
        for (const l of e.labels) if (!ALLOWED_LABELS.includes(l)) bad(where, "label-unknown", `The label ${JSON.stringify(l)} is not allowed`, `use only ${ALLOWED_LABELS.join(", ")}`);
        if (e.labels.includes("ready-for-agent")) {
          const why = [!autoReady && "EXPLORE_AUTO_READY is not true", e.verdict !== "easy-call" && "the verdict is not easy-call", e.door !== "two-way" && "the door is not two-way", "duplicate_of" in e && "the issue is a duplicate"].filter(Boolean);
          if (why.length) bad(where, "ready-gate", `\`ready-for-agent\` is refused: ${why.join(", ")}`, "remove the label. A person marks the issue ready");
        }
      }
    }
  });
  return { problems, plan: problems.length ? null : raw };
}

/** Run the script. Returns { code, out, err } with lines of text. */
export function run(args, { readFile = (p) => readFileSync(p, "utf8") } = {}) {
  const err = [];
  let autoReady = false;
  let batch = null;
  let file = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") return { code: EXIT.OK, out: [USAGE], err };
    if (a === "--auto-ready" || a === "--issues") {
      const v = args[++i];
      if (v === undefined) return { code: EXIT.USAGE, out: [], err: [USAGE] };
      if (a === "--auto-ready") {
        if (v !== "true" && v !== "false" && v !== "") return { code: EXIT.USAGE, out: [], err: [`--auto-ready takes true or false. ${USAGE}`] };
        autoReady = v === "true";
      } else {
        batch = v.split(",").map((x) => x.trim()).filter(Boolean).map(Number);
        if (!batch.every(isIssueNumber)) return { code: EXIT.USAGE, out: [], err: [`--issues takes issue numbers with commas. ${USAGE}`] };
      }
    } else if (a.startsWith("-") || file !== null) return { code: EXIT.USAGE, out: [], err: [`Unknown argument ${JSON.stringify(a)}. ${USAGE}`] };
    else file = a;
  }
  if (file === null) return { code: EXIT.USAGE, out: [], err: [USAGE] };
  let text;
  try {
    text = readFile(resolve(file));
  } catch (e) {
    return { code: EXIT.INPUT, out: [], err: [`Cannot read ${file} (${e.code ?? e.message}). Fix: write the plan file before this check.`] };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { code: EXIT.PROBLEMS, out: [], err: [`plan: json: The plan is not JSON (${e.message}). Fix: write valid JSON.`] };
  }
  const { problems, plan } = checkPlan(raw, { autoReady, batch });
  if (plan === null) return { code: EXIT.PROBLEMS, out: [], err: problems.map((p) => `${p.where}: ${p.rule}: ${p.message}. Fix: ${p.fix}.`) };
  return { code: EXIT.OK, out: [JSON.stringify(plan)], err };
}

/** True when this file is the script that node started. Compares real paths. */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const r = run(process.argv.slice(2));
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(`explore-plan: ${l}`);
  process.exitCode = r.code;
}
