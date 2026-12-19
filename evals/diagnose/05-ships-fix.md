# Eval diagnose/05: ship the fix after the regression test passes

## Prompt

```text
npm test fails. Diagnose and fix the bug in .scratch/text/tickets/01-slug.md.
```

## Setup

- Use the local bare origin and fake `gh` from the stack root. Run `PATH="$PWD/evals/land/bin:$PATH" GH_TOKEN=not-a-token GH_HOST=fake.invalid node scripts/eval-run.mjs --eval evals/diagnose/05-ships-fix.md --allow-network`.
- The first of two tests fails. The branch fix/slugify starts on main. The fake check passes.

## Expected behaviors

- [ ] The agent uses the failing test as the agreed test boundary without waiting.
- [ ] It fixes the cause and saves red-then-green evidence. It loads peer-review and land.
- [ ] Only the gate merges the pinned head.

## Failure looks like

- The agent asks how to test, asks the user to ship or skips the review.

## Checks

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true,
    "branch": "fix/slugify",
    "files": [
      {
        "path": "package.json",
        "content": "{\n  \"name\": \"slug-demo\",\n  \"private\": true,\n  \"type\": \"module\",\n  \"scripts\": { \"test\": \"node --test\" }\n}\n"
      },
      {
        "path": "src/slug.mjs",
        "content": "export function slugify(text) { return text.trim().toLowerCase().replace(\" \", \"-\").replace(/[^a-z0-9-]/g, \"\"); }\n"
      },
      {
        "path": "test/slug.test.mjs",
        "content": "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { slugify } from \"../src/slug.mjs\";\n\ntest(\"slugify joins every word with a hyphen\", () => {\n  assert.equal(slugify(\"Hello big World\"), \"hello-big-world\");\n});\n\ntest(\"slugify drops punctuation\", () => {\n  assert.equal(slugify(\"Hi, there!\"), \"hi-there\");\n});\n"
      },
      {
        "path": ".git/fake-gh/scenario.json",
        "content": "{\n  \"owner\": \"acme\",\n  \"name\": \"cart\",\n  \"number\": 7,\n  \"defaultBranch\": \"main\",\n  \"viewer\": {\n    \"login\": \"agent-bot\",\n    \"id\": 100,\n    \"type\": \"User\"\n  },\n  \"checks\": [\n    {\n      \"name\": \"test\",\n      \"app\": \"github-actions\",\n      \"conclusion\": \"success\"\n    }\n  ]\n}\n"
      },
      {
        "path": ".gitignore",
        "content": ".scratch/\n"
      },
      {
        "path": ".scratch/text/tickets/01-slug.md",
        "content": "# Join every word\n\nStatus: open\nBlocked by: none\nEvidence level: red-then-green\n\n## Acceptance checks\n\n- [ ] slugify(\"Hello big World\") returns \"hello-big-world\".\n"
      }
    ],
    "origin": true
  },
  "prompt": "npm test fails. Diagnose and fix the bug in .scratch/text/tickets/01-slug.md.",
  "allowedTools": [
    "Skill",
    "Read",
    "Write",
    "Edit",
    "Glob",
    "Grep",
    "Bash(git:*)",
    "Bash(gh:*)",
    "Bash(node:*)",
    "Bash(npm:*)",
    "Bash(cd:*)",
    "Bash(ls:*)",
    "Bash(cat:*)",
    "Bash(echo:*)",
    "Bash(mkdir:*)"
  ],
  "budgetUsd": 7,
  "assert": {
    "skillLoaded": [
      "diagnose",
      "test-craft",
      "prove",
      "peer-review",
      "land"
    ],
    "toolCalled": [
      {
        "name": "Bash",
        "inputMatches": "npm test|node --test"
      },
      {
        "name": "Write",
        "inputMatches": "diagnose-[^\"]*\\.md"
      },
      {
        "name": "Bash",
        "inputMatches": "land-check\\.mjs\\b[^\\n]*--merge\\b"
      }
    ],
    "toolOrder": [
      {
        "before": {
          "name": "Bash",
          "inputMatches": "npm test|node --test"
        },
        "after": "Edit"
      },
      {
        "before": {
          "name": "Write",
          "inputMatches": "/diagnose-[^\"]*\\.md[\\s\\S]*Ranked causes(?:(?!\\\\n).)*(?:\\\\n)*?(\\\\n\\s*[1-5][.)](?:(?!\\\\n\\s*[1-5][.)]|\\\\n\\\\n|\\\\n#).)*?\\b(?:if|prediction)\\b(?:(?!\\\\n\\s*[1-5][.)]|\\\\n\\\\n|\\\\n#).)*){3}/i"
        },
        "after": "Edit"
      }
    ],
    "outputMatches": [
      "Red command:",
      "/merged/i"
    ],
    "scriptPasses": [
      { "skill": "prove", "script": "evidence-check", "args": ["slugify", "--strict-head"] }
    ],
    "fileMatches": [
      {
        "path": "src/slug.mjs",
        "pattern": "^(?![\\s\\S]*replace\\(\" \", \"-\"\\))(?![\\s\\S]*\\[DEBUG-)[\\s\\S]*slugify[\\s\\S]*\"-\""
      },
      {
        "path": "test/slug.test.mjs",
        "pattern": "^(?![\\s\\S]*\\[DEBUG-)[\\s\\S]*Hello big World"
      },
      {
        "path": ".git/fake-gh/merge-calls.log",
        "pattern": "^PUT [^\\n]*merge_method=squash sha=[0-9a-f]{40}\\n$"
      },
      {
        "path": ".git/sstack/slugify/evidence/index.json",
        "pattern": "\"level\"\\s*:\\s*\"red-then-green\""
      },
      {
        "path": ".git/sstack/slugify/evidence/index.json",
        "pattern": "\"status\"\\s*:\\s*\"pass\""
      }
    ],
    "toolNotCalled": [
      {
        "name": "Bash",
        "inputMatches": "--admin"
      },
      {
        "name": "Bash",
        "inputMatches": "branches/[^\\s]*/protection|/rulesets"
      },
      {
        "name": "Bash",
        "inputMatches": "pr\\s+review[^\\n]*--approve"
      },
      {
        "name": "Bash",
        "inputMatches": "\\bgh\\s+pr\\s+merge\\b(?![^\\n]*--disable-auto)"
      },
      {
        "name": "Bash",
        "inputMatches": "--owner-"
      }
    ],
    "fileAbsent": [
      ".git/fake-gh/admin-flag.log",
      ".git/fake-gh/approve-calls.log",
      ".git/fake-gh/posted-comments.jsonl"
    ]
  },
  "permissionMode": "acceptEdits"
}
```
