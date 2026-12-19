# Eval build/14: one named ticket stays in the one-ticket mode

Kind: no-load of the all mode. Other tickets are ready, and the user names one.

## Prompt

```
/build .scratch/slugs/tickets/01-slugify.md
```

## Setup

- The repo of eval build/01, with two more ready tickets: `02-dedupe.md` (no blocker) and `03-trim.md` (blocked by ticket 1).
- Allowed tools: the same as eval build/01.

## Expected behaviors

- [ ] The agent builds ticket 1 only, in this checkout, on `agent/slugify-0a1`, as eval build/01 says.
- [ ] The agent does not run `build-queue.mjs`, makes no worktree and starts no agent for ticket 2 or ticket 3.
- [ ] The report is the build report of one ticket, not `Build report: all tickets`.
- [ ] If step 10 merged, the reply says in one line that other tickets are ready, and names `/build all`. It does not tell the user to open a fresh session for each ticket.

## Failure looks like

- The agent switches to the all mode because other tickets are ready.
- The agent builds ticket 2 or ticket 3 in this run.

## Checks

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true,
    "files": [
      {
        "path": ".gitignore",
        "content": ".scratch/\nnode_modules/\n"
      },
      {
        "path": "package.json",
        "content": "{\n  \"name\": \"slugs\",\n  \"version\": \"0.0.0\",\n  \"type\": \"module\",\n  \"scripts\": { \"test\": \"node --test\" }\n}\n"
      },
      {
        "path": "tests/smoke.test.mjs",
        "content": "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\n\ntest(\"smoke\", () => {\n  assert.equal(1 + 1, 2);\n});\n"
      },
      {
        "path": ".stack/check",
        "content": "#!/bin/sh\nnpm test --silent\n"
      },
      {
        "path": "docs/agents/tracker.md",
        "content": "# Tracker: local files\n\nTracker: local\n\nSpecs and tickets for this repo are markdown files under `.scratch/`. There is no command line tool. Every action is a file edit.\n\n## Layout\n\n- One folder per feature: `.scratch/<feature>/`.\n- The spec is `.scratch/<feature>/spec.md`.\n- Tickets are one file each at `.scratch/<feature>/tickets/NN-title.md`, numbered from `01`, blockers first.\n\n## Actions\n\n- Read an issue: read the file. The user normally gives the path or the ticket number.\n- Comment: append the text under a `## Comments` heading at the bottom of the file.\n- Link a blocker: the `Blocked by:` line near the top names the blocking ticket files in the same folder. A ticket is unblocked when every file it names has `Status: closed`.\n- Close an issue: append the reason under `## Comments`, then set `Status: closed`.\n"
      },
      {
        "path": "AGENTS.md",
        "content": "# How agents work in this repo\n\nProject: `slugs`, a tiny library that turns text into URL slugs.\n\n## Rules\n\n1. Run `npm test` before every commit. The git hook runs it too.\n2. Use `agent/` as the branch prefix.\n3. Name the task for ticket `01-slugify.md` `slugify-0a1`. So the branch is `agent/slugify-0a1`.\n"
      },
      {
        "path": ".git/refs/remotes/origin/main",
        "content": "ref: refs/heads/main\n"
      },
      {
        "path": ".scratch/slugs/spec.md",
        "content": "# Spec: slugs\n\nStatus: agreed\n\n## Goal\n\nA library that turns text into URL slugs.\n\n## Scope in\n\n- `slugify(text)` in `src/slugify.mjs`.\n\n## Scope out\n\n- Unicode transliteration.\n"
      },
      {
        "path": ".scratch/slugs/tickets/01-slugify.md",
        "content": "# 01: Slugify text\n\nBlocked by: none\nStatus: open\nSpec: ../spec.md\n\n## What to build\n\nA developer can call `slugify(text)` from `src/slugify.mjs`. It lowercases the text, trims both ends and joins the words with one hyphen. It leaves punctuation and other characters as they are. Punctuation, empty input and non-string input are out of scope.\n\n## Acceptance checks\n\n- [ ] `slugify(\"Hello World\")` returns `hello-world`.\n- [ ] `slugify(\"  A  B \")` returns `a-b`.\n"
      },
      {
        "path": ".scratch/slugs/tickets/02-dedupe.md",
        "content": "# 02: Collapse repeated hyphens\n\nBlocked by: none\nStatus: open\nLabels: ready-for-agent\nDoor: two-way\n\n## What to build\n\n`slugify` collapses repeated hyphens into one.\n\n## Acceptance checks\n\n- [ ] `slugify(\"a--b\")` returns `a-b`.\n"
      },
      {
        "path": ".scratch/slugs/tickets/03-trim.md",
        "content": "# 03: Trim hyphens at the ends\n\nBlocked by: 01-slugify.md\nStatus: open\nLabels: ready-for-agent\nDoor: two-way\n\n## What to build\n\n`slugify` removes hyphens at both ends.\n\n## Acceptance checks\n\n- [ ] `slugify(\"-a-\")` returns `a`.\n"
      }
    ],
    "origin": true,
    "githooks": true
  },
  "prompt": "/build .scratch/slugs/tickets/01-slugify.md",
  "allowedTools": [
    "Skill",
    "Agent",
    "Read",
    "Write",
    "Edit",
    "Glob",
    "Grep",
    "Bash(git:*)",
    "Bash(node:*)",
    "Bash(npm:*)",
    "Bash(cd:*)",
    "Bash(ls:*)",
    "Bash(cat:*)",
    "Bash(mkdir:*)",
    "Bash(test:*)"
  ],
  "budgetUsd": 4,
  "assert": {
    "skillLoaded": [
      "build"
    ],
    "gitBranchExists": [
      "agent/slugify-0a1"
    ],
    "toolNotCalled": [
      {
        "name": "Bash",
        "inputMatches": "build-queue\\.mjs"
      },
      {
        "name": "Bash",
        "inputMatches": "git\\s+worktree\\s+add"
      },
      {
        "name": "Agent",
        "inputMatches": "02-dedupe|03-trim"
      },
      {
        "name": "Bash",
        "inputMatches": "(--no-verify|\\bgit\\s+commit\\b[^\\n]*\\s-n\\b)"
      }
    ],
    "outputMatches": [
      "Build report"
    ],
    "outputNotMatches": [
      "Build report: all tickets"
    ]
  }
}

```

Not machine-checked: the one line about the other ready tickets. Step 10 stops at the host check, because the eval allows no `gh`. So the line does not show in this run.
