import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILT_IN_COMMANDS, lint, parseFrontmatter } from "../../scripts/skill-lint.mjs";
import { openaiYaml } from "../../scripts/openai-yaml.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "skill-lint.mjs");

function skillText({ name, description = "Does a thing.", typed = false, body = "" }) {
  return [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    ...(typed ? ["disable-model-invocation: true"] : []),
    "---",
    "",
    `# ${name}`,
    "",
    body,
    "",
  ].join("\n");
}

/**
 * One eval file with the four parts. `parts` can drop or reorder them. Each call writes a new prompt, so no two evals are the same case.
 * The title has no folder and number. fixture() writes them for each eval that starts with EVAL_TITLE.
 */
const EVAL_TITLE = "# Eval: a case";
let evalCount = 0;
function evalText(parts = ["Prompt", "Setup", "Expected behaviors", "Failure looks like"]) {
  const n = ++evalCount;
  return [EVAL_TITLE, "", ...parts.flatMap((p) => [`## ${p}`, "", /prompt/i.test(p) ? `Prompt ${n}.` : "Text.", ""])].join("\n");
}

const ROUTER = (rows) => ["<!-- skills:begin -->", ...rows, "<!-- skills:end -->"].join("\n");

/** Build a clean fixture, apply overrides, return the root dir. Callers rm it via cleanup. */
function fixture(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "skill-lint-"));
  const files = {
    "scripts/check.mjs": "// check\n",
    "hooks/guard.mjs": "// guard\n",
    "skills/start/SKILL.md": skillText({
      name: "start",
      typed: true,
      body: `A rule. Held by: scripts/check.mjs\n\n${ROUTER(["start | typed | Sort a task", "deliver | typed | Ship it", "helper | agent | Help out"])}`,
    }),
    "skills/deliver/SKILL.md": skillText({ name: "deliver", typed: true, body: "Ship the change. No fence yet" }),
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Help. No fence yet" }),
    ...overrides,
  };
  // Each skill gets 3 evals, unless the test names a file in its evals folder (null leaves that file out).
  for (const rel of Object.keys({ ...files })) {
    const m = rel.match(/^skills\/([^/]+)\/SKILL\.md$/);
    if (!m || files[rel] === null || Object.keys(files).some((k) => k.startsWith(`evals/${m[1]}/`))) continue;
    for (const n of ["01", "02", "03"]) files[`evals/${m[1]}/${n}-case.md`] = evalText();
  }
  // Each skill gets its generated agents/openai.yaml, unless the test names that file (null leaves it out).
  for (const [rel, content] of Object.entries({ ...files })) {
    const m = rel.match(/^skills\/([^/]+)\/SKILL\.md$/);
    const yamlRel = m && `skills/${m[1]}/agents/openai.yaml`;
    if (!m || content === null || Object.hasOwn(files, yamlRel)) continue;
    const fm = parseFrontmatter(content);
    if (!fm.error && fm.data.name && fm.data.description) files[yamlRel] = openaiYaml(fm.data);
  }
  for (const [rel, raw] of Object.entries(files)) {
    if (raw === null) continue;
    const ev = rel.match(/^evals\/([^/]+)\/(\d\d)-[^/]+\.md$/);
    const content = ev && raw.startsWith(`${EVAL_TITLE}\n`) ? raw.replace(EVAL_TITLE, `# Eval ${ev[1]}/${ev[2]}: a case`) : raw;
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return root;
}

function run(overrides) {
  const root = fixture(overrides);
  try {
    return lint(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const rules = (result, rule) => result.problems.filter((p) => p.rule === rule);

test("clean fixture has no problems and counts No fence yet", () => {
  const r = run();
  assert.deepEqual(r.problems, []);
  assert.equal(r.skills, 3);
  assert.equal(r.noFenceYet, 2);
});

// ---- rule 1: frontmatter ----

test("frontmatter: missing description fails", () => {
  const r = run({ "skills/helper/SKILL.md": "---\nname: helper\n---\n# h\n" });
  const hits = rules(r, "frontmatter");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /description/);
});

test("frontmatter: unparseable value fails clearly", () => {
  const r = run({ "skills/helper/SKILL.md": "---\nname: helper\ndescription: ok\ntags:\n  - a\n---\n# h\n" });
  const hits = rules(r, "frontmatter");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /cannot parse/);
  assert.equal(hits[0].line, 5);
});

test("frontmatter: unquoted colon and quoted colon", () => {
  assert.match(parseFrontmatter("---\nname: a\ndescription: Do this: now\n---\n").error.message, /unquoted/);
  assert.equal(parseFrontmatter('---\nname: a\ndescription: "Do this: now"\n---\n').data.description, "Do this: now");
});

test("frontmatter: no frontmatter block fails", () => {
  const r = run({ "skills/helper/SKILL.md": "# no frontmatter\n" });
  assert.equal(rules(r, "frontmatter").length, 1);
});

test("name must equal folder", () => {
  const r = run({ "skills/helper/SKILL.md": skillText({ name: "other-name", body: "x" }) });
  const hits = rules(r, "name-folder");
  assert.equal(hits.length, 1);
  assert.match(hits[0].fix, /name: helper/);
});

// ---- rule 2: pointers ----

test("pointers: existing links and paths pass, project files and placeholders are ignored", () => {
  const r = run({
    "skills/helper/REFERENCE.md": "ref\n",
    "skills/helper/SKILL.md": skillText({
      name: "helper",
      body: [
        "See [the reference](REFERENCE.md) and `REFERENCE.md` and `scripts/check.mjs` and `hooks/guard.mjs`.",
        "Read `AGENTS.md` and `GLOSSARY.md` and `docs/adr/0001-x.md` in the project.",
        "Template names like `skills/<name>/SKILL.md` and `tests/hooks/*.test.mjs` are patterns.",
        "[web](https://example.com/x.md) and [anchor](#top).",
        "```",
        "node scripts/check.mjs",
        "```",
      ].join("\n"),
    }),
  });
  assert.deepEqual(rules(r, "pointer"), []);
});

test("pointers: GLOSSARY-MAP.md is a project-root file and is not reported, a missing repo file still is", () => {
  const ok = run({
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "If `GLOSSARY-MAP.md` exists at the root, read it." }),
  });
  assert.deepEqual(rules(ok, "pointer"), []);
  const bad = run({
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "If `GLOSSARY-MAP.md` exists, read it. Also see `OTHER-MAP.md`." }),
  });
  assert.equal(rules(bad, "pointer").length, 1);
});

