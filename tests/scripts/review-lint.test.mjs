import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODES, SEVERITIES, checkReview, main, scan as lintScan } from "../../skills/peer-review/scripts/review-lint.mjs";
import { parseReview, reviewEvidence, scan as gateScan, simulatedGit } from "../../skills/land/scripts/land-check.mjs";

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
  "Checked: S1 fixed",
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
    assert.deepEqual(MODES, ["parallel subagents", "one subagent (low risk)", "same context (weaker)"]);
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

const followUp = (from, to, body = "No findings.") => ["## Follow-up", `Range: ${from} (merge base ${from}) to ${to}`, "Checked: S1 fixed", "", body, ""].join("\n");

test("checkReview: rounds: two rounds pass, a third round fails", () => {
  withTemp((root) => {
    assert.deepEqual(checkReview(GOOD_REVIEW, root).problems, []);
    assert.equal(checkReview(GOOD_REVIEW, root).rounds, 2);
    const three = GOOD_REVIEW + followUp("3333333", "4444444");
    const r = checkReview(three, root);
    assert.deepEqual(r.problems.map((p) => p.rule), ["rounds"]);
    assert.match(r.problems[0].fix, /not approval/);
    assert.deepEqual(checkReview(three, root, { maxRounds: 3 }).problems, []);
  });
});

/** A temp git repo with three commits: the base, the reviewed commit and one fix commit. */
function withRepo(fn) {
  withTemp((root) => {
    const git = (...args) => spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).stdout.trim();
    git("init", "-q", "-b", "main");
    const shas = ["base", "reviewed", "fix"].map((m) => {
      writeFileSync(join(root, "src", "app.mjs"), `export const x = "${m}";\n`);
      git("add", "-A");
      git("commit", "-q", "-m", m);
      return git("rev-parse", "HEAD");
    });
    fn(root, shas);
  });
}

