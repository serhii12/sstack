import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODES, SEVERITIES, checkReview, main } from "../../skills/peer-review/scripts/review-lint.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "peer-review", "scripts", "review-lint.mjs");

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "review-lint-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "app.mjs"), "export const x = 1;\n");
    writeFileSync(join(dir, "spec.md"), "# Spec: demo\n");
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const GOOD_REVIEW = [
  "# Review: demo",
  "Range: main (merge base 1111111) to 2222222",
  "Mode: parallel subagents",
  "Spec: spec.md",
  "",
  "## Standards",
  "",
  "### S1: Missing check",
  "Status: fixed",
  "Severity: medium",
  "Where: src/app.mjs:1",
  "Finding: Missing guard.",
  "Cite: AGENTS.md",
  "Resolution: Fixed in 3333333.",
  "",
  "## Spec",
  "",
  "No findings.",
  "",
  "## Follow-up",
  "Range: 2222222 (merge base 2222222) to 3333333",
  "",
  "No findings.",
  "",
].join("\n");

test("checkReview: valid review with follow-up chain passes", () => {
  withTemp((root) => {
    const r = checkReview(GOOD_REVIEW, root);
    assert.deepEqual(r.problems, []);
    assert.equal(r.findings, 1);
    assert.equal(r.ranges, 2);
    assert.deepEqual(MODES, ["parallel subagents", "same context (weaker)"]);
    assert.deepEqual(SEVERITIES, ["high", "medium", "low"]);
  });
});

test("checkReview: catches missing title, missing sections, bad mode, missing spec, broken follow-up chain, wrong ID prefix, missing Resolution, missing Where file, and empty section", () => {
  withTemp((root) => {
    const bare = new Set(checkReview("Not a review header\n", root).problems.map((p) => p.rule));
    assert.ok(bare.has("title"), "expected rule title");
    assert.ok(bare.has("section"), "expected rule section");

    const bad = [
      "# Review: demo",
      "Range: main (merge base 1111111) to 2222222",
      "Mode: single agent",
      "Spec: missing.md",
      "",
      "## Standards",
      "",
      "### P1: Wrong prefix",
      "Status: fixed",
      "Severity: critical",
      "Where: src/nope.mjs:4",
      "Finding: Bad.",
      "Cite: AGENTS.md",
      "",
      "## Spec",
      "",
      "## Follow-up",
      "Range: 9999999 (merge base 9999999) to 3333333",
      "No findings.",
      "",
    ].join("\n");
    const r = checkReview(bad, root);
    const rules = new Set(r.problems.map((p) => p.rule));
    for (const need of ["mode", "spec", "finding-id", "field", "where", "empty", "range"]) {
      assert.ok(rules.has(need), `expected rule ${need}, got ${[...rules].join(", ")}`);
    }
  });
});

test("cli: --help exits 0 with Usage, valid exits 0, bad exits 1, usage error exits 2", () => {
  const help = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);

  assert.equal(main([], () => {}, () => {}), 2);
  withTemp((root) => {
    const f = join(root, "review.md");
    writeFileSync(f, GOOD_REVIEW);
    assert.equal(main(["--root", root, f], () => {}, () => {}), 0);
    writeFileSync(f, "# Bad\n");
    assert.equal(main(["--root", root, f], () => {}, () => {}), 1);
  });
});

test("checkReview: Allowed lines in the header do not raise a problem", () => {
  withTemp((root) => {
    const text = GOOD_REVIEW.replace("Spec: spec.md\n", "Spec: spec.md\nAllowed: src/app.mjs:1 the skip is for a known flaky network test\n");
    assert.deepEqual(checkReview(text, root).problems, []);
  });
});

const followUp = (from, to, body = "No findings.") => ["## Follow-up", `Range: ${from} (merge base ${from}) to ${to}`, "", body, ""].join("\n");

test("checkReview: rounds: three rounds pass, a fourth round fails", () => {
  withTemp((root) => {
    const three = GOOD_REVIEW + followUp("3333333", "4444444");
    assert.deepEqual(checkReview(three, root).problems, []);
    assert.equal(checkReview(three, root).rounds, 3);
    const four = three + followUp("4444444", "5555555");
    const r = checkReview(four, root);
    assert.deepEqual(r.problems.map((p) => p.rule), ["rounds"]);
    assert.match(r.problems[0].fix, /not approval/);
    assert.deepEqual(checkReview(four, root, { maxRounds: 4 }).problems, []);
  });
});

test("checkReview: follow-up-low: a follow-up adds no low finding", () => {
  withTemp((root) => {
    const low = ["### S2: Name is long", "Status: open", "Severity: low", "Where: src/app.mjs:1", "Finding: Long name.", "Cite: AGENTS.md"].join("\n");
    const r = checkReview(GOOD_REVIEW + followUp("3333333", "4444444", low), root);
    assert.deepEqual(r.problems.map((p) => p.rule), ["follow-up-low"]);
    const medium = low.replace("Severity: low", "Severity: medium");
    assert.deepEqual(checkReview(GOOD_REVIEW + followUp("3333333", "4444444", medium), root).problems, []);
    // The first review can still hold low findings.
    const first = GOOD_REVIEW.replace("Severity: medium", "Severity: low");
    assert.deepEqual(checkReview(first, root).problems, []);
  });
});

test("main: --max-rounds takes 1 to 10 only", () => {
  const errs = [];
  assert.equal(main(["--max-rounds", "0", "x.md"], () => {}, (m) => errs.push(m)), 2);
  assert.match(errs[0], /1 to 10/);
});