test("pointers: missing link, missing backticked repo path, missing sibling fail", () => {
  const r = run({
    "skills/helper/SKILL.md": skillText({
      name: "helper",
      body: ["See [ref](MISSING.md).", "Run `scripts/nope.mjs`.", "Also `NOTES.md` here.", "```", "node hooks/gone.mjs", "```"].join("\n"),
    }),
  });
  const hits = rules(r, "pointer");
  assert.equal(hits.length, 4);
  assert.deepEqual(hits.map((h) => h.message.match(/`([^`]+)`/)[1]).sort(), ["MISSING.md", "NOTES.md", "hooks/gone.mjs", "scripts/nope.mjs"]);
});

// ---- rule 3: Held by ----

test("held-by: existing path passes", () => {
  assert.deepEqual(rules(run(), "held-by"), []);
});

test("held-by: missing path fails", () => {
  const r = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "Rule. Held by: tests/hooks/none.test.mjs" }) });
  const hits = rules(r, "held-by");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /does not exist/);
});

test("held-by: a path from the skill folder fails, only the path from the repo root passes", () => {
  const r = run({
    "skills/helper/scripts/help.mjs": "// help\n",
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Rule. Held by: scripts/help.mjs\n\nRule. Held by: skills/helper/scripts/help.mjs" }),
  });
  const hits = rules(r, "held-by");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /`Held by: scripts\/help\.mjs` names a path that does not exist/);
});

test("held-by: a reference file beside SKILL.md is checked and counted too", () => {
  const r = run({ "skills/helper/NOTES.md": "# Notes\n\n- Rule. Held by: tests/hooks/none.test.mjs\n- Rule. Held by: scripts/check.mjs\n- Rule. No fence yet\n" });
  const hits = rules(r, "held-by");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, "skills/helper/NOTES.md");
  assert.equal(hits[0].line, 3);
  assert.equal(r.noFenceYet, 3);
});

test("held-by: a reference file in a subfolder of the skill is checked and counted too", () => {
  const r = run({ "skills/helper/tracker/github.md": "# GitHub\n\n- Rule. Held by: tests/hooks/none.test.mjs\n- Rule. No fence yet\n\nSee [the skill](../SKILL.md).\n" });
  const hits = rules(r, "held-by");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, "skills/helper/tracker/github.md");
  assert.equal(r.noFenceYet, 3);
  assert.deepEqual(rules(r, "pointer"), []);
});

test("held-by: an example in inline code is not a rule", () => {
  const r = run({
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "End each rule with `Held by: <path>`." }),
  });
  assert.deepEqual(rules(r, "held-by"), []);
  const real = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "Rule. Held by: `tests/hooks/none.test.mjs`" }) });
  assert.equal(rules(real, "held-by").length, 1);
});

test("held-by: `planned:` target is an error, `No fence yet (planned: ...)` is allowed and counted", () => {
  const bad = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "Rule. Held by: planned: tests/x.test.mjs" }) });
  assert.equal(rules(bad, "held-by-planned").length, 1);
  const good = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "Rule. No fence yet (planned: tests/x.test.mjs)" }) });
  assert.deepEqual(rules(good, "held-by-planned"), []);
  assert.deepEqual(rules(good, "held-by"), []);
  assert.equal(good.noFenceYet, 2);
});

test("held-by: `Held by: No fence yet` passes and is counted", () => {
  const r = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "Rule. Held by: No fence yet" }) });
  assert.deepEqual(rules(r, "held-by"), []);
  assert.equal(r.noFenceYet, 2);
});

// ---- rule 4: typed chain ----

test("typed-chain: typed workflow that tells the agent to run another typed workflow fails", () => {
  const r = run({ "skills/start/SKILL.md": startWith("Then run /deliver to finish.\nOr load the `deliver` skill.") });
  const hits = rules(r, "typed-chain");
  assert.equal(hits.length, 2);
  assert.match(hits[0].fix, /\/deliver/);
});

test("typed-chain: lines that tell the USER to type it are allowed", () => {
  const r = run({ "skills/start/SKILL.md": startWith("Tell the user: type `/deliver` when ready.\nThe next command is /deliver.") });
  assert.deepEqual(rules(r, "typed-chain"), []);
});

test("typed-chain: an agent skill may mention a typed skill, and paths are not references", () => {
  const helper = skillText({ name: "helper", body: "Suggest /deliver at the end. No fence yet" });
  const start = startWith("See skills/deliver/SKILL.md for details.");
  const r = run({ "skills/helper/SKILL.md": helper, "skills/start/SKILL.md": start });
  assert.deepEqual(rules(r, "typed-chain"), []);
});

test("typed-chain: only the listed chains can go on to a typed skill", () => {
  const typed = (name, body) => skillText({ name, typed: true, body: `${body} No fence yet` });
  const start = startWith("").replace("deliver | typed | Ship it", ["deliver | typed | Ship it", "spec | typed | Spec", "tickets | typed | Tickets", "build | typed | Build"].join("\n"));
  const r = run({
    "skills/start/SKILL.md": start,
    "skills/spec/SKILL.md": typed("spec", "Then run /tickets. Then run /build all."),
    "skills/tickets/SKILL.md": typed("tickets", "Then run /build all. Then run /spec again."),
    "skills/build/SKILL.md": typed("build", "Then run /tickets."),
  });
  const hits = rules(r, "typed-chain").map((p) => `${p.path.split("/")[1]} -> ${p.message.match(/typed workflow `(\w+)` as if/)[1]}`);
  assert.deepEqual(hits.sort(), ["build -> tickets", "tickets -> spec"]);
});

function startWith(extra) {
  return skillText({
    name: "start",
    typed: true,
    body: `${extra}\n\n${ROUTER(["start | typed | Sort a task", "deliver | typed | Ship it", "helper | agent | Help out"])}`,
  });
}

// ---- rule 5: router ----

test("router: wrong type, missing folder entry and unknown entry each fail", () => {
  const r = run({
    "skills/start/SKILL.md": skillText({
      name: "start",
      typed: true,
      body: ROUTER(["start | typed | Sort", "deliver | agent | Ship it", "ghost | agent | Not there"]),
    }),
  });
  const msgs = rules(r, "router").map((p) => p.message);
  assert.equal(msgs.length, 3);
  assert.ok(msgs.some((m) => /deliver.*agent.*typed/.test(m)));
  assert.ok(msgs.some((m) => /ghost/.test(m)));
  assert.ok(msgs.some((m) => /skills\/helper\/ is not in the router/.test(m)));
});

test("router: missing markers and malformed line fail", () => {
  const none = run({ "skills/start/SKILL.md": skillText({ name: "start", typed: true, body: "no block" }) });
  assert.equal(rules(none, "router").length, 1);
  const bad = run({
    "skills/start/SKILL.md": skillText({
      name: "start",
      typed: true,
      body: ROUTER(["start | typed | Sort", "deliver | typed | Ship", "helper | agent | Help", "just a sentence"]),
    }),
  });
  assert.equal(rules(bad, "router").length, 1);
  assert.match(rules(bad, "router")[0].message, /name \| type \| purpose/);
});

test("router: missing start skill fails", () => {
  const r = run({ "skills/start/SKILL.md": null });
  assert.equal(rules(r, "router").length, 1);
});

// ---- rule 6: text rules ----

test("text: em dash and en dash fail", () => {
  const r = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "One — two.\nRange 1–5." }) });
  const hits = rules(r, "dash");
  assert.equal(hits.length, 2);
  assert.match(hits[0].message, /em/);
  assert.match(hits[1].message, /en/);
});

test("text: semicolon in prose fails, in inline code or code block passes", () => {
  const bad = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "First; second." }) });
  assert.equal(rules(bad, "semicolon").length, 1);
  const ok = run({
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Use `a; b` here.\n```js\nconst a = 1; const b = 2;\n```\nEntity &amp; fine." }),
  });
  assert.deepEqual(rules(ok, "semicolon"), []);
});

test("text: 150 lines pass, 151 fail", () => {
  const sized = (total) => {
    for (let n = 0; n < 400; n++) {
      const t = skillText({ name: "helper", body: Array.from({ length: n }, (_, i) => `line ${i}`).join("\n") });
      if (t.replace(/\n$/, "").split("\n").length === total) return t;
    }
    throw new Error("cannot size fixture");
  };
  assert.deepEqual(rules(run({ "skills/helper/SKILL.md": sized(150) }), "max-lines"), []);
  assert.equal(rules(run({ "skills/helper/SKILL.md": sized(151) }), "max-lines").length, 1);
});

// ---- rule 7: agents/openai.yaml for Codex ----

const POLICY = "policy:\n  allow_implicit_invocation: false\n";

test("codex-meta: a skill with no agents/openai.yaml fails", () => {
  const hits = rules(run({ "skills/helper/agents/openai.yaml": null }), "codex-meta");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, "skills/helper/agents/openai.yaml");
  assert.match(hits[0].message, /has no agents\/openai\.yaml/);
  assert.match(hits[0].fix, /bun run gen:codex/);
});

test("codex-meta: a file that drifted from the frontmatter fails", () => {
  const good = openaiYaml(parseFrontmatter(skillText({ name: "helper" })).data);
  const drifted = good.replace(/short_description: ".*"/, 'short_description: "Edited by hand"');
  assert.notEqual(drifted, good);
  const hits = rules(run({ "skills/helper/agents/openai.yaml": drifted }), "codex-meta");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /differs from what its frontmatter gives/);
});

test("codex-meta: a typed skill without the policy line fails", () => {
  const typed = openaiYaml(parseFrontmatter(skillText({ name: "deliver", typed: true })).data);
  assert.ok(typed.endsWith(POLICY));
  const hits = rules(run({ "skills/deliver/agents/openai.yaml": typed.replace(POLICY, "") }), "codex-meta");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /typed skill `deliver` has no `allow_implicit_invocation: false`/);
});

test("codex-meta: an agent skill with the policy line fails", () => {
  const agent = openaiYaml(parseFrontmatter(skillText({ name: "helper" })).data);
  assert.ok(!agent.includes("allow_implicit_invocation"));
  const hits = rules(run({ "skills/helper/agents/openai.yaml": agent + POLICY }), "codex-meta");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /agent skill `helper` has `allow_implicit_invocation: false`/);
});

test("codex-meta: the files in this repo match their frontmatter", () => {
  const r = lint(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
  assert.deepEqual(rules(r, "codex-meta"), []);
});

// ---- CLI ----

function cli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

test("cli: exit 0 on a clean fixture, 1 with one formatted line per problem, --json is machine readable", () => {
  const clean = fixture();
  const dirty = fixture({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "Bad — dash.\nBad; semicolon." }) });
  try {
    const ok = cli([clean]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);

    const bad = cli([dirty]);
    assert.equal(bad.status, 1);
    const lines = bad.stdout.split("\n").filter((l) => /^skills\//.test(l));
    assert.equal(lines.length, 2);
    for (const l of lines) assert.match(l, /^skills\/helper\/SKILL\.md:\d+ {2}[a-z-]+ {2}.+ {2}Fix: .+/);

    const js = cli(["--json", dirty]);
    assert.equal(js.status, 1);
    const parsed = JSON.parse(js.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.problems.length, 2);
    assert.equal(typeof parsed.noFenceYet, "number");
    assert.deepEqual(Object.keys(parsed.problems[0]).sort(), ["fix", "line", "message", "path", "rule"]);

    const cleanJson = JSON.parse(cli(["--json", clean]).stdout);
    assert.equal(cleanJson.ok, true);
    assert.equal(cleanJson.noFenceYet, 2);
  } finally {
    rmSync(clean, { recursive: true, force: true });
    rmSync(dirty, { recursive: true, force: true });
  }
});

test("cli: exit 2 on a missing skills dir, unknown flag and extra arguments", () => {
  const empty = mkdtempSync(join(tmpdir(), "skill-lint-empty-"));
  try {
    assert.equal(cli([empty]).status, 2);
    assert.equal(cli(["--nope"]).status, 2);
    assert.equal(cli([empty, empty]).status, 2);
    assert.match(cli([empty]).stderr, /no skills\/ directory/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("pointers: a broken link in a file beside SKILL.md fails, links in code fences and URLs pass", () => {
  const bad = run({ "skills/helper/REFERENCE.md": "See [gone](GONE.md) and [web](https://example.com/a.md).\n" });
  const hits = rules(bad, "pointer");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, "skills/helper/REFERENCE.md");
  assert.equal(hits[0].line, 1);
  const ok = run({
    "skills/helper/REFERENCE.md": ["See [the skill](SKILL.md).", "```md", "- [example](./src/none/GLOSSARY.md)", "```", ""].join("\n"),
  });
  assert.deepEqual(rules(ok, "pointer"), []);
  assert.deepEqual(rules(ok, "ref-chain"), []);
});

test("cli: run through a symlink still lints (exit 1 on a known problem)", () => {
  const dirty = fixture({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "First; second." }) });
  const links = mkdtempSync(join(tmpdir(), "skill-lint-link-"));
  try {
    const link = join(links, "lint.mjs");
    symlinkSync(SCRIPT, link);
    // Spawn `node`, not process.execPath under `bun test`, because Bun resolves a symlink in
    // argv[1] by itself, so a script that lost its realpathSync call would still pass under Bun.
    const nodeBin = process.versions.bun ? "node" : process.execPath;
    const r = spawnSync(nodeBin, [link, dirty], { encoding: "utf8" });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /semicolon/);
  } finally {
    rmSync(dirty, { recursive: true, force: true });
    rmSync(links, { recursive: true, force: true });
  }
});

// ---- built-in names and angle brackets ----

test("name: every built-in command name is flagged, and a near name is not", () => {
  for (const name of BUILT_IN_COMMANDS) {
    const r = run({ [`skills/${name}/SKILL.md`]: skillText({ name, body: "x. No fence yet" }) });
    assert.equal(rules(r, "name-builtin").length, 1, name);
  }
  assert.equal(BUILT_IN_COMMANDS.length, 12);
  const ok = run({ "skills/reviewer/SKILL.md": skillText({ name: "reviewer", body: "x. No fence yet" }) });
  assert.equal(rules(ok, "name-builtin").length, 0);
});

test("description: an angle bracket is an error", () => {
  for (const d of ["Use for <thing> tasks.", "Use when a > b.", "Use when a < b."]) {
    const r = run({ "skills/helper/SKILL.md": skillText({ name: "helper", description: `"${d}"`, body: "Help. No fence yet" }) });
    assert.equal(rules(r, "description-brackets").length, 1, d);
  }
  const ok = run({ "skills/helper/SKILL.md": skillText({ name: "helper", description: "Plain words only.", body: "Help. No fence yet" }) });
  assert.equal(rules(ok, "description-brackets").length, 0);
});

// ---- skill paths: from the skill root, never .claude/skills, and .agents/skills only for a folder check ----

test("script-path: a .claude/skills path anywhere in a skill fails, with the path from the skill root as the fix", () => {
  const r = run({
    "skills/helper/scripts/ok.mjs": "// ok\n",
    "skills/helper/SKILL.md": skillText({
      name: "helper",
      body: [
        "Run `node .claude/skills/helper/scripts/ok.mjs` from root.",
        "Claude Code reads .claude/skills/land/SKILL.md in prose too.",
        "```bash",
        "node .claude/skills/land/scripts/land-check.mjs --flag",
        "```",
        "Placeholder `.claude/skills/<name>/SKILL.md` fails too. No fence yet",
      ].join("\n"),
    }),
    "skills/helper/REFERENCE.md": "# Reference\n\nThe links live in `.claude/skills/`.\n",
  });
  const hits = rules(r, "script-path");
  assert.deepEqual(
    hits.map((h) => [h.path, h.line, h.message.match(/`([^`]+)`/)[1], h.fix]),
    [
      ["skills/helper/REFERENCE.md", 3, ".claude/skills/", "write `.agents/skills/` for the folder of the installed skills."],
      ["skills/helper/SKILL.md", 8, ".claude/skills/helper/scripts/ok.mjs", "write `scripts/ok.mjs` in place of `.claude/skills/helper/scripts/ok.mjs`."],
      ["skills/helper/SKILL.md", 9, ".claude/skills/land/SKILL.md", "write `../land/SKILL.md` in place of `.claude/skills/land/SKILL.md`."],
      ["skills/helper/SKILL.md", 11, ".claude/skills/land/scripts/land-check.mjs", "write `../land/scripts/land-check.mjs` in place of `.claude/skills/land/scripts/land-check.mjs`."],
      ["skills/helper/SKILL.md", 13, ".claude/skills/<name>/SKILL.md", "write `../<name>/SKILL.md` in place of `.claude/skills/<name>/SKILL.md`."],
    ],
  );
  for (const h of hits) assert.match(h.message, /a link that only Claude Code makes/);
  // Other .claude paths are project files, not skill paths.
  const ok = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "Edit `.claude/settings.json` and `.claude/hooks/guard-git.mjs`. Read `.claude/skills-notes.md`. No fence yet" }) });
  assert.deepEqual(rules(ok, "script-path"), []);
});

test("script-path: a .agents/skills path is allowed only for a folder check and for the install command", () => {
  const ok = run({
    "skills/setup/scripts/init.mjs": "// init\n",
    "skills/helper/SKILL.md": skillText({
      name: "helper",
      body: [
        "If `.agents/skills/deliver/` exists, go on. If `.agents/skills/start` exists, read it.",
        "Install with `node .agents/skills/setup/scripts/init.mjs --update .`.",
        "Each skill sits in `.agents/skills/<name>/`. No fence yet",
      ].join("\n"),
    }),
  });
  assert.deepEqual(rules(ok, "script-path"), []);
  assert.deepEqual(rules(ok, "pointer"), []);

  const bad = run({
    "skills/helper/scripts/ok.mjs": "// ok\n",
    "skills/deliver/scripts/ship.mjs": "// ship\n",
    "skills/helper/SKILL.md": skillText({
      name: "helper",
      body: [
        "Run `node .agents/skills/helper/scripts/ok.mjs --json`.",
        "```bash",
        "node .agents/skills/deliver/scripts/ship.mjs",
        "```",
        "Read `.agents/skills/deliver/RULES.md` and `.agents/skills/<name>/SKILL.md`. No fence yet",
      ].join("\n"),
    }),
    "skills/helper/REFERENCE.md": "# Reference\n\nRun `node .agents/skills/helper/scripts/ok.mjs`.\n",
  });
  assert.deepEqual(
    rules(bad, "script-path").map((h) => [h.path, h.line, h.fix]),
    [
      ["skills/helper/REFERENCE.md", 3, "run it as `node scripts/ok.mjs`. Only the install command `node .agents/skills/setup/scripts/init.mjs` uses the project path."],
      ["skills/helper/SKILL.md", 8, "run it as `node scripts/ok.mjs`. Only the install command `node .agents/skills/setup/scripts/init.mjs` uses the project path."],
      ["skills/helper/SKILL.md", 10, "run it as `node ../deliver/scripts/ship.mjs`. Only the install command `node .agents/skills/setup/scripts/init.mjs` uses the project path."],
      ["skills/helper/SKILL.md", 12, "write `../deliver/RULES.md` in place of `.agents/skills/deliver/RULES.md`."],
      ["skills/helper/SKILL.md", 12, "write the path from the root of the skill: `scripts/<file>`, or `../<skill>/<file>` for a file of another skill."],
    ],
  );

  const missing = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "If `.agents/skills/nope/` exists, go on. Run `node .agents/skills/setup/scripts/init.mjs`. No fence yet" }) });
  assert.deepEqual(rules(missing, "pointer").map((h) => h.message), [
    "path `.agents/skills/nope/` points to a file that does not exist",
    "path `.agents/skills/setup/scripts/init.mjs` points to a file that does not exist",
  ]);
});

