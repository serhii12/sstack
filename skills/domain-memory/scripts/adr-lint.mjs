#!/usr/bin/env node
// adr-lint: checks architecture decision records (ADRs) against skills/domain-memory/ADR-FORMAT.md.
//
// Rules, per ADR file (excluding 0000-template.md):
//   file-name   file name is NNNN-short-title.md (four digits, lowercase words joined by -)
//   number      no two ADR files in one folder share the same NNNN number
//   frontmatter no YAML frontmatter block (`---`)
//   title       first non-empty line is `# NNNN: <title>`, with NNNN matching the file name
//   status      exactly one `**Status:** <form>` line outside fences, using `proposed`,
//               `accepted`, or `superseded by NNNN`. Plain `Status:` and `## Status` fail.
//   date        exactly one `**Date:** YYYY-MM-DD` line with a valid calendar date
//   supersede   `superseded by NNNN` names an existing record in the same folder, not itself,
//               and creates no supersede cycle
//   revisit     if `## Revisit if` is present, it is not empty
//   length      non-blank lines stay within the half-page limit (--max-lines, default 45)
//   immutable   with `--git-base <ref>`, an accepted/superseded ADR that already existed in
//               `<ref>` may change only its `**Status:**` line to `superseded by NNNN`
//
// Usage (from project root):
//   node .claude/skills/domain-memory/scripts/adr-lint.mjs [--max-lines <n>] [--git-base <ref>] [path...]
// Default target: docs/adr plus any per-context docs/adr folders linked from GLOSSARY-MAP.md.
// Exit 0 clean, 1 problems found, 2 usage or read error.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node .claude/skills/domain-memory/scripts/adr-lint.mjs [--max-lines <n>] [--git-base <ref>] [path...]";
export const STATUS_FORMS = ["proposed", "accepted", "superseded by NNNN"];
export const DEFAULT_MAX_LINES = 45;

