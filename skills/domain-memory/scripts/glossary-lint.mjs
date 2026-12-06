#!/usr/bin/env node
// glossary-lint: checks GLOSSARY.md and GLOSSARY-MAP.md against skills/domain-memory/GLOSSARY-FORMAT.md.
//
// Rules:
//   heading      file has `# <Context>` and `## Language`
//   placeholder  starter `<...>` placeholders must be replaced once real terms exist
//   term         each term under `## Language` uses `**<Term>**:`, is unique, and has a 1-2 sentence definition
//   avoid-clash  no defined term appears on any `_Avoid_:` line
//   bold-ref     every `**Term**` inside a definition matches a defined term in the same glossary
//   code-detail  no inline code spans, file extensions, function calls (`fn()`), or source paths in definitions
//   map-link     every `[Name](path)` under `## Contexts` in GLOSSARY-MAP.md points to an existing file
//
// Usage (from project root):
//   node .agents/skills/domain-memory/scripts/glossary-lint.mjs [file-or-root...]
// Exit 0 clean, 1 problems found, 2 usage or read error.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node .agents/skills/domain-memory/scripts/glossary-lint.mjs [file-or-root...]";
const TERM_HEAD = /^\*\*([^*:\n]+)\*\*:\s*(.*)$/;
const AVOID_LINE = /^_Avoid_:\s*(.+)$/;
const CODE_EXT = /\b[\w-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|go|rs|sql|json|yaml|yml|md|sh)\b/i;
const SOURCE_PATH = /(?:^|\s)(?:src|lib|app|pkg|packages|docs|skills|scripts)\/[\w./-]+/;
const FUNC_CALL = /\b[a-z_][A-Za-z0-9_]*\(\)/;
const PLACEHOLDER_RE = /<[^>\n]+>/;

export class GlossaryLintError extends Error {}

function stripHtmlComments(text) {
  return String(text).replace(/^\uFEFF/, "").replace(/<!--[\s\S]*?-->/g, (m) => "\n".repeat((m.match(/\n/g) || []).length));
}

function countSentences(text) {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return 0;
  const parts = cleaned.split(/[.!?]+(?:\s+|$)/).map((s) => s.trim()).filter(Boolean);
  return parts.length;
}

