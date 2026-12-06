// The stack installer: an agent cannot run init.mjs of the setup skill or the sstack package, by any path form.
// The installer writes the guard and the git hook, so only a person runs it. Other skill scripts run.
// The lists live in installer.cases.mjs.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { evaluateCommand } from "../../hooks/git-policy.mjs";
import { ALLOWED, BLOCKED } from "./installer.cases.mjs";

const decide = (command) => evaluateCommand(command, { branchOf: () => "feature/x" });
const wrong = (commands, wanted) => commands.filter((command) => decide(command).allow !== wanted);

describe("stack installer", () => {
  it("has at least 40 blocked and 20 allowed commands, and every one is unique", () => {
    assert.ok(BLOCKED.length >= 40, `blocked: ${BLOCKED.length}`);
    assert.ok(ALLOWED.length >= 20, `allowed: ${ALLOWED.length}`);
    assert.equal(new Set([...ALLOWED, ...BLOCKED]).size, ALLOWED.length + BLOCKED.length);
  });

  it("blocks every run of the installer: each path form, a cd, a wrapper, and a package runner", () => {
    assert.deepEqual(wrong(BLOCKED, false), []);
  });

  it("allows the other skill scripts, a read of the installer, and other packages", () => {
    assert.deepEqual(wrong(ALLOWED, true), []);
  });

  it("names the rule, says why, and tells the agent to ask the user", () => {
    for (const command of ["node .agents/skills/setup/scripts/init.mjs --update .", "cd .claude/skills/setup && node scripts/init.mjs", "npx sstack ."]) {
      const verdict = decide(command);
      assert.equal(verdict.rule, "stack-installer", command);
      assert.match(verdict.reason, /installer of the stack .*The installer writes the guard and the git hook, so only a person runs it\.$/u, command);
      assert.equal(verdict.fix, "Ask the user to run the command in a terminal.", command);
    }
  });
});
