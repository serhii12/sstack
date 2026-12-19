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
  it("blocks every run of the installer: each path form, a cd, a wrapper, and a package runner", () => {
    assert.deepEqual(wrong(BLOCKED, false), []);
  });

  it("allows the other skill scripts, a read of the installer, and other packages", () => {
    assert.deepEqual(wrong(ALLOWED, true), []);
  });

});