/** Check one GLOSSARY.md text. Returns array of { line, rule, message, fix }. */
export function checkGlossary(input) {
  const problems = [];
  const add = (line, rule, message, fix) => problems.push({ line, rule, message, fix });
  const text = stripHtmlComments(input);
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();

  const h1 = lines.findIndex((l) => /^#\s+\S/.test(l.trim()));
  if (h1 === -1) add(1, "heading", "no `# <Context>` title heading", "add a `# <Context Name>` heading at the top.");
  const langIdx = lines.findIndex((l) => /^##\s+Language\s*$/i.test(l.trim()));
  if (langIdx === -1) {
    add(1, "heading", "no `## Language` section", "add a `## Language` section for glossary terms.");
    return problems;
  }

  // Parse term entries under ## Language (subheadings ### are allowed for clusters).
  const entries = [];
  let cur = null;
  for (let i = langIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const n = i + 1;
    if (/^##\s+/.test(trimmed)) break;
    if (trimmed === "" || /^###\s+/.test(trimmed)) {
      if (cur) {
        entries.push(cur);
        cur = null;
      }
      continue;
    }
    const tm = TERM_HEAD.exec(trimmed);
    if (tm) {
      if (cur) entries.push(cur);
      cur = { name: tm[1].trim(), line: n, defLines: tm[2].trim() ? [{ n, text: tm[2].trim() }] : [], avoids: [] };
      continue;
    }
    const am = AVOID_LINE.exec(trimmed);
    if (am && cur) {
      cur.avoids.push({ n, terms: am[1].split(",").map((s) => s.trim()).filter(Boolean) });
      continue;
    }
    if (cur) cur.defLines.push({ n, text: trimmed });
  }
  if (cur) entries.push(cur);

  // Starter-only template (all entries contain angle-bracket placeholders) is clean until first real term.
  const realEntries = entries.filter((e) => !PLACEHOLDER_RE.test(e.name));
  if (realEntries.length === 0 && entries.length > 0 && entries.every((e) => PLACEHOLDER_RE.test(e.name))) {
    return problems;
  }

  // Once real terms exist, reject any leftover starter placeholders.
  lines.forEach((l, idx) => {
    if (PLACEHOLDER_RE.test(l)) {
      add(idx + 1, "placeholder", `starter placeholder remains: \`${l.trim()}\``, "replace all `<...>` placeholders with real context text.");
    }
  });

  const defined = new Map();
  for (const e of realEntries) {
    const key = e.name.toLowerCase();
    if (defined.has(key)) {
      add(e.line, "term", `duplicate term \`${e.name}\` (first defined on line ${defined.get(key).line})`, "keep one definition for each term.");
    } else {
      defined.set(key, e);
    }
    const defText = e.defLines.map((d) => d.text).join(" ").trim();
    if (!defText) {
      add(e.line, "term", `term \`${e.name}\` has no definition`, "write one or two sentences stating what the term is.");
      continue;
    }
    const sCount = countSentences(defText);
    if (sCount > 2) {
      add(e.line, "term", `definition of \`${e.name}\` has ${sCount} sentences (limit 2)`, "shorten the definition to one or two sentences.");
    }
    for (const dl of e.defLines) {
      if (/`[^`]+`/.test(dl.text) || CODE_EXT.test(dl.text) || SOURCE_PATH.test(dl.text) || FUNC_CALL.test(dl.text)) {
        add(dl.n, "code-detail", `definition of \`${e.name}\` contains code detail`, "remove file names, paths, function names and inline code. Keep only domain concepts.");
      }
    }
  }

  for (const e of realEntries) {
    for (const dl of e.defLines) {
      for (const m of dl.text.matchAll(/\*\*([^*]+)\*\*/g)) {
        const ref = m[1].trim();
        const refLow = ref.toLowerCase();
        const singular = refLow.endsWith("s") ? refLow.slice(0, -1) : refLow;
        if (!defined.has(refLow) && !defined.has(singular)) {
          add(dl.n, "bold-ref", `bold reference \`**${ref}**\` in \`${e.name}\` is not a defined glossary term`, `define \`**${ref}**:\` in this glossary or remove the bold formatting.`);
        }
      }
    }
    for (const av of e.avoids) {
      for (const word of av.terms) {
        const low = word.toLowerCase();
        if (defined.has(low)) {
          add(av.n, "avoid-clash", `avoided word \`${word}\` clashes with defined term \`${defined.get(low).name}\``, "remove the clash or ask the user which term wins.");
        }
      }
    }
  }

  problems.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
  return problems;
}

/** Check GLOSSARY-MAP.md links and return discovered glossary paths. */
export function checkGlossaryMap(mapPath, root) {
  const problems = [];
  const glossaries = [];
  const text = stripHtmlComments(readFileSync(mapPath, "utf8"));
  const lines = text.split(/\r?\n/);
  const relMap = relative(root, mapPath) || basename(mapPath);
  const ctxIdx = lines.findIndex((l) => /^##\s+Contexts\s*$/i.test(l.trim()));
  if (ctxIdx === -1) {
    problems.push({ path: relMap, line: 1, rule: "heading", message: "GLOSSARY-MAP.md has no `## Contexts` section", fix: "add `## Contexts` with links to each `GLOSSARY.md`." });
    return { problems, glossaries };
  }
  for (let i = ctxIdx + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^##\s+/.test(t)) break;
    for (const m of t.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
      const target = resolve(dirname(mapPath), m[1]);
      if (!existsSync(target) || !statSync(target).isFile()) {
        problems.push({ path: relMap, line: i + 1, rule: "map-link", message: `context link \`${m[1]}\` points to a file that does not exist`, fix: `create \`${m[1]}\` or fix the link in GLOSSARY-MAP.md.` });
      } else {
        glossaries.push(target);
      }
    }
  }
  return { problems, glossaries };
}

export function lint(targets = [], { root = "." } = {}) {
  const rootDir = resolve(root);
  const problems = [];
  const toCheck = new Set();

  const inspectRoot = (dir) => {
    const mapPath = join(dir, "GLOSSARY-MAP.md");
    if (existsSync(mapPath) && statSync(mapPath).isFile()) {
      const r = checkGlossaryMap(mapPath, rootDir);
      problems.push(...r.problems);
      for (const g of r.glossaries) toCheck.add(g);
    }
    const gPath = join(dir, "GLOSSARY.md");
    if (existsSync(gPath) && statSync(gPath).isFile()) toCheck.add(gPath);
  };

  if (targets.length === 0) {
    inspectRoot(rootDir);
  } else {
    for (const t of targets) {
      const abs = resolve(t);
      if (!existsSync(abs)) throw new GlossaryLintError(`cannot read ${t}: path does not exist`);
      if (statSync(abs).isDirectory()) inspectRoot(abs);
      else if (basename(abs) === "GLOSSARY-MAP.md") {
        const r = checkGlossaryMap(abs, rootDir);
        problems.push(...r.problems);
        for (const g of r.glossaries) toCheck.add(g);
      } else {
        toCheck.add(abs);
      }
    }
  }

  for (const file of [...toCheck].sort()) {
    const rel = relative(rootDir, file) || basename(file);
    const text = readFileSync(file, "utf8");
    for (const p of checkGlossary(text)) problems.push({ path: rel, ...p });
  }

  problems.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
  return { files: toCheck.size, problems };
}

export function formatProblem(p) {
  return `${p.path}:${p.line}  ${p.rule}  ${p.message}. Fix: ${p.fix}`;
}

export function main(argv, out = console.log, err = console.error) {
  const targets = [];
  for (const a of argv) {
    if (a === "-h" || a === "--help") {
      out(USAGE);
      return 0;
    }
    if (a.startsWith("-")) {
      err(`glossary-lint: unknown option ${a}. Fix: pass a glossary file or directory path.\n${USAGE}`);
      return 2;
    }
    targets.push(a);
  }
  let r;
  try {
    r = lint(targets);
  } catch (e) {
    err(`glossary-lint: ${e.message}. Fix: check the path and run again.\n${USAGE}`);
    return 2;
  }
  for (const p of r.problems) out(formatProblem(p));
  out(`${r.files} glossary file(s) checked, ${r.problems.length} problem(s).`);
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