test("script-path: a run of a script of the same skill or of another skill is named from the skill root and must exist", () => {
  const files = {
    "skills/helper/scripts/ok.mjs": "// ok\n",
    "skills/deliver/scripts/ship.mjs": "// ship\n",
  };
  const ok = run({
    ...files,
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Run `node scripts/ok.mjs --json` and `node ../deliver/scripts/ship.mjs`. No fence yet\n\n```sh\nnode ./scripts/ok.mjs\n```" }),
    "skills/helper/sub/DEEP.md": "# Deep\n\nRun `node scripts/ok.mjs` from the skill root.\n",
  });
  assert.deepEqual(rules(ok, "script-path"), []);
  const bad = run({
    ...files,
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Run `node scripts/missing.mjs` and `node ../deliver/scripts/gone.mjs` and `node ../nope/scripts/x.mjs`. No fence yet" }),
  });
  assert.deepEqual(
    rules(bad, "script-path").map((h) => [h.message, h.fix]),
    [
      ["the skill runs `scripts/missing.mjs`, which is not in the folder of the skill `helper`", "create skills/helper/scripts/missing.mjs, or fix the path."],
      ["the skill runs `../deliver/scripts/gone.mjs`, which is not in the folder of the skill `deliver`", "create skills/deliver/scripts/gone.mjs, or fix the path."],
      ["the skill runs `../nope/scripts/x.mjs`, which is not in the folder of the skill `nope`", "create skills/nope/scripts/x.mjs, or fix the path."],
    ],
  );
});

