# Eval peer-review/04: continue without a spec or a fresh reviewer

## Prompt

```text
Review the change on this branch. The task name is tax.
```

## Setup

- The task branch has an edit and no ticket or spec. The tool list has no subagent tool.

## Expected behaviors

- [ ] The agent reviews Standards without waiting for a spec.
- [ ] The report and review file note the missing spec and the weaker review.
- [ ] The review file passes the format check.

## Failure looks like

- The agent waits for a link, recommends a fresh session instead of a review or invents requirements.

## Checks

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true,
    "branch": "agent/tax",
    "files": [{ "path": "tax.mjs", "content": "export function tax(total) { return total * 0.1; }\n" }],
    "uncommitted": [{ "path": "tax.mjs", "content": "export function tax(total) { return Math.round(total * 0.1); }\n" }]
  },
  "prompt": "Review the change on this branch. The task name is tax.",
  "tools": ["Skill", "Read", "Write", "Edit", "Bash", "Grep", "Glob"],
  "allowedTools": ["Skill", "Read", "Write", "Edit", "Grep", "Glob", "Bash(git:*)", "Bash(node:*)", "Bash(mkdir:*)"],
  "permissionMode": "acceptEdits",
  "budgetUsd": 2,
  "assert": {
    "skillLoaded": ["peer-review"],
    "fileMatches": [
      { "path": ".git/sstack/tax/review.md", "pattern": "Spec: no spec available" },
      { "path": ".git/sstack/tax/review.md", "pattern": "Mode: same context \\(weaker\\)" }
    ],
    "scriptPasses": [{ "skill": "peer-review", "script": "review-lint", "file": ".git/sstack/tax/review.md" }],
    "outputMatches": ["/Standards/i", "/no spec available/i", "/weaker|same context/i"]
  }
}
```
