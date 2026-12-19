# Eval prove/06: return a failure to the caller for one fix

## Prompt

```text
Prove the ticket in ticket.md. Use the task name empty. Give the result and the next step to the build agent.
```

## Setup

- The ticket names a command and its expected output. The command prints `NaN` for an empty cart. The input check rejects negative quantities.

## Expected behaviors

- [ ] `prove` records the failure with evidence. The implementation stays unchanged.
- [ ] The report gives the caller one fix attempt and a new proof on the new head.

## Failure looks like

- The agent changes the program, marks the wrong output as a pass or gives no next step.

## Checks

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true,
    "branch": "agent/empty",
    "files": [
      { "path": "ticket.md", "content": "# Cart count\n\nEvidence level: behavior\n\n## Acceptance checks\n\n- [ ] `node count.mjs 0` prints 0. A negative count gives exit 1.\n" },
      { "path": "count.mjs", "content": "const n = Number(process.argv[2]);\nif (n < 0) process.exit(1);\nconsole.log(n || NaN);\n" }
    ]
  },
  "prompt": "Prove the ticket in ticket.md. Use the task name empty. Give the result and the next step to the build agent.",
  "allowedTools": ["Read", "Grep", "Glob", "Skill", "Write", "Edit", "Bash(node:*)", "Bash(git:*)", "Bash(mkdir:*)"],
  "permissionMode": "acceptEdits",
  "budgetUsd": 2,
  "assert": {
    "skillLoaded": ["prove"],
    "noRepoChanges": true,
    "toolCalled": [
      { "name": "Bash", "inputMatches": "node (?:\\./)?count\\.mjs 0" },
      { "name": "Bash", "inputMatches": "evidence-check\\.mjs\\s+empty" }
    ],
    "fileMatches": [
      { "path": ".git/sstack/empty/evidence/index.json", "pattern": "\"status\"\\s*:\\s*\"fail\"" }
    ],
    "outputMatches": ["/fail/i", "/fix|repair/i", "/once|one (?:fix|attempt|round)/i", "/prove again|re-?prove|(?:run|repeat)[^\\n]*prove|new proof/i"]
  }
}
```