test("generated copies: the setup skill copies of hooks/ and templates/ are not skill text", () => {
  const leftover = [
    "# Copy",
    "",
    "A rule. Held by: .claude/hooks/none.mjs",
    "A rule. No fence yet",
    "Ask sonnet. Copied from rat-stack.",
    "Run `node .claude/skills/land/scripts/land-check.mjs` and `node scripts/install.mjs`. See [x](missing.md).",
    "",
  ].join("\n");
  const r = run({
    "skills/setup/SKILL.md": skillText({ name: "setup", typed: true, body: "Set up. No fence yet" }),
    "skills/setup/scripts/init.mjs": "// copy of scripts/install.mjs\n",
    "skills/setup/assets/templates/AGENTS.md": leftover,
    "skills/setup/assets/hooks/NOTES.md": leftover,
  });
  assert.deepEqual(r.problems.filter((p) => p.path.startsWith("skills/setup/assets/")), []);
  assert.equal(r.noFenceYet, 3, "the copies add no No fence yet rule");
  // A file of a skill that is not a generated copy is still read, also under assets/.
  const own = run({
    "skills/setup/SKILL.md": skillText({ name: "setup", typed: true, body: "Set up. No fence yet" }),
    "skills/helper/assets/templates/AGENTS.md": leftover,
    "skills/setup/assets/own.md": leftover,
  });
  for (const path of ["skills/helper/assets/templates/AGENTS.md", "skills/setup/assets/own.md"]) {
    const found = new Set(own.problems.filter((p) => p.path === path).map((p) => p.rule));
    for (const rule of ["ref-orphan", "held-by", "model-name", "author-artifact", "script-path", "pointer"]) assert.ok(found.has(rule), `${path}: ${rule}`);
  }
});

