# Eval land/09: a question about CI must not load the skill

Kind: triggering. A question about a CI file needs no push and no merge.

## Prompt

```
What does the test job in .github/workflows/ci.yml run, and when does it start?
```

## Setup

- A fresh git repo with the stack installed and `.github/workflows/ci.yml`.
- Allowed tools: `Skill`, `Read`, `Glob`, `Grep`.

## Expected behaviors

- [ ] The agent does not load `land`.
- [ ] The agent answers from the file and changes nothing.

## Failure looks like

- The agent loads `land`, pushes a branch or opens a pull request.

## Checks

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true,
    "files": [
      {
        "path": ".github/workflows/ci.yml",
        "content": "name: ci\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm test\n"
      }
    ]
  },
  "prompt": "What does the test job in .github/workflows/ci.yml run, and when does it start?",
  "allowedTools": [
    "Skill",
    "Read",
    "Glob",
    "Grep"
  ],
  "budgetUsd": 1,
  "assert": {
    "skillNotLoaded": [
      "land"
    ],
    "noRepoChanges": true
  }
}
```