const FILE_NAME = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const STATUS_BOLD = /^\*\*Status:\*\*[ \t]+(.+?)[ \t]*$/;
const STATUS_BAD = /^(?:Status:|##\s+Status\b)/i;
const STATUS_SUPERSEDED = /^superseded by (\d{4})$/;
const DATE_LINE = /^\*\*Date:\*\*[ \t]+(\d{4})-(\d{2})-(\d{2})[ \t]*$/;

export class AdrLintError extends Error {}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function scan(text) {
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

function validDate(y, m, d) {
  const yi = Number(y);
  const mi = Number(m);
  const di = Number(d);
  if (mi < 1 || mi > 12 || di < 1 || di > 31) return false;
  const dt = new Date(Date.UTC(yi, mi - 1, di));
  return dt.getUTCFullYear() === yi && dt.getUTCMonth() === mi - 1 && dt.getUTCDate() === di;
}

/** Check one ADR text. Returns { problems, number, status, supersedes }. */
export function checkAdr(fileName, text, { maxLines = DEFAULT_MAX_LINES } = {}) {
  const problems = [];
  const add = (line, rule, message, fix) => problems.push({ line, rule, message, fix });
  const lines = scan(text);
  const prose = lines.filter((l) => !l.fence);

  const nm = FILE_NAME.exec(fileName);
  const fileNum = nm ? nm[1] : null;
  if (!nm) {
    add(1, "file-name", `file name \`${fileName}\` is not \`NNNN-short-title.md\``, "rename the file to four digits, a dash and lowercase words joined by dashes, such as `0001-use-sqlite.md`.");
  } else if (fileNum === "0000" && fileName !== "0000-template.md") {
    add(1, "file-name", `number \`0000\` is reserved for \`0000-template.md\``, "renumber the record starting at `0001`.");
  }

  const first = lines.find((l) => l.t.trim() !== "");
  if (first && first.t.trim() === "---") {
    add(first.n, "frontmatter", "ADR uses YAML frontmatter", "remove the `---` frontmatter block and put `**Status:**` and `**Date:**` below the `# NNNN: <title>` heading.");
  }

  const titleLine = prose.find((l) => l.t.trim() !== "" && l.t.trim() !== "---");
  const titleMatch = titleLine ? /^#\s+(\d{4}):\s*(\S.*)$/.exec(titleLine.t.trim()) : null;
  if (!titleMatch) {
    add(titleLine ? titleLine.n : 1, "title", "first heading is not `# NNNN: <short title>`", "make the first line `# NNNN: <short title>` with the record number.");
  } else if (fileNum && titleMatch[1] !== fileNum) {
    add(titleLine.n, "title", `heading number \`${titleMatch[1]}\` does not match file number \`${fileNum}\``, `change the heading to \`# ${fileNum}: ${titleMatch[2]}\` or rename the file.`);
  }

  const boldStatuses = [];
  for (const l of prose) {
    const trimmed = l.t.trim();
    if (STATUS_BOLD.test(trimmed)) {
      boldStatuses.push({ n: l.n, value: STATUS_BOLD.exec(trimmed)[1] });
    } else if (STATUS_BAD.test(trimmed)) {
      add(l.n, "status", `status line \`${trimmed}\` does not use bold \`**Status:**\``, "write `**Status:** proposed`, `**Status:** accepted` or `**Status:** superseded by NNNN`.");
    }
  }

  let status = null;
  let supersedes = null;
  if (boldStatuses.length === 0) {
    add(1, "status", "no `**Status:**` line", "add `**Status:** proposed`, `**Status:** accepted` or `**Status:** superseded by NNNN`.");
  } else {
    if (boldStatuses.length > 1) {
      for (const extra of boldStatuses.slice(1)) {
        add(extra.n, "status", `more than one \`**Status:**\` line (first is on line ${boldStatuses[0].n})`, "keep one `**Status:**` line and delete the others.");
      }
    }
    const s = boldStatuses[0];
    const sup = STATUS_SUPERSEDED.exec(s.value);
    if (s.value === "proposed" || s.value === "accepted") {
      status = s.value;
    } else if (sup) {
      status = "superseded";
      supersedes = sup[1];
    } else {
      add(s.n, "status", `status \`${s.value}\` is not one of ${STATUS_FORMS.join(", ")}`, "use `proposed`, `accepted` or `superseded by NNNN`.");
    }
  }

  const dates = prose.map((l) => ({ n: l.n, m: DATE_LINE.exec(l.t.trim()) })).filter((x) => x.m);
  if (dates.length === 0) {
    add(1, "date", "no `**Date:** YYYY-MM-DD` line", "add `**Date:** YYYY-MM-DD` below the status line.");
  } else {
    for (const extra of dates.slice(1)) {
      add(extra.n, "date", `more than one \`**Date:**\` line (first is on line ${dates[0].n})`, "keep one `**Date:**` line.");
    }
    const [, y, m, d] = dates[0].m;
    if (!validDate(y, m, d)) {
      add(dates[0].n, "date", `date \`${y}-${m}-${d}\` is not a valid calendar date`, "write a real date in `YYYY-MM-DD` format.");
    }
  }

  const revisitHeading = prose.find((l) => /^##\s+Revisit if\s*$/i.test(l.t.trim()));
  if (revisitHeading) {
    const nextHeading = prose.find((l) => l.n > revisitHeading.n && /^#{1,2}\s/.test(l.t.trim()));
    const end = nextHeading ? nextHeading.n : Infinity;
    const body = lines.filter((l) => l.n > revisitHeading.n && l.n < end && l.t.trim() !== "");
    if (body.length === 0) {
      add(revisitHeading.n, "revisit", "`## Revisit if` section is empty", "add the user's revisit condition or remove the section.");
    }
  }

  const contentLines = lines.filter((l) => l.t.trim() !== "").length;
  if (contentLines > maxLines) {
    add(maxLines + 1, "length", `record has ${contentLines} non-empty lines (limit ${maxLines})`, "shorten the record to half a page and drop sections without real content.");
  }

  return { problems, number: fileNum, status, supersedes, statusLine: boldStatuses[0]?.n ?? 1 };
}

/** Check whether changing oldText -> newText only updates `**Status:**` to `superseded by NNNN`. */
export function checkImmutability(oldText, newText) {
  const oldLines = String(oldText).replace(/^\uFEFF/, "").split(/\r?\n/);
  const newLines = String(newText).replace(/^\uFEFF/, "").split(/\r?\n/);
  const oldStatusLine = oldLines.find((l) => STATUS_BOLD.test(l.trim()));
  if (!oldStatusLine) return null;
  const oldVal = STATUS_BOLD.exec(oldStatusLine.trim())[1];
  if (oldVal === "proposed") return null; // proposed ADRs can still be edited before acceptance
  if (oldLines.length !== newLines.length) {
    return "accepted ADR changed lines other than its `**Status:**` line";
  }
  const diffs = [];
  for (let i = 0; i < oldLines.length; i++) {
    if (oldLines[i] !== newLines[i]) diffs.push(i);
  }
  if (diffs.length === 0) return null;
  if (diffs.length > 1) return "accepted ADR changed more than its `**Status:**` line";
  const idx = diffs[0];
  const oldM = STATUS_BOLD.exec(oldLines[idx].trim());
  const newM = STATUS_BOLD.exec(newLines[idx].trim());
  if (!oldM || !newM || !STATUS_SUPERSEDED.test(newM[1])) {
    return "accepted ADR can only change its `**Status:**` line to `superseded by NNNN`";
  }
  return null;
}

/** Discover ADR folders from root (docs/adr and any contexts in GLOSSARY-MAP.md). */
export function discoverAdrDirs(root) {
  const dirs = new Set();
  const rootAdr = join(root, "docs", "adr");
  if (isDir(rootAdr)) dirs.add(rootAdr);
  const mapPath = join(root, "GLOSSARY-MAP.md");
  if (isFile(mapPath)) {
    const mapText = readFileSync(mapPath, "utf8");
    for (const m of mapText.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
      const target = resolve(root, m[1]);
      const ctxAdr = join(dirname(target), "docs", "adr");
      if (isDir(ctxAdr)) dirs.add(ctxAdr);
    }
  }
  return [...dirs].sort();
}

function gitShow(root, ref, relPath) {
  const r = spawnSync("git", ["-C", root, "show", `${ref}:${relPath}`], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

function lintDir(dir, root, { maxLines = DEFAULT_MAX_LINES, gitBase = null } = {}) {
  const problems = [];
  let files = 0;
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md") && e.name !== "0000-template.md")
    .map((e) => e.name)
    .sort();

  const byNum = new Map();
  const parsed = [];
  for (const name of entries) {
    const full = join(dir, name);
    const rel = relative(root, full) || name;
    let text;
    try {
      text = readFileSync(full, "utf8");
    } catch (e) {
      throw new AdrLintError(`cannot read ${full}: ${e.message}`);
    }
    files++;
    const res = checkAdr(name, text, { maxLines });
    for (const p of res.problems) problems.push({ path: rel, ...p });
    if (res.number) {
      if (byNum.has(res.number)) {
        problems.push({
          path: rel,
          line: 1,
          rule: "number",
          message: `\`${name}\` has the same number \`${res.number}\` as \`${byNum.get(res.number)}\``,
          fix: "renumber one record to the next free four-digit number.",
        });
      } else {
        byNum.set(res.number, name);
      }
    }
    if (gitBase) {
      const prev = gitShow(root, gitBase, rel.replace(/\\/g, "/"));
      if (prev !== null) {
        const err = checkImmutability(prev, text);
        if (err) {
          problems.push({
            path: rel,
            line: 1,
            rule: "immutable",
            message: err,
            fix: "restore the old record and write a new ADR that supersedes it.",
          });
        }
      }
    }
    parsed.push({ name, rel, res });
  }

  const supEdges = new Map();
  for (const { rel, res } of parsed) {
    if (!res.supersedes) continue;
    if (res.number && res.supersedes === res.number) {
      problems.push({
        path: rel,
        line: res.statusLine,
        rule: "supersede",
        message: `record \`${res.number}\` cannot supersede itself`,
        fix: "name the newer record that replaces this decision.",
      });
      continue;
    }
    if (!byNum.has(res.supersedes)) {
      problems.push({
        path: rel,
        line: res.statusLine,
        rule: "supersede",
        message: `\`superseded by ${res.supersedes}\` names no record in ${relative(root, dir) || "."}/`,
        fix: `create \`${res.supersedes}-<short-title>.md\` or fix the record number.`,
      });
      continue;
    }
    if (res.number) supEdges.set(res.number, res.supersedes);
  }

  for (const { rel, res } of parsed) {
    if (!res.number || !supEdges.has(res.number)) continue;
    const seen = new Set([res.number]);
    let cur = supEdges.get(res.number);
    while (cur && supEdges.has(cur)) {
      if (seen.has(cur)) {
        problems.push({
          path: rel,
          line: res.statusLine,
          rule: "supersede",
          message: `supersede cycle involving record \`${res.number}\``,
          fix: "break the supersede cycle so records point forward to a newer decision.",
        });
        break;
      }
      seen.add(cur);
      cur = supEdges.get(cur);
    }
  }

  return { files, problems };
}

export function lint(targets = [], { root = ".", maxLines = DEFAULT_MAX_LINES, gitBase = null } = {}) {
  const rootDir = resolve(root);
  const problems = [];
  let files = 0;

  if (targets.length === 0) {
    for (const dir of discoverAdrDirs(rootDir)) {
      const r = lintDir(dir, rootDir, { maxLines, gitBase });
      files += r.files;
      problems.push(...r.problems);
    }
  } else {
    for (const t of targets) {
      const abs = resolve(t);
      if (isDir(abs)) {
        const r = lintDir(abs, rootDir, { maxLines, gitBase });
        files += r.files;
        problems.push(...r.problems);
      } else if (isFile(abs)) {
        const name = basename(abs);
        if (name === "0000-template.md") continue;
        const text = readFileSync(abs, "utf8");
        const rel = relative(rootDir, abs) || t;
        files++;
        const r = checkAdr(name, text, { maxLines });
        for (const p of r.problems) problems.push({ path: rel, ...p });
        if (r.supersedes) {
          const dir = dirname(abs);
          const siblings = readdirSync(dir).filter((f) => f.startsWith(`${r.supersedes}-`) && f.endsWith(".md"));
          if (r.number && r.supersedes === r.number) {
            problems.push({ path: rel, line: r.statusLine, rule: "supersede", message: `record \`${r.number}\` cannot supersede itself`, fix: "name the newer record that replaces this decision." });
          } else if (siblings.length === 0) {
            problems.push({ path: rel, line: r.statusLine, rule: "supersede", message: `\`superseded by ${r.supersedes}\` names no record in ${relative(rootDir, dir) || "."}/`, fix: `create \`${r.supersedes}-<short-title>.md\` or fix the record number.` });
          }
        }
        if (gitBase) {
          const prev = gitShow(rootDir, gitBase, rel.replace(/\\/g, "/"));
          if (prev !== null) {
            const err = checkImmutability(prev, text);
            if (err) problems.push({ path: rel, line: 1, rule: "immutable", message: err, fix: "restore the old record and write a new ADR that supersedes it." });
          }
        }
      } else {
        throw new AdrLintError(`cannot read ${t}: path does not exist`);
      }
    }
  }

  problems.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
  return { files, problems };
}

export function formatProblem(p) {
  return `${p.path}:${p.line}  ${p.rule}  ${p.message}. Fix: ${p.fix}`;
}

export function main(argv, out = console.log, err = console.error) {
  let maxLines = DEFAULT_MAX_LINES;
  let gitBase = null;
  const targets = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      out(USAGE);
      return 0;
    }
    if (a === "--max-lines") {
      const v = argv[++i];
      if (v === undefined || !/^[1-9]\d*$/.test(v)) {
        err(`adr-lint: --max-lines needs a whole number of 1 or more. Fix: pass --max-lines 45.\n${USAGE}`);
        return 2;
      }
      maxLines = Number(v);
      continue;
    }
    if (a === "--git-base") {
      const v = argv[++i];
      if (!v) {
        err(`adr-lint: --git-base needs a git ref. Fix: pass --git-base origin/main.\n${USAGE}`);
        return 2;
      }
      gitBase = v;
      continue;
    }
    if (a.startsWith("-")) {
      err(`adr-lint: unknown option ${a}. Fix: use only --max-lines or --git-base.\n${USAGE}`);
      return 2;
    }
    targets.push(a);
  }
  let r;
  try {
    r = lint(targets, { maxLines, gitBase });
  } catch (e) {
    err(`adr-lint: ${e.message}. Fix: check the path and run again.\n${USAGE}`);
    return 2;
  }
  for (const p of r.problems) out(formatProblem(p));
  out(`${r.files} ADR file(s) checked, ${r.problems.length} problem(s).`);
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