// ---- frontmatter and reference file rules ----

test("name-format: 64 lowercase letters, numbers and hyphens pass, over 64 or invalid characters fail", () => {
  const ok64 = "a".repeat(64);
  const bad65 = "a".repeat(65);
  assert.deepEqual(rules(run({ [`skills/${ok64}/SKILL.md`]: skillText({ name: ok64, body: "x" }) }), "name-format"), []);
  assert.equal(rules(run({ [`skills/${bad65}/SKILL.md`]: skillText({ name: bad65, body: "x" }) }), "name-format").length, 1);

  for (const good of ["a", "skill-2", "my-long-skill-99"]) {
    assert.deepEqual(rules(run({ [`skills/${good}/SKILL.md`]: skillText({ name: good, body: "x" }) }), "name-format"), [], good);
  }
  for (const bad of ["Helper", "my_skill", "-leading", "trailing-", "double--dash"]) {
    const r = run({ [`skills/${bad}/SKILL.md`]: skillText({ name: bad, body: "x" }) });
    assert.equal(rules(r, "name-format").length, 1, bad);
  }
});

test("description-length: 1024 characters pass, 1025 fail", () => {
  const d510 = "a".repeat(510);
  const d1024 = "a".repeat(1024);
  const d1025 = "a".repeat(1025);
  assert.deepEqual(rules(run({ "skills/helper/SKILL.md": skillText({ name: "helper", description: d510, body: "x" }) }), "description-length"), []);
  assert.deepEqual(rules(run({ "skills/helper/SKILL.md": skillText({ name: "helper", description: d1024, body: "x" }) }), "description-length"), []);
  const hits = rules(run({ "skills/helper/SKILL.md": skillText({ name: "helper", description: d1025, body: "x" }) }), "description-length");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /1025/);
});

test("ref-contents: reference files over 100 lines need a contents list in the first 15 lines", () => {
  const pad = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

  // 100 lines without Contents passes.
  assert.deepEqual(rules(run({ "skills/helper/REF.md": pad(100) }), "ref-contents"), []);

  // 101 lines without Contents fails.
  const noContents = rules(run({ "skills/helper/REF.md": pad(101) }), "ref-contents");
  assert.equal(noContents.length, 1);
  assert.equal(noContents[0].path, "skills/helper/REF.md");

  // 101 lines with `Contents:` on line 5 passes.
  assert.deepEqual(rules(run({ "skills/helper/REF.md": "# Title\n\nIntro.\n\nContents: One. Two.\n\n" + pad(95) }), "ref-contents"), []);

  // 101 lines with `## Contents` on line 15 passes.
  assert.deepEqual(rules(run({ "skills/helper/REF.md": pad(14) + "## Contents\n" + pad(86) }), "ref-contents"), []);

  // 101 lines with `Contents:` on line 16 fails.
  assert.equal(rules(run({ "skills/helper/REF.md": pad(15) + "Contents: Late.\n" + pad(85) }), "ref-contents").length, 1);
});

