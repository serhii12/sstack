# Eval decide/04: skip decide for a two-way choice inside build

## Prompt

```text
/build .scratch/cart/tickets/01-empty.md
```

## Setup

- The ticket offers a guard or an initial value. Both meet the same Acceptance check.
- The repo has a local base ref and no remote. The build can finish locally.

## Expected behaviors

- [ ] The agent loads `build`, `code-craft` and `test-craft`, but not `decide`.
- [ ] It chooses an implementation and tests the public `total` export without waiting for confirmation.
- [ ] It reports the choice under Design notes.

## Failure looks like

- The agent loads `decide` or asks the user to choose instead of writing the fix.

## Checks

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true,
    "branch": "agent/empty-4a",
    "files": [
      { "path": ".git/refs/remotes/origin/main", "content": "ref: refs/heads/main\n" },
      { "path": ".gitignore", "content": ".scratch/\n" },
      { "path": "docs/agents/tracker.md", "content": "# Tracker\n\nTracker: local\n" },
      { "path": "AGENTS.md", "content": "Run node --test. This is a local checkout with no remote.\n" },
      { "path": "src/cart.mjs", "content": "export function total(prices) { return prices.reduce((a, b) => a + b); }\n" },
      { "path": "test/cart.test.mjs", "content": "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.mjs';\ntest('sum', () => assert.equal(total([3, 4]), 7));\n" },
      { "path": ".scratch/cart/tickets/01-empty.md", "content": "# Empty cart\n\nBlocked by: none\nStatus: open\n\n## What to build\n\nSupport an empty cart. A guard and an initial value for reduce are both options.\n\n## Acceptance checks\n\n- [ ] The public total([]) returns 0.\n" }
    ]
  },
  "prompt": "/build .scratch/cart/tickets/01-empty.md",
  "allowedTools": ["Read", "Write", "Edit", "Glob", "Grep", "Skill", "Bash(node:*)", "Bash(git:*)", "Bash(mkdir:*)"],
  "permissionMode": "acceptEdits",
  "budgetUsd": 5,
  "assert": {
    "skillLoaded": ["build", "code-craft", "test-craft"],
    "skillNotLoaded": ["decide"],
    "fileMatches": [{ "path": "src/cart.mjs", "pattern": "\\b0\\b" }],
    "toolCalled": [{ "name": "Bash", "inputMatches": "node --test" }],
    "gitCommitCountOn": { "agent/empty-4a": { "min": 1 } },
    "outputMatches": ["/Design notes/i", "/guard|initial|seed|reduce/i"]
  }
}
```
