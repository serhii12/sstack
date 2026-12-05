import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkGlossary, lint, main } from "../../skills/domain-memory/scripts/glossary-lint.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(ROOT, "skills", "domain-memory", "scripts", "glossary-lint.mjs");

const GOOD_GLOSSARY = [
  "# Ordering",
  "",
  "Tracks customer purchases from cart to shipment.",
  "",
  "## Language",
  "",
  "**Order**:",
  "A confirmed request from a **Customer** to buy goods.",
  "_Avoid_: Purchase, transaction",
  "",
  "**Customer**:",
  "A person or company that places an **Order**.",
  "_Avoid_: Client, buyer",
  "",
].join("\n");

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "glossary-lint-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("checkGlossary: valid glossary and starter template both pass", () => {
  assert.deepEqual(checkGlossary(GOOD_GLOSSARY), []);
  const starter = readFileSync(join(ROOT, "templates", "GLOSSARY.md"), "utf8");
  assert.deepEqual(checkGlossary(starter), []);
});

test("checkGlossary: catches missing headings, >2 sentences, code detail, undefined bold ref, avoid clash, duplicate term, and leftover placeholder", () => {
  const missingHeadings = new Set(checkGlossary("Just plain text.\n").map((p) => p.rule));
  assert.ok(missingHeadings.has("heading"), "expected rule heading on missing # Context and ## Language");

  const bad = [
    "# <Project name>",
    "",
    "## Language",
    "",
    "**Order**:",
    "One sentence. Two sentences. Three sentences in `orders.ts` calling saveOrder().",
    "Links to **UnknownTerm**.",
    "_Avoid_: Customer",
    "",
    "**Customer**:",
    "A buyer.",
    "",
    "**Customer**:",
    "Duplicate definition.",
    "",
  ].join("\n");
  const rules = new Set(checkGlossary(bad).map((p) => p.rule));
  for (const need of ["placeholder", "term", "code-detail", "bold-ref", "avoid-clash"]) {
    assert.ok(rules.has(need), `expected rule ${need}, got ${[...rules].join(", ")}`);
  }
});

test("lint: checks GLOSSARY-MAP.md links and linked glossaries", () => {
  withTemp((root) => {
    mkdirSync(join(root, "ordering"), { recursive: true });
    writeFileSync(join(root, "ordering", "GLOSSARY.md"), GOOD_GLOSSARY);
    writeFileSync(
      join(root, "GLOSSARY-MAP.md"),
      "# Map\n\n## Contexts\n\n- [Ordering](./ordering/GLOSSARY.md): orders\n- [Missing](./missing/GLOSSARY.md): gone\n",
    );
    const r = lint([], { root });
    assert.equal(r.files, 1);
    assert.equal(r.problems.length, 1);
    assert.equal(r.problems[0].rule, "map-link");
  });
});

test("cli: --help exits 0 with Usage, valid exits 0, bad exits 1, unknown flag exits 2", () => {
  const help = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);

  assert.equal(main(["--nope"], () => {}, () => {}), 2);
  withTemp((root) => {
    const f = join(root, "GLOSSARY.md");
    writeFileSync(f, GOOD_GLOSSARY);
    assert.equal(main([f], () => {}, () => {}), 0);
    writeFileSync(f, "# X\n\n## Language\n\n**Foo**:\nSee `src/foo.ts`.\n");
    assert.equal(main([f], () => {}, () => {}), 1);
  });
});