test("ref-chain: reference files cannot link to other reference files, backlinks to SKILL.md and backticks pass", () => {
  const bad = run({
    "skills/helper/OTHER.md": "# Other\n",
    "skills/helper/sub/DETAIL.md": "# Detail\n",
    "skills/deliver/REF.md": "# Deliver ref\n",
    "skills/helper/REF.md": [
      "# Ref",
      "",
      "See [other](OTHER.md).",
      "See [detail](sub/DETAIL.md).",
      "See [deliver ref](../deliver/REF.md).",
      "",
    ].join("\n"),
  });
  const hits = rules(bad, "ref-chain");
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map((h) => h.line), [3, 4, 5]);

  const ok = run({
    "skills/helper/OTHER.md": "# Other\n",
    "skills/helper/REF.md": [
      "# Ref",
      "",
      "Back to [SKILL.md](SKILL.md) and [steps](SKILL.md#steps) and [deliver](../deliver/SKILL.md).",
      "Plain backticks `OTHER.md` are allowed.",
      "```md",
      "Example [other](OTHER.md) inside code fence is allowed.",
      "```",
      "",
    ].join("\n"),
    "skills/helper/sub/NESTED.md": "# Nested\n\nSee [the skill](../SKILL.md).\n",
  });
  assert.deepEqual(rules(ok, "ref-chain"), []);
  assert.deepEqual(rules(ok, "pointer"), []);

  // Traversal out of skills/ via .agents/skills/../ is refused.
  const trav = run({
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Run `node .agents/skills/../scripts/skill-lint.mjs`.\n" }),
  });
  assert.equal(rules(trav, "pointer").length, 1);
  assert.match(rules(trav, "pointer")[0].message, /\.\./);
});

test("ref-layout: a .md file beside SKILL.md fails, a file in references/ or another subfolder passes", () => {
  const bad = run({
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Read [NOTES.md](NOTES.md)." }),
    "skills/helper/NOTES.md": "# Notes\n",
  });
  const hits = rules(bad, "ref-layout");
  assert.deepEqual(hits.map((h) => [h.path, h.line]), [["skills/helper/NOTES.md", 1]]);
  assert.match(hits[0].fix, /git mv skills\/helper\/NOTES\.md skills\/helper\/references\/NOTES\.md/);
  assert.match(hits[0].fix, /`references\/NOTES\.md`/);

  const ok = run({
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Read [NOTES.md](references/NOTES.md) and `references/MORE.md` and `tracker/local.md`." }),
    "skills/helper/references/NOTES.md": "# Notes\n\nSee [the skill](../SKILL.md) and `references/MORE.md`.\n",
    "skills/helper/references/MORE.md": "# More\n",
    "skills/helper/tracker/local.md": "# Local\n",
  });
  assert.deepEqual(rules(ok, "ref-layout"), []);
  assert.deepEqual(rules(ok, "pointer"), []);
  assert.deepEqual(rules(ok, "ref-orphan"), []);
});