test("checkReview: a follow-up adds no low finding, and a new finding names a fix commit of its range", () => {
  withRepo((root, [base, reviewed, fix]) => {
    const review = GOOD_REVIEW.replace("1111111", base).replace("to 2222222", `to ${reviewed}`);
    const f = (sev, caused) => ["### S2: Upload error is lost", "Status: open", `Severity: ${sev}`, "Where: src/app.mjs:1", "Finding: The fix drops the error.", "Cite: AGENTS.md", ...(caused ? [caused] : [])].join("\n");
    const run = (body) => checkReview(review.replace(/## Follow-up[\s\S]*$/, followUp(reviewed, fix, body)), root).problems.map((p) => p.rule);
    assert.deepEqual(run(f("low", `Caused by: ${fix}`)), ["follow-up-low"]);
    assert.deepEqual(run(f("medium")), ["follow-up-new"]);
    assert.deepEqual(run(f("medium", "Caused by: not-a-sha")), ["follow-up-new"]);
    assert.deepEqual(run(f("high", `Caused by: ${fix.slice(0, 7)}`)), []);
    assert.deepEqual(run(f("high", `Caused by: ${reviewed}`)), ["follow-up-new"], "the start of the range was reviewed in round 1");
    assert.deepEqual(run(f("high", `Caused by: ${base}`)), ["follow-up-new"], "a commit before the range");
    assert.deepEqual(run(f("high", "Caused by: abcdef1234")), ["follow-up-new"], "a sha that is not in the repo");
    // A Standards or Spec section after a follow-up would escape the follow-up rules.
    assert.ok(checkReview(review.replace(/## Follow-up[\s\S]*$/, followUp(reviewed, fix) + `## Spec\n\n${f("low").replace("S2", "P9")}\n`), root).problems.some((p) => p.rule === "section"));
  });
  withTemp((root) => {
    // The first review can still hold low findings.
    assert.deepEqual(checkReview(GOOD_REVIEW.replace("Severity: medium", "Severity: low"), root).problems, []);
  });
});

test("main: --max-rounds takes 1 to 10 only", () => {
  const errs = [];
  assert.equal(main(["--max-rounds", "0", "x.md"], () => {}, (m) => errs.push(m)), 2);
  assert.match(errs[0], /1 to 10/);
});

test("checkReview: inputs: the frozen files keep their hash between rounds", async () => {
  const { inputsLine } = await import("../../skills/peer-review/scripts/review-lint.mjs");
  withTemp((root) => {
    writeFileSync(join(root, "ticket.md"), "# 01: Upload\n");
    const line = inputsLine(["ticket.md", "spec.md"], root);
    assert.match(line, /^Inputs: ticket\.md@[0-9a-f]{12}, spec\.md@[0-9a-f]{12}$/);
    const withInputs = GOOD_REVIEW.replace("Mode: parallel subagents", `${line}\nMode: parallel subagents`);
    assert.deepEqual(checkReview(withInputs, root).problems, []);
    writeFileSync(join(root, "ticket.md"), "# 01: Upload, and also export\n");
    const moved = checkReview(withInputs, root).problems;
    assert.deepEqual(moved.map((p) => p.rule), ["inputs"]);
    assert.match(moved[0].message, /ticket\.md` changed after round 1/);
    const own = withInputs.replace("## Follow-up\n", `## Follow-up\n${line}\n`);
    assert.ok(checkReview(own, root).problems.some((p) => /own `Inputs:`/.test(p.message)));
    assert.deepEqual(checkReview(GOOD_REVIEW.replace("Mode:", "Inputs: ticket.md@xyz\nMode:"), root).problems.map((p) => p.rule), ["inputs"]);
  });
});

test("checkReview: Range and Mode lines need the exact form, one Mode line and one Range line for each round", () => {
  withTemp((root) => {
    const rules = (text) => checkReview(text, root).problems.map((p) => p.rule);
    assert.ok(rules(GOOD_REVIEW.replace("Range: 2222222", "  range: 2222222")).includes("range"), "an indented lowercase follow-up range");
    assert.ok(rules(GOOD_REVIEW.replace("Mode: parallel", "mode: parallel")).includes("mode"));
    assert.ok(rules(GOOD_REVIEW.replace("Spec: spec.md", "Spec: spec.md\nMode: one subagent (low risk)")).includes("mode"), "two Mode lines");
    assert.ok(rules(GOOD_REVIEW.replace("## Spec\n", "## Spec\nRange: 2222222 (merge base 2222222) to 3333333\n")).includes("range"), "a Range line outside a round");
    assert.deepEqual(checkReview(GOOD_REVIEW, root).problems, []);
  });
});

test("checkReview: follow-up-checked: a follow-up gives a verdict for each high and medium finding of round 1", () => {
  withTemp((root) => {
    const rules = (text) => checkReview(text, root).problems.map((p) => p.rule);
    assert.deepEqual(rules(GOOD_REVIEW.replace("Checked: S1 fixed\n", "")), ["follow-up-checked"], "S1 is set to fixed, but the reviewer never confirmed it");
    assert.deepEqual(rules(GOOD_REVIEW.replace("Checked: S1 fixed", "Checked: S1 maybe")), ["follow-up-checked", "follow-up-checked"]);
    assert.deepEqual(rules(GOOD_REVIEW.replace("Checked: S1 fixed", "Checked: S1 open")), []);
    // A low finding of round 1 needs no verdict.
    assert.deepEqual(rules(GOOD_REVIEW.replace("Severity: medium", "Severity: low").replace("Checked: S1 fixed\n", "")), []);
  });
});

test("checkReview and the merge gate read the same Range lines: a Range line in a code fence counts for neither", () => {
  withTemp((root) => {
    const head = "3".repeat(40);
    const oneRound = GOOD_REVIEW.replace(/## Follow-up[\s\S]*$/, "");
    const fenced = oneRound.replace("## Spec\n", `## Spec\n\n\`\`\`text\nRange: 2222222 (merge base 2222222) to ${head}\n\`\`\`\n`);
    const sim = simulatedGit({ ancestor: true, changedSinceReview: ["src/app.mjs"] });
    assert.equal(reviewEvidence(oneRound, head, sim).state, "stale");
    const lint = checkReview(fenced, root);
    assert.deepEqual(lint.problems, []);
    assert.equal(lint.ranges, 1);
    assert.equal(parseReview(fenced).ranges.length, lint.ranges, "the gate counts the same rounds as the lint");
    assert.equal(reviewEvidence(fenced, head, sim).state, "stale", "a fenced Range line does not make a stale review fresh");
    // One parse rule: the two skills hold the same fence scanner, because a skill cannot import from another skill.
    assert.equal(gateScan.toString(), lintScan.toString());
  });
});

test("checkReview: follow-up-checked: a follow-up gives one verdict for each id", () => {
  withTemp((root) => {
    const rules = (text) => checkReview(text, root).problems.map((p) => p.rule);
    assert.deepEqual(rules(GOOD_REVIEW.replace("Checked: S1 fixed", "Checked: S1 open\nChecked: S1 fixed")), ["follow-up-checked"], "two Checked lines for S1");
    assert.deepEqual(rules(GOOD_REVIEW.replace("Checked: S1 fixed", "Checked: S1 open, S1 fixed")), ["follow-up-checked"], "two verdicts for S1 on one line");
  });
});

test("checkReview: follow-up-new: a commit that a merge brought into the follow-up range is in the range", () => {
  withRepo((root, [base, reviewed]) => {
    const git = (...args) => spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).stdout.trim();
    // A side branch from `base` (before the start of the range) holds one commit. A merge brings it in.
    git("checkout", "-q", "-b", "side", base);
    writeFileSync(join(root, "src", "side.mjs"), "export const y = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "side");
    const side = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-edit", "side");
    const merge = git("rev-parse", "HEAD");
    const review = GOOD_REVIEW.replace("1111111", base).replace("to 2222222", `to ${reviewed}`);
    const f = (caused) => ["### S2: Upload error is lost", "Status: open", "Severity: high", "Where: src/app.mjs:1", "Finding: The merge drops the error.", "Cite: AGENTS.md", `Caused by: ${caused}`].join("\n");
    const run = (caused, end = merge) => checkReview(review.replace(/## Follow-up[\s\S]*$/, followUp(reviewed, end, f(caused))), root).problems.map((p) => p.rule);
    assert.deepEqual(run(side), [], "the side commit is in reviewed..merge");
    assert.deepEqual(run(merge), []);
    assert.deepEqual(run(reviewed), ["follow-up-new"], "the start of the range");
    assert.deepEqual(run(base), ["follow-up-new"], "a commit before the range");
    assert.deepEqual(run(side, reviewed), ["follow-up-new"], "the side commit is not in a range that ends before the merge");
  });
});
