#!/usr/bin/env node
// fence-audit: lists the skill rules that end with `No fence yet`, and holds a ratchet on their count.
//
// A rule with `No fence yet` is a sentence that an agent can skip or a brief can override. A rule with
// `Held by:` has a script or a test. Each skill has a count in the baseline file. The check fails when
// a skill has more unfenced rules than its baseline. To add one, a person raises the baseline with
// `--write` in the same commit, so each new unfenced rule is a choice that a reviewer can see.
//
// Usage (from the repo root):
//   node scripts/fence-audit.mjs                check the counts against the baseline (default)
//   node scripts/fence-audit.mjs --list [skill] print each unfenced rule with its file and line
//   node scripts/fence-audit.mjs --write        write the current counts to the baseline
//   add --json for machine output, --root <dir> for another repo root
// Exit 0 clean, 1 a skill is over its baseline, 2 usage or read error.

import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lint, LintError } from "./skill-lint.mjs";

export const BASELINE = "scripts/fence-baseline.json";
const USAGE = "Usage: node scripts/fence-audit.mjs [--list [skill] | --write] [--json] [--root <dir>]";

export class AuditError extends Error {}

/** The skill of a path such as `skills/build/SKILL.md`, or null. */
export function skillOf(path) {
  return /^skills\/([^/]+)\//.exec(String(path).split("\\").join("/"))?.[1] ?? null;
}

/** The rule text of one unfenced line. A line with only `No fence yet` takes the line above it. */
export function ruleText(lines, lineNo) {
  const own = String(lines[lineNo - 1] ?? "").trim();
  const bare = own.replace(/No fence yet(?:\s*\(planned:[^)]*\))?[`*_.]*\s*$/, "").trim();
  if (bare) return bare;
  for (let i = lineNo - 2; i >= 0; i--) {
    const t = String(lines[i] ?? "").trim();
    if (t) return t;
  }
  return "";
}

/** Group the unfenced rules of a skill-lint result by skill. */
export function audit(root) {
  let result;
  try {
    result = lint(root);
  } catch (e) {
    if (e instanceof LintError) throw new AuditError(e.message);
    throw e;
  }
  const cache = new Map();
  const read = (p) => {
    if (!cache.has(p)) cache.set(p, readFileSync(join(result.root, p), "utf8").split(/\r?\n/));
    return cache.get(p);
  };
  const bySkill = {};
  for (const u of result.unfenced) {
    const skill = skillOf(u.path);
    if (!skill) continue;
    (bySkill[skill] ??= []).push({ path: u.path, line: u.line, rule: ruleText(read(u.path), u.line) });
  }
  return bySkill;
}

/** Compare the counts with a baseline object. Returns the skills over and under their baseline. */
export function compare(bySkill, baseline) {
  const over = [];
  const under = [];
  const names = new Set([...Object.keys(bySkill), ...Object.keys(baseline ?? {})]);
  for (const name of [...names].sort()) {
    const now = bySkill[name]?.length ?? 0;
    const was = Number.isInteger(baseline?.[name]) ? baseline[name] : 0;
    if (now > was) over.push({ skill: name, now, baseline: was });
    else if (now < was) under.push({ skill: name, now, baseline: was });
  }
  return { over, under };
}

export function counts(bySkill) {
  return Object.fromEntries(Object.keys(bySkill).sort().map((k) => [k, bySkill[k].length]));
}

function readBaseline(root) {
  const file = join(root, BASELINE);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new AuditError(`cannot read ${BASELINE}. Fix: run node scripts/fence-audit.mjs --write once, and commit the file`);
  }
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not an object");
    return data;
  } catch (e) {
    throw new AuditError(`${BASELINE} is not a JSON object of skill counts (${e.message}). Fix: run node scripts/fence-audit.mjs --write`);
  }
}

export function main(argv, out = console.log, err = console.error) {
  const o = { mode: "check", skill: null, json: false, root: "." };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      out(USAGE);
      return 0;
    }
    if (a === "--list") {
      o.mode = "list";
      if (argv[i + 1] && !argv[i + 1].startsWith("-")) o.skill = argv[++i];
    } else if (a === "--write") o.mode = "write";
    else if (a === "--json") o.json = true;
    else if (a === "--root") {
      if (!argv[i + 1]) {
        err(`fence-audit: --root needs a folder. Fix: pass --root <dir>.\n${USAGE}`);
        return 2;
      }
      o.root = argv[++i];
    } else {
      err(`fence-audit: unknown argument ${a}. Fix: use --list, --write, --json or --root.\n${USAGE}`);
      return 2;
    }
  }
  const root = resolve(o.root);
  try {
    const bySkill = audit(root);
    if (o.mode === "list") {
      if (o.skill && !bySkill[o.skill]) {
        out(o.json ? "[]" : `${o.skill}: 0 unfenced rule(s).`);
        return 0;
      }
      const names = o.skill ? [o.skill] : Object.keys(bySkill).sort();
      if (o.json) {
        out(JSON.stringify(names.flatMap((n) => bySkill[n].map((r) => ({ skill: n, ...r }))), null, 2));
        return 0;
      }
      for (const n of names) {
        out(`## ${n}: ${bySkill[n].length} unfenced rule(s)`);
        for (const r of bySkill[n]) out(`${r.path}:${r.line}  ${r.rule.slice(0, 200)}`);
      }
      out("Sort each rule: a script can hold it (write the check, then `Held by:`), or a person decides it (keep it, and give the skill an eval).");
      return 0;
    }
    if (o.mode === "write") {
      writeFileSync(join(root, BASELINE), `${JSON.stringify(counts(bySkill), null, 2)}\n`);
      out(`${BASELINE}: wrote the counts of ${Object.keys(bySkill).length} skill(s).`);
      return 0;
    }
    const { over, under } = compare(bySkill, readBaseline(root));
    if (o.json) out(JSON.stringify({ ok: over.length === 0, over, under, counts: counts(bySkill) }, null, 2));
    else {
      for (const x of over) out(`skills/${x.skill}  fence-ratchet  ${x.now} unfenced rule(s), baseline ${x.baseline}. Fix: give the new rule a script or a test and write \`Held by:\`. If a person decides it, raise the baseline with node scripts/fence-audit.mjs --write in the same commit.`);
      for (const x of under) out(`skills/${x.skill}  fence-lower  ${x.now} unfenced rule(s), baseline ${x.baseline}. Lower the baseline with node scripts/fence-audit.mjs --write.`);
      const total = Object.values(counts(bySkill)).reduce((a, b) => a + b, 0);
      out(`${total} unfenced rule(s) in ${Object.keys(bySkill).length} skill(s), ${over.length} over the baseline.`);
    }
    return over.length === 0 ? 0 : 1;
  } catch (e) {
    if (e instanceof AuditError) {
      err(`fence-audit: ${e.message}.`);
      return 2;
    }
    throw e;
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) process.exitCode = main(process.argv.slice(2));
