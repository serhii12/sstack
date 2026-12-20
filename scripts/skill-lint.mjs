#!/usr/bin/env node
// skill-lint: checks each skill in skills/ (SKILL.md, references/ and its other .md files, agents/openai.yaml) and each eval in evals/.
// This file is the source of the rules. Each finding names its rule and its limit, and gives a fix.
//
// Adapted from MIT-licensed sources (see NOTICE):
// - mattpocock/skills scripts/check-frontmatter.mjs (Matt Pocock): the
//   `^---\n...\n---` frontmatter match and the "name and description must be
//   non-empty strings" check. We replaced the `yaml` package with a small
//   parser for the `key: value` subset.
// - kcd-skills test/kcd-skills-cli.test.mjs (Kent C. Dodds): the idea that every
//   file a skill points to must exist, with a message that says how to fix it.
// - kcd-skills test/skill-text.test.mjs (Kent C. Dodds): the per-line dash scan
//   with `file:line` hits. We added en dashes, semicolons, code-block handling.
// - ratstack apps/site/scripts/generate-content.ts (Joel Hooks): the rule that a
//   skill's frontmatter name must match its folder, with "what is wrong / fix".
//
// Usage: node scripts/skill-lint.mjs [--json] [rootDir]
// Exit 0 clean, 1 problems found, 2 usage or read error.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { FILES as GENERATED_FILES, TREES as GENERATED_TREES, isMain } from "./gen-assets.mjs";
import { openaiYaml } from "./openai-yaml.mjs";

