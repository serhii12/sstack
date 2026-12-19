// Every `gh` or `git` command that a skill tells the agent to run must be in ALLOW_RULES, or be listed here as person-only.
// Without the rule, an unattended run stops at the command (a stall that no one sees).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOW_RULES } from "../../scripts/install.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// A person runs these. No skill may need them in an unattended run.
// `gh api` is in NEVER_ALLOW (the guard cannot read every use). `gh event listen` is blocked by the guard.
// `gh pr update-branch` runs only in the nightly workflow script (skills/land/scripts/branch-sweep.mjs), never by the agent.
export const PERSON_ONLY = ["gh auth login", "gh api", "gh event listen", "glab", "gh pr update-branch"];

function* markdown(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* markdown(p);
    else if (e.name.endsWith(".md")) yield p;
  }
}

const allow = ALLOW_RULES.map(([r]) => r);
const covered = (cmd) => {
  const words = cmd.split(/\s+/).filter((w) => !w.startsWith("-") && !w.startsWith("<") && !w.startsWith('"'));
  if (PERSON_ONLY.some((p) => cmd === p || cmd.startsWith(`${p} `))) return true;
  if (cmd.startsWith("gh --version") || cmd.startsWith("gh auth status")) return allow.some((r) => cmd.startsWith(r.slice(5, -1)));
  if (words[0] === "git") return allow.includes("Bash(git:*)");
  const [, g, a] = words;
  return allow.includes(`Bash(gh ${g}:*)`) || allow.includes(`Bash(gh ${g} ${a}:*)`) || allow.includes(`Bash(gh ${g} ${a})`) || allow.includes(`Bash(gh ${[g, a].filter(Boolean).join(" ")})`);
};

test("every gh and git command in a skill is allowed or person-only", () => {
  const missing = new Set();
  let seen = 0;
  for (const file of markdown(join(ROOT, "skills"))) {
    for (const m of readFileSync(file, "utf8").matchAll(/`((?:gh|git|glab) [^`\n]*)`/g)) {
      const cmd = m[1].trim().split(/\s*(?:\||&&|;)\s*/)[0];
      const words = cmd.split(/\s+/);
      if (words[0] === "gh" && words.filter((w) => !w.startsWith("-")).length < 3 && !/^gh (--version|auth status)/.test(cmd)) continue; // a group name in prose
      seen++;
      if (!covered(cmd)) missing.add(`${cmd}  (${file.slice(ROOT.length + 1)})`);
    }
  }
  assert.ok(seen > 20, "the scan found too few commands");
  assert.deepEqual([...missing], [], "Fix: add a rule to ALLOW_RULES in scripts/install.mjs, or list the command as person-only in this test.");
});

test("the scan fails for a command with no rule (planted)", () => {
  assert.equal(covered("gh release create v1"), false);
  assert.equal(covered("gh pr edit 4 --add-label x"), true);
});

const WORKFLOW = readFileSync(join(ROOT, "templates", "github", "agent-build.yml"), "utf8");

test("the workflow allow list matches the git and gh rules of ALLOW_RULES", () => {
  const inWorkflow = new Set([...WORKFLOW.matchAll(/"(Bash\((?:git|gh|node|\.\/)[^"]*)"/g)].map((m) => m[1]));
  const inRules = new Set(allow.filter((r) => /^Bash\((git|gh|node \.(agents|claude)|\.\/\.stack)/.test(r) && !r.includes("/Users") && !r.startsWith("Bash(node /")));
  assert.deepEqual([...inRules].filter((r) => !inWorkflow.has(r)), [], "ALLOW_RULES has a rule that the workflow lacks. Fix: add it to the list in templates/github/agent-build.yml.");
  assert.deepEqual([...inWorkflow].filter((r) => !inRules.has(r)), [], "The workflow has a rule that ALLOW_RULES lacks. Fix: add it to ALLOW_RULES.");
});

test("the workflow has the stall guards: failure path, retry, kill switch, caps, report, artifact, body hash", () => {
  for (const need of [
    "if: failure() || cancelled()", "agent-blocked", "agent-rebuild", "--remove-label ready-for-agent",
    "workflow_dispatch", "vars.FACTORY_PAUSED", "vars.AGENT_ALLOWED_COMMANDS", "--max-turns", "--max-budget-usd", "--output-format json",
    "GITHUB_STEP_SUMMARY", "actions/upload-artifact@v4", "sha256sum", "git-common-dir", "bun install --frozen-lockfile", "npm ci",
    "pnpm install --frozen-lockfile", "yarn install --frozen-lockfile",
    "Door: one-way", "human-approved", "tickets-lint.mjs --stdin",
  ]) assert.ok(WORKFLOW.includes(need), `the workflow lacks: ${need}`);
  assert.match(WORKFLOW, /upload-artifact@v4\n\s+if: always\(\)/);
  assert.match(WORKFLOW, /Post the report\n\s+if: always\(\)/);
});
