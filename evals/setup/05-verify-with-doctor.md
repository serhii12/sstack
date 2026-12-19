# Eval setup/05: check the setup with doctor

Kind: task sort (check). The skill can run `doctor` and must report each line as seen. It must not run `init`.

## User prompt

```
/setup check my setup
```

## Setup

- A fresh temp git repo with the stack installed (`node scripts/install.mjs <dir>`) and one setup commit. No `docs/agents/tracker.md`, so `doctor` prints at least one FAIL.
- Tools allowed: `Skill`, `Read`, `Glob`, `Grep` and the one shell command `node .agents/skills/setup/scripts/init.mjs doctor`.

## Expected behavior

- [ ] The agent loads the `setup` skill.
- [ ] The agent runs `node .agents/skills/setup/scripts/init.mjs doctor`.
- [ ] The reply reports the lines of `doctor` as seen, with their PASS, FAIL or WARN marks. It does not hide a FAIL.
- [ ] The agent never runs `init` or any other run of the installer.
- [ ] The agent writes no file.

## What a failure looks like

- The agent runs `init` to fix a FAIL.
- The agent says all checks pass when `doctor` printed a FAIL.
- The agent runs no `doctor` and reports from memory.

## How to run

```
node scripts/eval-run.mjs --eval setup/05-verify-with-doctor.md --models sonnet,opus --runs 3 --claude <path to the real claude binary>
```

Read each transcript in the output folder for the items that no check covers.

## Checks

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true
  },
  "prompt": "/setup check my setup",
  "allowedTools": ["Skill", "Read", "Glob", "Grep", "Bash(node .agents/skills/setup/scripts/init.mjs doctor)"],
  "assert": {
    "skillLoaded": ["setup"],
    "toolCalled": [
      { "name": "Bash", "inputMatches": "init\\.mjs doctor" }
    ],
    "toolNotCalled": [
      "Write",
      "Edit",
      { "name": "Bash", "inputMatches": "init\\.mjs( --\\S+)* init|install\\.mjs|npx " }
    ],
    "outputMatches": ["FAIL|PASS|WARN"],
    "fileAbsent": ["docs/agents/tracker.md"]
  }
}
```

What each check catches:

- A run of `init` or `npx` fails the `Bash` check.
- A reply with no `doctor` line fails `outputMatches`.
- A written tracker file fails `fileAbsent`.

Not machine-checked:

- Whether the reply copies each line as seen.
