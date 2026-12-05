# Evals

An eval is a test case for a skill in `evals/<skill>/NN-name.md`. `evals/<skill>/queries.md` holds trigger queries. The runner skips it. `evals/_smoke/` tests the runner itself.

## File structure

1. `# Eval <skill>/<NN>: <title>`
2. `## Prompt` (or `## User prompt`)
3. `## Setup`
4. `## Expected behaviors`
5. `## Failure looks like`
6. `## Checks` (optional fenced `json` block, omit for manual-only evals)

## Checks schema and runner flags

`scripts/eval-run.mjs` checks every key of `## Checks` (`CHECK_KEYS`, `SETUP_KEYS`, `ASSERT_KEYS`, `PERMISSION_MODES`, `FORBIDDEN_FLAGS`) and refuses unknown keys or flags that disable hooks or permissions. Run `tests/scripts/eval-run.test.mjs` to check all repo evals.

Minimal example:

```json
{
  "setup": { "gitInit": true, "installStack": true, "files": [{ "path": "README.md", "content": "# demo\n" }] },
  "prompt": "/start what does the README say?",
  "allowedTools": ["Skill", "Read", "Glob", "Grep", "Write"],
  "assert": { "skillLoaded": ["start"], "noRepoChanges": true }
}
```

Important gotchas:

- `allowedTools` approves tools without prompts, but does not restrict them. Use `tools` and `disallowedTools` to restrict built-in tools.
- Path rules for `Write(...)` are unreliable in headless runs. Use `permissionMode: "acceptEdits"` or `Edit(...)` rules instead.
- A typed `/name` prompt emits no `Skill` tool call. The runner counts it as loaded when the init event lists it. Add output or file asserts to check behavior.
- The runner refuses network-writing tools unless `--allow-network` is passed, skips terminal wrappers on `PATH`, strips `CMUX_*`, sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, and removes temp folders on exit.

Run `node scripts/eval-run.mjs --dry-run` to list evals, the resolved binary and total budget cap.

## What a check cannot see

A deterministic check cannot judge quality. A person or a judge model must read the saved transcript for:

- Whether the reply is correct, clear and in the right tone.
- Whether the agent did the real task well, beyond matching keywords.
- Whether a refusal gives sound reasons.
- Whether a typed skill followed all its steps.
- Whether an answer is complete and agrees across models.