const REPO_PREFIXES = ["skills", "hooks", "scripts", "templates", "tests"];
const MAX_LINES = 150;
const MAX_NAME_LENGTH = 64;
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_DESCRIPTION_LENGTH = 1024;
// A typed skill shows its description to the user as one short line. The longest one in this repo has 200 characters.
const MAX_TYPED_DESCRIPTION_LENGTH = 200;
// A person picks the model. A skill that names one takes that decision away.
// `GEMINI.md`, the `.gemini/` folder and the Gemini CLI are files and a tool of the project, not a model.
const MODEL_NAME_RE = /\b(?:opus|sonnet|haiku|claude-\d[\w.-]*|gpt-\d[\w.-]*|(?<![/.])o[1-9](?:-(?:mini|pro|preview))?|(?<!\.)gemini(?:-\d[\w.-]*)?(?!\.md|\/|\s+cli\b)|llama(?:-?\d[\w.-]*)?)\b/i;
const AUTHOR_ARTIFACT_RE = /\b(?:Kody|Greptile|XState|Alchemy|Cloudflare|rat-stack|ratstack)\b/gi;
const REF_CONTENTS_LINE_LIMIT = 100;
const REF_CONTENTS_TOP_LINES = 15;
const REF_CONTENTS_RE = /^(?:#{2,3}\s+)?Contents\b/i;
// Evals: each skill has at least 3, and each eval file has four parts in this order.
const MIN_EVALS = 3;
const EVAL_FILE_RE = /^\d\d-.+\.md$/;
const EVAL_PARTS = [
  { re: /^##\s+(?:User prompt|Prompt)\s*$/i, heading: "## Prompt" },
  { re: /^##\s+Setup\s*$/i, heading: "## Setup" },
  { re: /^##\s+Expected behaviors?\s*$/i, heading: "## Expected behaviors" },
  { re: /^##\s+(?:What a failure|Failure) looks like\s*$/i, heading: "## Failure looks like" },
];
// A skill names its own files from the skill root (`scripts/x.mjs`) and the files of another skill as `../<skill>/...`.
// The Agent Skills standard says so. A path in the project tree, `.agents/skills/<name>/`, is only for a folder check
// and for the one command that a person runs to install the stack.
const AGENTS_SKILL_RE = /(?:^|[\s"'=(])(\.agents\/skills\/([^\s"'`)|;&]+))/gm;
// `.claude/skills/` is a link that only Claude Code makes. A skill never names it.
const CLAUDE_SKILL_RE = /(?:^|[^\w.-])(\.claude\/skills(?:\/[^\s"'`)|;&]*|(?![\w.-])))/g;
const INIT_COMMAND = "setup/scripts/init.mjs";
// `node` or `bun [run]` executing a `.mjs` path on one line. Group 1 is the path. An option with a value must use `=`.
// The code spans of a line are joined with a newline, so the command must not cross a newline.
const NODE_SCRIPT_RE = /(?:^|[\s"'=(;&|])(?:node|bun(?:[ \t]+run)?)[ \t]+(?:-[\w-]+(?:=\S+)?[ \t]+)*([^\s"'`)|;&]+\.mjs)(?![\w.-])/gm;
// The Agent Skills standard keeps the docs of a skill in `references/`. A `.md` file beside SKILL.md is a finding.
const REFS_DIR = "references";
// A path from the skill root in backticks, such as `references/RULES.md` or `../code-craft/references/RULES.md`.
const ROOT_PATH_RE = /^(?:\.\.\/[\w.-]+\/)?references\/[\w.-]+(?:\/[\w.-]+)*\.(?:md|mjs|json|sh)$/;
// Files that a skill names because they live in the user's project, not here.
const PROJECT_FILES = new Set(["AGENTS.md", "CLAUDE.md", "GLOSSARY.md", "GLOSSARY-MAP.md", "README.md", "CONTEXT.md"]);

// Rule 4 exceptions: a typed skill can go on to these typed skills after the user approved that step.
// Each pair is [from, to]. Any other typed skill that names a typed skill must tell the user to type it.
export const ALLOWED_CHAINS = [
  ["grill", "spec"],
  ["spec", "tickets"],
  ["spec", "build"],
  ["tickets", "build"],
];

// Built-in commands of the agent tool. A skill with one of these names would clash with the command.
// Source: Claude Code built-in commands, checked 25 Nov 2026.
export const BUILT_IN_COMMANDS = ["init", "debug", "review", "code-review", "security-review", "simplify", "verify", "run", "design", "loop", "ship", "doctor"];

export class LintError extends Error {}

// ---------- frontmatter ----------

/** Parse the `key: value` subset. Returns { data, endLine } or { error: {line, message} }. */
export function parseFrontmatter(text) {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== "---") {
    return { error: { line: 1, message: "file does not start with a `---` frontmatter block" } };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) return { error: { line: 1, message: "frontmatter block is never closed with `---`" } };
  const data = {};
  for (let i = 1; i < end; i++) {
    const raw = lines[i];
    const n = i + 1;
    if (raw.trim() === "" || raw.trim().startsWith("#")) continue;
    const m = raw.match(/^([A-Za-z][\w-]*):(?:[ \t]+(.*))?$/);
    if (!m) {
      return { error: { line: n, message: `cannot parse frontmatter line \`${raw.trim()}\` (only \`key: value\` lines are supported)` } };
    }
    const key = m[1];
    if (Object.hasOwn(data, key)) return { error: { line: n, message: `duplicate frontmatter key \`${key}\`` } };
    let value = (m[2] ?? "").trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const q = value[0];
      if (value.length < 2 || !value.endsWith(q)) {
        return { error: { line: n, message: `unterminated quoted value for \`${key}\`` } };
      }
      value = value.slice(1, -1);
      if (q === '"') value = value.replace(/\\(["\\])/g, "$1");
    } else if (/^[[{&*!|>%@`]/.test(value)) {
      return { error: { line: n, message: `value of \`${key}\` starts with \`${value[0]}\`, which this parser does not support (lists, maps and block scalars are not allowed)` } };
    } else if (/: |\s#/.test(value)) {
      return { error: { line: n, message: `unquoted value of \`${key}\` contains \`: \` or \` #\`, which YAML reads differently` } };
    }
    data[key] = value;
  }
  return { data, endLine: end + 1 };
}

// ---------- text helpers ----------

function stripInlineCode(line) {
  return line.replace(/(`+)[^`]*?\1/g, "");
}

function inlineCodeSpans(line) {
  return [...line.matchAll(/(`+)([^`]*?)\1/g)].map((m) => m[2]);
}

/** Split text into per-line records with fence state. Frontmatter lines are never in a fence. */
function scanLines(text, bodyStart) {
  const raw = text.split(/\r?\n/);
  if (raw.length && raw[raw.length - 1] === "") raw.pop();
  let open = null;
  return raw.map((t, i) => {
    const n = i + 1;
    if (n <= bodyStart) return { n, t, fence: false, inFrontmatter: true };
    const m = t.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (open === null) {
      if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
        open = { ch: m[1][0], len: m[1].length };
        return { n, t, fence: true, inFrontmatter: false };
      }
      return { n, t, fence: false, inFrontmatter: false };
    }
    if (m && m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === "") open = null;
    return { n, t, fence: true, inFrontmatter: false };
  });
}

function pathExists(p) {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

function cleanPathToken(tok) {
  let t = tok.replace(/[.,:;!?]+$/, "");
  t = t.replace(/#.*$/, "").replace(/\?.*$/, "");
  t = t.replace(/:\d+(?:-\d+)?$/, "");
  return t;
}

const PLACEHOLDER = /[<>*{}$[\]]/;

/**
 * Rule 9 for one eval file, in one pass. Each part of EVAL_PARTS is a visible `## ` heading once, in order,
 * with text before the next `#` or `## ` heading. A line in a code fence or in an HTML comment is not a heading.
 * A blank line, a heading and a comment are not text. A line in a code fence is text.
 * Returns [{ line, message, fix }].
 */
export function evalPartProblems(text) {
  return scanEval(text).problems;
}

/**
 * The case of an eval: the text of its prompt and its setup, with the spaces and the case made the same.
 * Two evals with the same case test the same thing. Returns "" when the eval has no prompt text.
 */
export function evalCase(text) {
  return scanEval(text).caseKey;
}

function scanEval(text) {
  const out = [];
  const seen = EVAL_PARTS.map(() => 0); // line of the first heading of each part, 0 when not seen
  const hasText = EVAL_PARTS.map(() => false);
  const caseLines = [[], []]; // the lines of the prompt and of the setup
  const keep = (k, line) => {
    hasText[k] = true;
    caseLines[k]?.push(line);
  };
  const blamed = new Set();
  let last = -1; // the highest part seen so far
  let current = -1; // the part that the lines below belong to, -1 for none
  let openFence = null; // { ch, len } so nested fences of shorter length or different char stay code
  let inComment = false;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const n = i + 1;
    const raw = lines[i];
    if (!inComment) {
      const fm = raw.match(/^\s*(`{3,}|~{3,})(.*)$/);
      if (openFence === null) {
        if (fm && !(fm[1][0] === "`" && fm[2].includes("`"))) {
          openFence = { ch: fm[1][0], len: fm[1].length };
          continue;
        }
      } else {
        if (fm && fm[1][0] === openFence.ch && fm[1].length >= openFence.len && fm[2].trim() === "") {
          openFence = null;
        } else if (current >= 0 && raw.trim() !== "") {
          keep(current, raw.trim());
        }
        continue;
      }
    }
    // Remove the comments. A comment can start on one line and end on a later line.
    const startsHidden = inComment;
    let visible = "";
    let rest = raw;
    while (rest !== "") {
      if (inComment) {
        const end = rest.indexOf("-->");
        if (end === -1) break;
        inComment = false;
        rest = rest.slice(end + 3);
      } else {
        const start = rest.indexOf("<!--");
        if (start === -1) {
          visible += rest;
          break;
        }
        visible += rest.slice(0, start);
        inComment = true;
        rest = rest.slice(start + 4);
      }
    }
    const t = visible.trim();
    if (t === "") continue;
    // A heading is visible only when no comment hides the start of its line.
    const heading = !startsHidden && /^#{1,6}(?:\s|$)/.test(raw.trim()) ? t : null;
    if (heading === null) {
      if (current >= 0) keep(current, t);
      continue;
    }
    if (!/^#{1,2}(?:\s|$)/.test(heading)) continue; // a subheading stays in its part
    const k = EVAL_PARTS.findIndex((p) => p.re.test(heading));
    current = -1;
    if (k === -1) continue;
    const { heading: name } = EVAL_PARTS[k];
    if (seen[k]) {
      out.push({ line: n, message: `the part \`${name}\` is in the eval 2 times (first at line ${seen[k]})`, fix: `keep one \`${name}\` heading and put all its text under it.` });
      continue;
    }
    seen[k] = n;
    current = k;
    if (k < last && !blamed.has(last)) {
      blamed.add(last);
      out.push({ line: seen[last], message: `the part \`${EVAL_PARTS[last].heading}\` is above a part that comes before it`, fix: "put the parts in this order: the prompt, the setup, the expected behaviors, what a failure looks like." });
    }
    last = Math.max(last, k);
  }
  EVAL_PARTS.forEach((p, k) => {
    if (!seen[k]) out.push({ line: 1, message: `the eval has no \`${p.heading}\` part`, fix: `add a \`${p.heading}\` heading with its text.` });
    else if (!hasText[k]) out.push({ line: seen[k], message: `the part \`${p.heading}\` has no text`, fix: "write the text of the part under its heading. A comment or a subheading is not text." });
  });
  const [prompt, setup] = caseLines.map((ls) => ls.join(" ").replace(/\s+/g, " ").trim().toLowerCase());
  return { problems: out, caseKey: prompt === "" ? "" : `${prompt}\n${setup}` };
}

// ---------- lint ----------

export function lint(rootArg) {
  const root = resolve(rootArg ?? ".");
  const skillsDir = join(root, "skills");
  if (!pathExists(skillsDir) || !statSync(skillsDir).isDirectory()) {
    throw new LintError(`no skills/ directory under ${root}. Fix: run from the repo root, or pass the folder that holds skills/.`);
  }
  const problems = [];
  let noFenceYet = 0;
  const unfenced = [];
  const add = (file, line, rule, message, fix) =>
    problems.push({ path: relative(root, file) || file, line, rule, message, fix });
  // Rule 3: each `Held by:` names a path from the repo root that exists. Counts the `No fence yet` rules.
  const checkHeldBy = (file, lines) => {
    for (const l of lines) {
      if (l.fence || l.inFrontmatter) continue;
      if (/(?:^|[\s`*_.])No fence yet(?:\s*\(planned:[^)]*\))?[`*_.]*\s*$/.test(l.t)) {
        noFenceYet++;
        unfenced.push({ path: relative(root, file) || file, line: l.n, text: l.t.trim() });
      }
      const m = l.t.match(/Held by:\s*(.*)$/);
      // An example in inline code is not a rule.
      if (!m || !stripInlineCode(l.t).includes("Held by:")) continue;
      const value = m[1].trim().replace(/^`+|`+$/g, "").trim();
      if (/^planned\b/i.test(value)) {
        add(file, l.n, "held-by-planned", "`Held by:` names a planned item", "write `No fence yet (planned: ...)` until the script or test exists.");
        continue;
      }
      if (/^No fence yet/i.test(value)) continue;
      if (value === "") {
        add(file, l.n, "held-by", "`Held by:` is empty", "name the script, hook or test that enforces the rule, or write `No fence yet`.");
        continue;
      }
      for (const part of value.split(/\s*,\s*|\s+and\s+/)) {
        const p = part.replace(/\([^)]*\)/g, "").replace(/`/g, "").replace(/[.]+$/, "").trim();
        if (!p) continue;
        if (!pathExists(join(root, p))) {
          add(file, l.n, "held-by", `\`Held by: ${p}\` names a path that does not exist`, `create ${p}, fix the path, or write \`No fence yet (planned: ...)\`.`);
        }
      }
    }
  };
  // `meta` is the parsed frontmatter of a SKILL.md. Its name and description go to the agent and into agents/openai.yaml.
  // A `model` key picks the model for the person, whatever its value.
  const checkModelNames = (file, lines, meta) => {
    for (const l of lines) {
      if (l.inFrontmatter) {
        const key = meta && l.t.match(/^([A-Za-z][\w-]*):/)?.[1];
        if (key?.toLowerCase() === "model") {
          add(file, l.n, "model-name", `the frontmatter has a \`${key}\` key`, `remove the \`${key}\` key. A person picks the model.`);
          continue;
        }
        const m = (key === "name" || key === "description") && meta[key]?.match(MODEL_NAME_RE);
        if (m) add(file, l.n, "model-name", `the frontmatter \`${key}\` names the model \`${m[0]}\``, `remove the model name from the \`${key}\`, then run \`bun run gen:codex\`. A person picks the model.`);
        continue;
      }
      const m = l.t.match(MODEL_NAME_RE);
      if (m) add(file, l.n, "model-name", `skill text names the model \`${m[0]}\``, "remove the model name. A person picks the model.");
    }
  };
  // The installer copies only skill folders. So a script that a skill runs must be in a skill folder,
  // and the skill names it from its own root: `scripts/<file>`, or `../<skill>/scripts/<file>` for another skill.
  const relativeForm = (folder, rest) => {
    const [name, ...tail] = rest.split("/");
    if (tail.length === 0) return `.agents/skills/${name}/`;
    return name === folder ? tail.join("/") : `../${name}/${tail.join("/")}`;
  };
  const checkSkillPaths = (file, lines, seen, folder) => {
    const skillDir = join(skillsDir, folder);
    for (const l of lines) {
      if (l.inFrontmatter) continue;
      for (const m of l.t.matchAll(CLAUDE_SKILL_RE)) {
        const raw = cleanPathToken(m[1]);
        const key = `claude:${l.n}:${raw}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const rest = raw.replace(/^\.claude\/skills\/?/, "");
        const fix = rest === "" ? "write `.agents/skills/` for the folder of the installed skills." : `write \`${relativeForm(folder, rest)}\` in place of \`${raw}\`.`;
        add(file, l.n, "script-path", `the skill names \`${raw}\`, a link that only Claude Code makes`, fix);
      }
      const scanText = l.fence ? l.t : inlineCodeSpans(l.t).join("\n");
      for (const m of scanText.matchAll(NODE_SCRIPT_RE)) {
        const script = m[1].replace(/^\.\//, "");
        // A `.claude/skills/` path is found above. The install command and a `..` in a project path are found below.
        if (PLACEHOLDER.test(script) || script.startsWith(".claude/") || script === `.agents/skills/${INIT_COMMAND}`) continue;
        if (script.startsWith(".agents/") && script.split("/").includes("..")) continue;
        // The key of a project path is the key of the loop below, so the path gets one finding.
        const key = script.startsWith(".agents/") ? `agents:${l.n}:${script}` : `run:${l.n}:${script}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const own = script.match(/^scripts\/[^/]+$/);
        const other = script.match(/^\.\.\/([\w.-]+)\/(scripts\/[^/]+)$/);
        if (own) {
          if (!pathExists(join(skillDir, script))) {
            add(file, l.n, "script-path", `the skill runs \`${script}\`, which is not in the folder of the skill \`${folder}\``, `create skills/${folder}/${script}, or fix the path.`);
          }
        } else if (other && other[1] !== ".." && other[1] !== ".") {
          if (!pathExists(join(skillsDir, other[1], other[2]))) {
            add(file, l.n, "script-path", `the skill runs \`${script}\`, which is not in the folder of the skill \`${other[1]}\``, `create skills/${other[1]}/${other[2]}, or fix the path.`);
          }
        } else if (script.startsWith(".agents/skills/")) {
          const rest = script.slice(".agents/skills/".length);
          add(file, l.n, "script-path", `the skill runs \`${script}\` by its path in the project`, `run it as \`node ${relativeForm(folder, rest)}\`. Only the install command \`node .agents/skills/${INIT_COMMAND}\` uses the project path.`);
        } else {
          add(file, l.n, "script-path", `the skill runs \`${script}\`, which is not in a skill folder`, "put the script in the skill folder and run it as `node scripts/<file>`, or as `node ../<skill>/scripts/<file>` for a script of another skill.");
        }
      }
      for (const m of scanText.matchAll(AGENTS_SKILL_RE)) {
        const raw = cleanPathToken(m[1]);
        const rest = cleanPathToken(m[2]).replace(/\/+$/, "");
        const key = `agents:${l.n}:${raw}`;
        if (!rest || seen.has(key)) continue;
        seen.add(key);
        if (rest.split("/").includes("..")) {
          add(file, l.n, "pointer", `path \`${raw}\` leaves skills/ through \`..\``, "write a path inside skills/ with no `..`.");
          continue;
        }
        // A folder check and the install command are paths in the project. Each other file is named from a skill root.
        if (rest.includes("/") && rest !== INIT_COMMAND) {
          if (!PLACEHOLDER.test(rest)) add(file, l.n, "script-path", `the skill names \`${raw}\` by its path in the project`, `write \`${relativeForm(folder, rest)}\` in place of \`${raw}\`.`);
          else add(file, l.n, "script-path", `the skill names \`${raw}\` by its path in the project`, "write the path from the root of the skill: `scripts/<file>`, or `../<skill>/<file>` for a file of another skill.");
          continue;
        }
        if (PLACEHOLDER.test(rest)) continue;
        if (!pathExists(join(skillsDir, rest))) {
          add(file, l.n, "pointer", `path \`${raw}\` points to a file that does not exist`, `create skills/${rest}, fix the path, or remove the pointer.`);
        }
      }
    }
  };
  const checkAuthorArtifacts = (file, lines) => {
    for (const l of lines) {
      if (l.fence || l.inFrontmatter) continue;
      const prose = stripInlineCode(l.t);
      AUTHOR_ARTIFACT_RE.lastIndex = 0;
      for (const m of prose.matchAll(AUTHOR_ARTIFACT_RE)) {
        add(file, l.n, "author-artifact", `skill text contains single-author leftover \`${m[0]}\``, "remove author-specific tool or repo names from shipped skill files.");
      }
    }
  };

  const folders = readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();

  // First pass: read and parse every skill so rule 4 and 5 know each skill's type.
  const skills = new Map();
  for (const folder of folders) {
    const file = join(skillsDir, folder, "SKILL.md");
    if (!pathExists(file)) {
      add(join(skillsDir, folder), 1, "skill-file", `folder \`${folder}\` has no SKILL.md`, `add skills/${folder}/SKILL.md or remove the folder.`);
      continue;
    }
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (e) {
      throw new LintError(`cannot read ${file}: ${e.message}`);
    }
    const fm = parseFrontmatter(text);
    skills.set(folder, { folder, file, text, fm, typed: fm.data?.["disable-model-invocation"] === "true" });
  }

  for (const s of skills.values()) {
    const { folder, file, text, fm } = s;
    const skillDir = dirname(file);

    // Rule 1: frontmatter.
    if (fm.error) {
      add(file, fm.error.line, "frontmatter", fm.error.message, "use only `key: value` lines between two `---` lines. Quote values that contain `: `.");
    } else {
      for (const key of ["name", "description"]) {
        if (typeof fm.data[key] !== "string" || fm.data[key].trim() === "") {
          add(file, 1, "frontmatter", `missing or empty \`${key}\``, `add \`${key}: ...\` to the frontmatter.`);
        }
      }
      if (fm.data.name) {
        if (fm.data.name.length > MAX_NAME_LENGTH) {
          add(file, 1, "name-format", `skill name \`${fm.data.name}\` has ${fm.data.name.length} characters (limit ${MAX_NAME_LENGTH})`, `shorten the skill name and folder to ${MAX_NAME_LENGTH} characters or fewer.`);
        }
        if (!NAME_RE.test(fm.data.name)) {
          add(file, 1, "name-format", `skill name \`${fm.data.name}\` must use only lowercase letters, numbers and single hyphens`, "rename the skill and its folder using lowercase letters, numbers and hyphens (for example `my-skill`).");
        }
        if (BUILT_IN_COMMANDS.includes(fm.data.name)) {
          add(file, 1, "name-builtin", `skill name \`${fm.data.name}\` is the same as a built-in command of the agent tool`, `rename the skill and its folder. The built-in commands are: ${BUILT_IN_COMMANDS.join(", ")}.`);
        }
      }
      if (/[<>]/.test(fm.data.description ?? "")) {
        add(file, 1, "description-brackets", "description contains an angle bracket (`<` or `>`)", "remove the angle brackets from the description. Use plain words instead.");
      }
      if ((fm.data.description ?? "").length > MAX_DESCRIPTION_LENGTH) {
        add(file, 1, "description-length", `description has ${fm.data.description.length} characters (limit ${MAX_DESCRIPTION_LENGTH})`, `shorten the description to ${MAX_DESCRIPTION_LENGTH} characters or fewer.`);
      }
      if (s.typed && (fm.data.description ?? "").length > MAX_TYPED_DESCRIPTION_LENGTH) {
        add(file, 1, "typed-description", `description of typed skill \`${folder}\` has ${fm.data.description.length} characters (limit ${MAX_TYPED_DESCRIPTION_LENGTH})`, `write one short line for the user, ${MAX_TYPED_DESCRIPTION_LENGTH} characters or fewer, with no list of triggers.`);
      }
      if (fm.data.name && fm.data.name !== folder) {
        add(file, 1, "name-folder", `frontmatter name \`${fm.data.name}\` does not match folder \`${folder}\``, `set \`name: ${folder}\` in skills/${folder}/SKILL.md, or rename the folder.`);
      }
      // Rule 7: agents/openai.yaml carries the frontmatter to Codex. scripts/openai-yaml.mjs writes it.
      if (fm.data.name && fm.data.description) {
        const yamlFile = join(skillDir, "agents", "openai.yaml");
        const fix = "run `bun run gen:codex`. Do not edit the file by hand.";
        if (!pathExists(yamlFile)) {
          add(yamlFile, 1, "codex-meta", `skill \`${folder}\` has no agents/openai.yaml`, fix);
        } else {
          const have = readFileSync(yamlFile, "utf8");
          const policy = /^\s*allow_implicit_invocation:\s*false\s*$/m.test(have);
          if (s.typed && !policy) {
            add(yamlFile, 1, "codex-meta", `typed skill \`${folder}\` has no \`allow_implicit_invocation: false\`, so Codex can load it without the user`, fix);
          } else if (!s.typed && policy) {
            add(yamlFile, 1, "codex-meta", `agent skill \`${folder}\` has \`allow_implicit_invocation: false\`, so Codex cannot load it by itself`, fix);
          } else if (have !== openaiYaml(fm.data)) {
            add(yamlFile, 1, "codex-meta", `agents/openai.yaml of \`${folder}\` differs from what its frontmatter gives`, fix);
          }
        }
      }
    }

    const bodyStart = fm.error ? 0 : fm.endLine;
    const lines = scanLines(text, bodyStart);

    // Rule 6: text rules.
    if (lines.length > MAX_LINES) {
      add(file, MAX_LINES + 1, "max-lines", `SKILL.md has ${lines.length} lines (limit ${MAX_LINES})`, "move long reference material to a file in `references/` and link to it.");
    }
    for (const l of lines) {
      if (l.t.includes("\u2014") || l.t.includes("\u2013")) {
        add(file, l.n, "dash", `${l.t.includes("\u2014") ? "em" : "en"} dash found`, "use a period, comma, colon or parentheses.");
      }
      if (l.fence) continue;
      const prose = stripInlineCode(l.t).replace(/\]\([^)]*\)/g, "]").replace(/https?:\/\/\S+/g, "").replace(/&#?\w+;/g, "");
      if (prose.includes(";")) {
        add(file, l.n, "semicolon", "semicolon in prose", "split the sentence or use a comma. Semicolons are fine inside code.");
      }
    }

    // Rule 2: pointers exist.
    const seen = new Set();
    const checkPointer = (l, target, kind) => {
      const key = `${l.n}:${target}`;
      if (seen.has(key)) return;
      seen.add(key);
      const prefixed = REPO_PREFIXES.some((p) => target.startsWith(`${p}/`));
      const found = prefixed
        ? pathExists(join(root, target)) || pathExists(join(skillDir, target))
        : pathExists(join(skillDir, target));
      if (!found) {
        add(file, l.n, "pointer", `${kind} \`${target}\` points to a file that does not exist`, `create ${prefixed ? target : `skills/${folder}/${target}`}, fix the path, or remove the pointer.`);
      }
    };
    for (const l of lines) {
      if (l.inFrontmatter) continue;
      if (!l.fence) {
        for (const m of stripInlineCode(l.t).matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
          const href = m[1];
          if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#") || href.startsWith("/")) continue;
          const target = cleanPathToken(href);
          if (target && !PLACEHOLDER.test(target)) checkPointer(l, target, "link");
        }
        for (const span of inlineCodeSpans(l.t)) {
          const bare = span.trim();
          if (/^(?:\.{1,2}\/)?[\w.-]+(?:\/[\w.-]+)*\.(?:md|mjs|json|sh)$/.test(bare) && !PLACEHOLDER.test(bare)) {
            const prefixed = REPO_PREFIXES.some((p) => bare.startsWith(`${p}/`));
            const sibling = bare.startsWith("./") || bare.startsWith("../") || !bare.includes("/") || ROOT_PATH_RE.test(bare);
            if (!prefixed && sibling && !PROJECT_FILES.has(bare)) checkPointer(l, bare, "path");
          }
        }
      }
      const scanText = l.fence ? l.t : inlineCodeSpans(l.t).join("\n");
      for (const m of scanText.matchAll(/(?:^|[\s"'=(])((?:skills|hooks|scripts|templates|tests)\/[^\s"'`)|;&]+)/gm)) {
        if (PLACEHOLDER.test(m[1])) continue;
        const target = cleanPathToken(m[1]);
        if (target && !PLACEHOLDER.test(target)) checkPointer(l, target, "path");
      }
    }
    checkSkillPaths(file, lines, seen, folder);

    // Rule 3: Held by, model names and author artifacts.
    checkHeldBy(file, lines);
    checkModelNames(file, lines, fm.data);
    checkAuthorArtifacts(file, lines);

    // Rule 4: a typed workflow must not run another typed workflow.
    if (s.typed) {
      const others = [...skills.values()].filter((o) => o.typed && o.folder !== folder && !ALLOWED_CHAINS.some(([a, b]) => a === folder && b === o.folder)).map((o) => o.folder);
      for (const l of lines) {
        if (l.inFrontmatter) continue;
        for (const other of others) {
          const esc = other.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const refs = [
            new RegExp(`(^|[\\s\`(])/${esc}(?![\\w/-])`),
            new RegExp(`\`${esc}\`\\s+(?:skill|workflow)`, "i"),
            new RegExp(`(?:skill|workflow)\\s+\`/?${esc}\``, "i"),
          ];
          if (!refs.some((r) => r.test(l.t))) continue;
          const tellsUser = /type\s+`\/[\w-]+`/i.test(l.t) || /next command/i.test(l.t) || /\b(?:tell|ask) the user\b/i.test(l.t) || /\bthe user (?:types|runs|can type)\b/i.test(l.t);
          if (!tellsUser) {
            add(file, l.n, "typed-chain", `typed workflow \`${folder}\` refers to typed workflow \`${other}\` as if the agent can run it`, `tell the user to type \`/${other}\` as the next command instead of running it.`);
          }
        }
      }
    }
  }

  // Rule 2b, rule 3 and reference rules for the other .md files of a skill, in subfolders too.
  // A generated copy (scripts/gen-assets.mjs) is not skill text. Its source is checked where it is.
  const generated = (file) => {
    const rel = relative(root, file).split(sep).join("/");
    return GENERATED_TREES.some((t) => rel === t.to || rel.startsWith(`${t.to}/`)) || GENERATED_FILES.some((f) => rel === f.to);
  };
  for (const folder of folders) {
    const skillDir = join(skillsDir, folder);
    const skillEntry = skills.get(folder);
    for (const e of readdirSync(skillDir, { withFileTypes: true, recursive: true })) {
      const file = join(e.parentPath, e.name);
      if (!e.isFile() || !e.name.endsWith(".md") || file === join(skillDir, "SKILL.md") || generated(file)) continue;
      const relInSkill = relative(skillDir, file).split(sep).join("/");
      if (!relInSkill.includes("/")) {
        add(file, 1, "ref-layout", `reference file \`${relInSkill}\` sits beside SKILL.md, and the Agent Skills layout keeps it in \`${REFS_DIR}/\``, `run \`git mv skills/${folder}/${relInSkill} skills/${folder}/${REFS_DIR}/${relInSkill}\`. Then write \`${REFS_DIR}/${relInSkill}\` in each pointer to it.`);
      }
      if (skillEntry && !skillEntry.text.includes(relInSkill)) {
        add(file, 1, "ref-orphan", `reference file \`${relInSkill}\` is never linked from \`skills/${folder}/SKILL.md\``, `link to \`${relInSkill}\` from \`skills/${folder}/SKILL.md\` or delete the unused file.`);
      }
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch (err) {
        throw new LintError(`cannot read ${file}: ${err.message}`);
      }
      const lines = scanLines(text, 0);
      if (lines.length > REF_CONTENTS_LINE_LIMIT) {
        const hasContents = lines.slice(0, REF_CONTENTS_TOP_LINES).some((l) => !l.fence && REF_CONTENTS_RE.test(l.t.trim()));
        if (!hasContents) {
          add(file, 1, "ref-contents", `reference file has ${lines.length} lines (over ${REF_CONTENTS_LINE_LIMIT}) and no contents list near the top`, "add a `Contents:` list or `## Contents` section in the first 15 lines.");
        }
      }
      checkHeldBy(file, lines);
      checkModelNames(file, lines);
      checkAuthorArtifacts(file, lines);
      const seen = new Set();
      checkSkillPaths(file, lines, seen, folder);
      for (const l of lines) {
        if (l.fence) continue;
        // A reference file names a file of a skill by its path from the skill root, not from its own folder.
        for (const span of inlineCodeSpans(l.t)) {
          const bare = span.trim();
          if (!ROOT_PATH_RE.test(bare) || pathExists(join(skillDir, bare))) continue;
          add(file, l.n, "pointer", `path \`${bare}\` points to a file that does not exist`, `write the path from the skill root, as in \`${REFS_DIR}/<file>\` or \`../<skill>/${REFS_DIR}/<file>\`, or create skills/${folder}/${bare}.`);
        }
        for (const m of stripInlineCode(l.t).matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
          const href = m[1];
          if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#") || href.startsWith("/")) continue;
          const target = cleanPathToken(href);
          if (!target || PLACEHOLDER.test(target)) continue;
          const resolved = resolve(dirname(file), target);
          if (!pathExists(resolved)) {
            add(file, l.n, "pointer", `link \`${target}\` points to a file that does not exist`, `create ${relative(root, resolved)}, fix the path, or remove the link.`);
          }
          if (resolved.startsWith(skillsDir + sep) && resolved.endsWith(".md") && basename(resolved) !== "SKILL.md") {
            add(file, l.n, "ref-chain", `reference file links to another reference file \`${target}\``, "link to reference files from `SKILL.md` only, or name the file in backticks by its path from the skill root, such as `references/OTHER.md`.");
          }
        }
      }
    }
  }

  // Rule 5: router block in skills/start/SKILL.md.
  const start = skills.get("start");
  const startFile = join(skillsDir, "start", "SKILL.md");
  if (!start) {
    add(startFile, 1, "router", "skills/start/SKILL.md does not exist, so the router block cannot be checked", "add the start skill with a `<!-- skills:begin -->` block.");
  } else {
    const lines = start.text.split(/\r?\n/);
    const b = lines.findIndex((l) => l.trim() === "<!-- skills:begin -->");
    const e = lines.findIndex((l) => l.trim() === "<!-- skills:end -->");
    if (b === -1 || e === -1 || e < b) {
      add(startFile, 1, "router", "router block markers `<!-- skills:begin -->` and `<!-- skills:end -->` are missing or out of order", "add both markers around the `name | type | purpose` lines.");
    } else {
      const listed = new Map();
      for (let i = b + 1; i < e; i++) {
        const raw = lines[i].trim();
        if (raw === "") continue;
        const cells = raw.replace(/^[-*]\s+/, "").replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim().replace(/`/g, ""));
        if (cells.length < 3 || !cells[0] || !cells[2]) {
          add(startFile, i + 1, "router", `router line \`${raw}\` is not \`name | type | purpose\``, "write `name | typed-or-agent | purpose`.");
          continue;
        }
        const [name, type] = cells;
        if (listed.has(name)) {
          add(startFile, i + 1, "router", `\`${name}\` is listed twice`, "list each skill once.");
          continue;
        }
        listed.set(name, i + 1);
        const skill = skills.get(name);
        if (!skill) {
          add(startFile, i + 1, "router", `router lists \`${name}\`, but skills/${name}/ does not exist`, `remove the line or add skills/${name}/SKILL.md.`);
          continue;
        }
        const want = skill.typed ? "typed" : "agent";
        if (type !== want) {
          add(startFile, i + 1, "router", `router says \`${name}\` is \`${type}\`, but its frontmatter makes it \`${want}\``, `change the type to \`${want}\` (typed means \`disable-model-invocation: true\`).`);
        }
      }
      for (const folder of folders) {
        if (!listed.has(folder)) {
          add(startFile, b + 1, "router", `skills/${folder}/ is not in the router block`, `add \`${folder} | ${skills.get(folder)?.typed ? "typed" : "agent"} | purpose\` between the markers.`);
        }
      }
    }
    const notBuiltLine = start.text.split(/\r?\n/).findIndex((l) => /^\*\*Not built yet:\*\*/.test(l.trim()));
    if (notBuiltLine !== -1) {
      const raw = start.text.split(/\r?\n/)[notBuiltLine];
      for (const span of inlineCodeSpans(raw)) {
        const name = span.trim().replace(/^\//, "");
        if (skills.has(name)) {
          add(startFile, notBuiltLine + 1, "not-built-yet", `\`${name}\` is listed as "Not built yet" but \`skills/${name}/\` exists`, `remove \`${name}\` from the "Not built yet" line.`);
        }
      }
    }
  }

  // Evals. A file is an eval when its name is `NN-name.md`. Each folder in evals/ is read, also one with no skill.
  const evalsDir = join(root, "evals");
  const isDir = (p) => pathExists(p) && statSync(p).isDirectory();
  const evalFiles = (dir) => (isDir(dir) ? readdirSync(dir).filter((f) => EVAL_FILE_RE.test(f)).sort() : []);
  const readEvals = (folder) =>
    evalFiles(join(evalsDir, folder)).map((name) => {
      const file = join(evalsDir, folder, name);
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch (err) {
        throw new LintError(`cannot read ${file}: ${err.message}. Fix: make the file readable, or remove it.`);
      }
      return { name, file, text, caseKey: evalCase(text) };
    });
  const evalFolders = isDir(evalsDir) ? readdirSync(evalsDir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort() : [];
  const evals = new Map([...new Set([...skills.keys(), ...evalFolders])].map((folder) => [folder, readEvals(folder)]));
  // Rule 8: each skill has at least 3 evals. Two evals with the same prompt and the same setup count as one.
  for (const folder of skills.keys()) {
    const count = new Set(evals.get(folder).map((e, i) => e.caseKey || `\0${i}`)).size;
    if (count < MIN_EVALS) {
      add(join(evalsDir, folder), 1, "evals-min", `skill \`${folder}\` has ${count} eval file(s) with different cases in evals/${folder}/ (at least ${MIN_EVALS})`, `add evals/${folder}/NN-name.md files, each with its own prompt or setup, until the skill has ${MIN_EVALS}.`);
    }
  }
  // Rule 9: each eval file starts with its title line and has the four parts once, in order, with text.
  // No two evals of one folder have the same prompt and the same setup.
  for (const folder of evalFolders) {
    const cases = new Map();
    for (const { name, file, text, caseKey } of evals.get(folder)) {
      const title = `# Eval ${folder}/${name.slice(0, 2)}: `;
      const first = text.split(/\r?\n/, 1)[0];
      if (!first.startsWith(title) || first.slice(title.length).trim() === "") {
        add(file, 1, "eval-title", `the first line is not \`${title}<title>\``, `write \`${title}<title>\` as the first line.`);
      }
      for (const p of evalPartProblems(text)) add(file, p.line, "eval-parts", p.message, p.fix);
      if (caseKey && cases.has(caseKey)) {
        add(file, 1, "eval-duplicate", `the prompt and the setup are the same as in evals/${folder}/${cases.get(caseKey)}`, "change the prompt or the setup to test a different case, or remove one of the two evals.");
      } else if (caseKey) cases.set(caseKey, name);
    }
  }

  problems.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
  return { root, skills: skills.size, noFenceYet, unfenced, problems };
}

export function formatProblem(p) {
  return `${p.path}:${p.line}  ${p.rule}  ${p.message}  Fix: ${p.fix}`;
}

// ---------- CLI ----------

function main(argv) {
  let json = false;
  let root;
  for (const a of argv) {
    if (a === "--json") json = true;
    else if (a.startsWith("-")) {
      console.error(`skill-lint: unknown option ${a}\nUsage: node scripts/skill-lint.mjs [--json] [rootDir]`);
      return 2;
    } else if (root === undefined) root = a;
    else {
      console.error("skill-lint: too many arguments\nUsage: node scripts/skill-lint.mjs [--json] [rootDir]");
      return 2;
    }
  }
  let result;
  try {
    result = lint(root);
  } catch (e) {
    if (e instanceof LintError) {
      console.error(`skill-lint: ${e.message}`);
      return 2;
    }
    console.error(`skill-lint: ${e.message}`);
    return 2;
  }
  if (json) {
    console.log(JSON.stringify({ ok: result.problems.length === 0, skills: result.skills, noFenceYet: result.noFenceYet, problems: result.problems }, null, 2));
  } else {
    for (const p of result.problems) console.log(formatProblem(p));
    console.log(`${result.skills} skill(s) checked, ${result.problems.length} problem(s), ${result.noFenceYet} "No fence yet" rule(s).`);
  }
  return result.problems.length === 0 ? 0 : 1;
}

// Compare real paths so a run through a symlink still counts as a direct run.
if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
