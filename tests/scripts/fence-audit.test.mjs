// fence-audit: the ratchet on `No fence yet` rules. The repo test fails when a skill gains an unfenced
// rule and the baseline did not rise in the same commit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { audit, compare, counts, main, ruleText, skillOf } from "../../scripts/fence-audit.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("skillOf: reads the skill folder of a path", () => {
  assert.equal(skillOf("skills/build/SKILL.md"), "build");
  assert.equal(skillOf("skills/land/references/REFERENCE.md"), "land");
  assert.equal(skillOf("docs/factory.md"), null);
});

test("ruleText: a bare `No fence yet` line takes the line above it", () => {
  const lines = ["Do the thing.", "", "Run it once.", "No fence yet", "- Keep it short. No fence yet"];
  assert.equal(ruleText(lines, 4), "Run it once.");
  assert.equal(ruleText(lines, 5), "- Keep it short.");
});

test("compare: a skill over its baseline fails, under it asks to lower the baseline", () => {
  const bySkill = { a: [{}, {}], b: [{}], c: [{}] };
  const r = compare(bySkill, { a: 1, b: 2 });
  assert.deepEqual(r.over, [{ skill: "a", now: 2, baseline: 1 }, { skill: "c", now: 1, baseline: 0 }]);
  assert.deepEqual(r.under, [{ skill: "b", now: 1, baseline: 2 }]);
  assert.deepEqual(counts(bySkill), { a: 2, b: 1, c: 1 });
});

test("the repo: no skill has more unfenced rules than scripts/fence-baseline.json", () => {
  const lines = [];
  const code = main(["--root", ROOT], (l) => lines.push(l), (l) => lines.push(l));
  assert.equal(code, 0, lines.join("\n"));
  assert.ok(Object.keys(audit(ROOT)).length > 0);
});

test("main: --list prints each rule with its path and line, bad options exit 2", () => {
  const lines = [];
  assert.equal(main(["--root", ROOT, "--list", "retro"], (l) => lines.push(l)), 0);
  assert.match(lines[0], /^## retro: \d+ unfenced rule\(s\)$/);
  assert.match(lines[1], /^skills\/retro\/SKILL\.md:\d+ {2}\S/);
  assert.equal(main(["--bogus"], () => {}, () => {}), 2);
});
