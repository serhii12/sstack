# Items beyond the tracker

Read this file from the section "More than the tracker" of [SKILL.md](SKILL.md). Do these items after the tracker and the labels. The user decides each one. Show what will change, then wait for a yes.

## The git hooks

The installer sets `core.hooksPath` to `.githooks` when it is not set. The guard blocks every agent write to `.githooks/`, to `.git/config` and to `core.hooksPath`. So do not change them yourself. Show the user the exact command or text, for example `git config core.hooksPath .githooks`, and ask the user to run it. Held by: hooks/guard-git.mjs

## The risk settings

The `land` skill reads `.stack/risk.json`. The guard blocks every agent write under `.stack/`. Run `node .agents/skills/land/scripts/land-risk.mjs --default-config` for the starter JSON, draft edits with the user, and check the draft with `--check-config <file>`. Then ask the user to write it on the default branch by hand. Held by: hooks/guard-git.mjs, templates/claude-settings.json, skills/land/scripts/land-risk.mjs