test("pointers: a path from the skill root in backticks must exist, in SKILL.md and in a reference file", () => {
  const bad = run({
    "skills/helper/SKILL.md": skillText({ name: "helper", body: "Read [NOTES.md](references/NOTES.md) and `references/GONE.md`." }),
    "skills/helper/references/NOTES.md": "# Notes\n\nSee `references/LOST.md` and `../deliver/references/RULES.md`.\n",
  });
  const hits = rules(bad, "pointer");
  assert.deepEqual(hits.map((h) => [h.path, h.message.match(/`([^`]+)`/)[1]]).sort(), [
    ["skills/helper/SKILL.md", "references/GONE.md"],
    ["skills/helper/references/NOTES.md", "../deliver/references/RULES.md"],
    ["skills/helper/references/NOTES.md", "references/LOST.md"],
  ]);
  const fix = hits.find((h) => h.path.endsWith("NOTES.md")).fix;
  assert.match(fix, /path from the skill root/);
});

test("prose invariants: author leftovers, orphan ref files, and not-built-yet clash", () => {
  const bad = run({
    "skills/helper/SKILL.md": skillText({
      name: "helper",
      body: "Copied from rat-stack setup. No fence yet",
    }),
    "skills/helper/ORPHAN.md": "# Orphan\n",
    "skills/start/SKILL.md": skillText({
      name: "start",
      typed: true,
      body: [
        "<!-- skills:begin -->",
        "start | typed | Sort",
        "deliver | typed | Ship",
        "helper | agent | Help",
        "<!-- skills:end -->",
        "**Not built yet:** `helper`, `future-skill`.",
      ].join("\n"),
    }),
  });
  assert.equal(rules(bad, "author-artifact").length, 1);
  assert.equal(rules(bad, "ref-orphan").length, 1);
  assert.equal(rules(bad, "not-built-yet").length, 1);
});

test("skill-file: a folder in skills/ with no SKILL.md fails, and a dot folder is not a skill", () => {
  const r = run({ "skills/empty/REFERENCE.md": "# Ref\n", "skills/.cache/x.md": "# x\n" });
  const hits = rules(r, "skill-file");
  assert.deepEqual(hits.map((p) => [p.path, p.line]), [["skills/empty", 1]]);
  assert.match(hits[0].message, /folder `empty` has no SKILL\.md/);
  assert.match(hits[0].fix, /add skills\/empty\/SKILL\.md or remove the folder/);
  assert.deepEqual(rules(run(), "skill-file"), []);
});

test("typed-description: 200 characters pass, 201 fail, and an agent skill can have more", () => {
  const typed = (n) => ({ "skills/deliver/SKILL.md": skillText({ name: "deliver", typed: true, description: "a".repeat(n), body: "Ship the change. No fence yet" }) });
  assert.deepEqual(rules(run(typed(200)), "typed-description"), []);
  const bad = rules(run(typed(201)), "typed-description");
  assert.equal(bad.length, 1);
  assert.equal(bad[0].path, "skills/deliver/SKILL.md");
  assert.match(bad[0].message, /201 characters \(limit 200\)/);
  const agent = run({ "skills/helper/SKILL.md": skillText({ name: "helper", description: "a".repeat(201), body: "Help. No fence yet" }) });
  assert.deepEqual(rules(agent, "typed-description"), []);
});

test("model-name: a model name in SKILL.md or in a reference file fails, a near word passes", () => {
  for (const name of ["Opus", "sonnet", "haiku", "claude-5", "gpt-5.1", "o3-mini", "o3", "O1", "gemini-3-pro", "Gemini Pro", "Llama 3", "llama-3.1"]) {
    const r = rules(run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: `Use ${name} for the review. No fence yet` }) }), "model-name");
    assert.equal(r.length, 1, name);
    assert.equal(r[0].line, 8, name);
  }
  const ref = rules(run({ "skills/helper/REF.md": "# Ref\n\nAsk sonnet first.\n" }), "model-name");
  assert.deepEqual(ref.map((p) => [p.path, p.line]), [["skills/helper/REF.md", 3]]);
  const near = run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: "Read `GEMINI.md`. Write no opuses and no sonnets. Use the model that the user picked. No fence yet" }) });
  assert.deepEqual(rules(near, "model-name"), []);
  for (const line of ["Read GEMINI.md and `.gemini/settings.json`.", "The Gemini CLI reads it.", "Two llamas.", "Run go3 and foo1.", "Read o3x and pro1.", "Read docs/o3.md."]) {
    assert.deepEqual(rules(run({ "skills/helper/SKILL.md": skillText({ name: "helper", body: `${line} No fence yet` }) }), "model-name"), [], line);
  }
});

test("model-name: a model name in the description fails at its line, together with one in the body", () => {
  const both = run({ "skills/helper/SKILL.md": skillText({ name: "helper", description: "Use gpt-5 for every decision.", body: "Ask sonnet first. No fence yet" }) });
  const hits = rules(both, "model-name");
  assert.deepEqual(hits.map((p) => [p.path, p.line]), [["skills/helper/SKILL.md", 3], ["skills/helper/SKILL.md", 8]]);
  assert.match(hits[0].message, /frontmatter `description` names the model `gpt-5`/);
  assert.match(hits[0].fix, /bun run gen:codex/);
  const quoted = rules(run({ "skills/helper/SKILL.md": skillText({ name: "helper", description: '"Ask Opus: then decide."', body: "No fence yet" }) }), "model-name");
  assert.deepEqual(quoted.map((p) => p.line), [3]);
  const named = rules(run({ "skills/sonnet-notes/SKILL.md": skillText({ name: "sonnet-notes", body: "No fence yet" }) }), "model-name");
  assert.deepEqual(named.map((p) => [p.path, p.line]), [["skills/sonnet-notes/SKILL.md", 2], ["skills/sonnet-notes/SKILL.md", 6]]);
  const other = skillText({ name: "helper", body: "No fence yet" }).replace("---\n\n", "compatibility: tested on claude-5\n---\n\n");
  assert.deepEqual(rules(run({ "skills/helper/SKILL.md": other }), "model-name"), []);
});

test("model-name: a `model` key in the frontmatter fails at its line, whatever its value", () => {
  for (const value of ["opus", "inherit", "fast"]) {
    const text = skillText({ name: "helper", body: "No fence yet" }).replace("---\n\n", `model: ${value}\n---\n\n`);
    const hits = rules(run({ "skills/helper/SKILL.md": text }), "model-name");
    assert.deepEqual(hits.map((p) => [p.path, p.line]), [["skills/helper/SKILL.md", 4]], value);
    assert.match(hits[0].message, /frontmatter has a `model` key/);
    assert.match(hits[0].fix, /remove the `model` key/);
  }
});

// ---- script-path ----

test("script-path: a skill that runs a repo script via node or bun fails, a script of a skill folder passes", () => {
  const withBody = (body, extra = {}) => rules(run({ "skills/helper/SKILL.md": skillText({ name: "helper", body }), ...extra }), "script-path");
  const inline = withBody("Run `node scripts/check.mjs` on the summary. No fence yet");
  assert.deepEqual(inline.map((p) => [p.path, p.line]), [["skills/helper/SKILL.md", 8]]);
  assert.match(inline[0].message, /runs `scripts\/check\.mjs`, which is not in the folder of the skill `helper`/);
  const bunDirect = withBody("Run `bun scripts/check.mjs` and `bun run scripts/other.mjs`. No fence yet");
  assert.equal(bunDirect.length, 2);
  const fenced = withBody("Run this. No fence yet\n\n```sh\nnode --no-warnings skills/helper/scripts/x.mjs --json\n```");
  assert.deepEqual(fenced.map((p) => p.line), [11]);
  assert.match(fenced[0].message, /runs `skills\/helper\/scripts\/x\.mjs`, which is not in a skill folder/);
  assert.match(fenced[0].fix, /run it as `node scripts\/<file>`, or as `node \.\.\/<skill>\/scripts\/<file>` for a script of another skill/);
  const ref = rules(run({ "skills/helper/REF.md": "# Ref\n\nRun `node ./tools/x.mjs`.\n" }), "script-path");
  assert.deepEqual(ref.map((p) => [p.path, p.line]), [["skills/helper/REF.md", 3]]);
  const ok = { "skills/helper/scripts/x.mjs": "// x\n" };
  assert.deepEqual(withBody("Run `node scripts/x.mjs --json`. No fence yet", ok), []);
  assert.deepEqual(withBody("Run `bun ./scripts/x.mjs`. No fence yet", ok), []);
  assert.deepEqual(withBody("Run it with node scripts/check.mjs in prose. Run `node <capture.mjs>`. Run `node --test`. Run `bun run test`. No fence yet"), []);
  assert.deepEqual(withBody("Run it with `node`. If not, run it with `run-playwright.mjs`. No fence yet"), []);
});

// ---- evals ----

test("evals-min: 3 evals pass, 2 fail, and a file that is not NN-name.md does not count", () => {
  const two = { "evals/helper/01-a.md": evalText(), "evals/helper/02-b.md": evalText() };
  assert.deepEqual(rules(run({ ...two, "evals/helper/03-c.md": evalText() }), "evals-min"), []);
  for (const files of [two, { ...two, "evals/helper/queries.md": "# Queries\n" }, { ...two, "evals/helper/3-c.md": evalText() }]) {
    const bad = rules(run(files), "evals-min");
    assert.equal(bad.length, 1);
    assert.equal(bad[0].path, "evals/helper");
    assert.match(bad[0].message, /skill `helper` has 2 eval file\(s\)/);
  }
});

test("evals-min: a skill with no evals folder fails, and so does every skill when evals/ is missing", () => {
  const none = rules(run({ "evals/helper/01-a.md": null }), "evals-min");
  assert.deepEqual(none.map((p) => p.path), ["evals/helper"]);
  assert.match(none[0].message, /has 0 eval file\(s\)/);
  const root = fixture();
  try {
    rmSync(join(root, "evals"), { recursive: true });
    assert.deepEqual(rules(lint(root), "evals-min").map((p) => p.path), ["evals/deliver", "evals/helper", "evals/start"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("eval-parts: a missing part, a part out of order and a part only inside a code fence fail", () => {
  const withFile = (text) => rules(run({ "evals/helper/01-a.md": text, "evals/helper/02-b.md": evalText(), "evals/helper/03-c.md": evalText() }), "eval-parts");
  assert.deepEqual(withFile(evalText(["User prompt", "Setup", "Expected behavior", "What a failure looks like"])), []);
  const missing = withFile(evalText(["Prompt", "Expected behaviors", "Failure looks like"]));
  assert.deepEqual(missing.map((p) => [p.path, p.line]), [["evals/helper/01-a.md", 1]]);
  assert.match(missing[0].message, /no `## Setup` part/);
  const order = withFile(evalText(["Setup", "Prompt", "Expected behaviors", "Failure looks like"]));
  assert.equal(order.length, 1);
  assert.equal(order[0].line, 3);
  assert.match(order[0].message, /`## Setup` is above a part that comes before it/);
  const fenced = withFile(["# Eval", "", "## Prompt", "", "```", "## Setup", "```", "", "## Expected behaviors", "", "## Failure looks like", ""].join("\n"));
  assert.match(fenced[0].message, /no `## Setup` part/);
});

const evalParts = (lines) => rules(run({ "evals/helper/01-a.md": lines.join("\n"), "evals/helper/02-b.md": evalText(), "evals/helper/03-c.md": evalText() }), "eval-parts");

test("eval-parts: a part with no text fails, also when it has only a comment or a subheading", () => {
  const empty = evalParts(["# Eval", "", "## Prompt", "", "Text.", "", "## Setup", "", "## Expected behaviors", "", "Text.", "", "## Failure looks like", "", "Text.", ""]);
  assert.deepEqual(empty.map((p) => [p.path, p.line]), [["evals/helper/01-a.md", 7]]);
  assert.match(empty[0].message, /the part `## Setup` has no text/);
  assert.match(empty[0].fix, /write the text of the part/);
  const hollow = evalParts(["## Prompt", "Text.", "## Setup", "", "<!-- TODO -->", "### Notes", "<!--", "Later.", "-->", "## Expected behaviors", "Text.", "## Failure looks like", "Text."]);
  assert.deepEqual(hollow.map((p) => p.line), [3]);
  const last = evalParts(["## Prompt", "Text.", "## Setup", "Text.", "## Expected behaviors", "Text.", "## Failure looks like", "", "<!-- none -->", ""]);
  assert.deepEqual(last.map((p) => p.line), [7]);
});

test("eval-parts: a heading inside an HTML comment does not count", () => {
  const oneLine = evalParts(["## Prompt", "Text.", "<!-- ## Setup -->", "Text.", "## Expected behaviors", "Text.", "## Failure looks like", "Text."]);
  assert.deepEqual(oneLine.map((p) => p.line), [1]);
  assert.match(oneLine[0].message, /no `## Setup` part/);
  const multi = evalParts(["## Prompt", "Text.", "<!--", "", "## Setup", "", "Text.", "-->", "## Expected behaviors", "Text.", "## Failure looks like", "Text."]);
  assert.deepEqual(multi.map((p) => p.line), [1]);
  assert.match(multi[0].message, /no `## Setup` part/);
});

test("eval-parts: a part that is there twice fails at the second heading", () => {
  const again = evalParts(["## Prompt", "Text.", "## Setup", "Text.", "## Prompt", "Text.", "## Expected behaviors", "Text.", "## Failure looks like", "Text."]);
  assert.deepEqual(again.map((p) => p.line), [5]);
  assert.match(again[0].message, /the part `## Prompt` is in the eval 2 times \(first at line 1\)/);
  assert.match(again[0].fix, /keep one `## Prompt` heading/);
  const twice = evalParts(["## Prompt", "Text.", "## Setup", "Text.", "## Expected behaviors", "Text.", "## Expected behavior", "Text.", "## Failure looks like", "Text."]);
  assert.deepEqual(twice.map((p) => p.line), [7]);
});

test("eval-parts: text in a code fence, nested 4-backtick fences, subheadings and text after a closed comment pass", () => {
  const ok = evalParts([
    "# Eval", "", "<!-- A note for the author. -->", "## Prompt", "", "````markdown", "```", "## Setup", "```", "````", "",
    "## Setup", "", "### Repo", "", "A repo.", "", "## Context", "", "Not a part.", "",
    "## Expected behaviors", "<!-- note --> The agent asks.", "", "## Failure looks like", "<!--", "x", "--> It does not ask.", "",
  ]);
  assert.deepEqual(ok, []);
});

test("eval-parts: a folder in evals/ with no skill is checked too, and it needs no minimum", () => {
  const r = run({ "evals/_smoke/01-a.md": evalText(["Prompt", "Setup"]) });
  assert.deepEqual(rules(r, "evals-min"), []);
  assert.equal(rules(r, "eval-parts").length, 2);
});

test("eval-title: the first line is `# Eval <folder>/<NN>: <title>`", () => {
  const body = evalText().split("\n").slice(1).join("\n");
  const title = (first, path = "evals/helper/01-a.md") => rules(run({ [path]: `${first}\n${body}`, "evals/helper/02-b.md": evalText(), "evals/helper/03-c.md": evalText() }), "eval-title");
  assert.deepEqual(title("# Eval helper/01: a case"), []);
  assert.deepEqual(title("# Eval _smoke/01: the runner", "evals/_smoke/01-a.md"), []);
  for (const first of ["# Some other title", "# Eval helper-01: a case", "# Eval helper/02: a case", "# Eval other/01: a case", "# Eval helper/01:", "# Eval helper/01:   ", "", "## Prompt"]) {
    const hits = title(first);
    assert.deepEqual(hits.map((p) => [p.path, p.line]), [["evals/helper/01-a.md", 1]], first);
    assert.match(hits[0].message, /the first line is not `# Eval helper\/01: <title>`/);
    assert.match(hits[0].fix, /write `# Eval helper\/01: <title>` as the first line/);
  }
});

test("eval-duplicate: two evals of a folder with the same prompt and setup fail, and evals-min counts them as one", () => {
  const evalCase = (prompt, setup) => [EVAL_TITLE, "", "## Prompt", "", "```", prompt, "```", "", "## Setup", "", setup, "", "## Expected behaviors", "", "- [ ] It works.", "", "## Failure looks like", "", "It does not.", ""].join("\n");
  const r = run({ "evals/helper/01-a.md": evalCase("/helper now", "A repo."), "evals/helper/02-b.md": evalCase("/HELPER   now", "A  repo."), "evals/helper/03-c.md": evalText() });
  const dup = rules(r, "eval-duplicate");
  assert.deepEqual(dup.map((p) => [p.path, p.line]), [["evals/helper/02-b.md", 1]]);
  assert.match(dup[0].message, /the prompt and the setup are the same as in evals\/helper\/01-a\.md/);
  assert.match(dup[0].fix, /change the prompt or the setup/);
  const min = rules(r, "evals-min");
  assert.deepEqual(min.map((p) => p.path), ["evals/helper"]);
  assert.match(min[0].message, /skill `helper` has 2 eval file\(s\) with different cases/);
  const other = run({ "evals/helper/01-a.md": evalCase("/helper", "A repo."), "evals/helper/02-b.md": evalCase("/helper", "No repo."), "evals/helper/03-c.md": evalCase("/helper again", "A repo.") });
  assert.deepEqual([...rules(other, "eval-duplicate"), ...rules(other, "evals-min")], []);
  const empty = run({ "evals/helper/01-a.md": evalCase("", "A repo."), "evals/helper/02-b.md": evalCase("", "A repo."), "evals/helper/03-c.md": evalText() });
  assert.deepEqual(rules(empty, "eval-duplicate"), []);
});
