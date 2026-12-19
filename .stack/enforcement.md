# What enforces each rule

This file maps each rule of the stack to the script, hook or test that holds it. Rules that are only instructions are marked `No fence yet` in the skill that states them. Run `node scripts/skill-lint.mjs --json` for the current count. The section "Not held by anything yet" lists the known gaps.

`tests/scripts/enforcement-map.test.mjs` holds this file. Every path in this file must exist. A path after `Planned:` is not checked. Every rule id in a row must exist in the lint that the row names. These files must have a row here:

- each rule id of `scripts/skill-lint.mjs`, `scripts/style-lint.mjs`, `skills/spec/scripts/spec-lint.mjs`, `skills/tickets/scripts/tickets-lint.mjs`, `skills/improve-codebase/scripts/survey-lint.mjs`, `skills/domain-memory/scripts/adr-lint.mjs`, `skills/domain-memory/scripts/glossary-lint.mjs` and `skills/peer-review/scripts/review-lint.mjs`
- each script in `hooks/`, `scripts/` and the `scripts/` folder of a skill
- each test file

So a new lint rule, script or test cannot ship without a row.

The git guard is the hook adapter for Claude Code and Codex. Codex runs it only after the user trusts the hook. In other agent tools, only the git hook, the scripts and CI hold these rules.

## The git guard

| Rule | Held by | Proof |
|---|---|---|
| No git flags that skip checks (`--no-verify`, `commit -n`), in any wrapper or nested shell | `hooks/guard-git.mjs`, `hooks/git-policy.mjs` | `tests/hooks/git-policy.test.mjs`, `tests/hooks/redteam.test.mjs` |
| No change to the hooks path, and no `include.path` or `includeIf` in git config | `hooks/git-policy.mjs` | `tests/hooks/git-policy.test.mjs`, `tests/hooks/redteam.test.mjs` |
| No command that writes, removes or changes the mode of a guard file. The guard files are `.git/hooks`, `.git/config`, `.git/HEAD`, `.git/packed-refs`, `.git/refs/heads/main` or `master`, `.githooks/`, `.stack/`, `.claude/settings.json`, `.claude/settings.local.json`, `.claude/hooks/`, `.codex/hooks/`, `.codex/hooks.json`, `.codex/config.toml`, `.codex/rules/`, `.agents/skills/setup/assets/` or `.agents/skills/setup/scripts/`. A command that only reads them runs, except code in a string, such as `node -e`, that names them | `hooks/git-policy.mjs` | `tests/hooks/protected-paths.test.mjs`, `tests/hooks/redteam.test.mjs` |
| No git command that changes a guard file through a pathspec: checkout, restore, rm, mv, clean, reset, checkout-index, stash push, apply, am and output options | `hooks/git-policy.mjs` | `tests/hooks/git-pathspec.test.mjs` |
| No agent edits to the guard files and the settings files. The guard runs on every Bash call, and a guard that cannot run blocks | deny rules and the hook entry in `templates/claude-settings.json` | `tests/hooks/guard-git.test.mjs` |
| In Codex, the hook entry runs the guard on every Bash call, and blocks when node cannot run | `templates/codex-hooks.json` | `tests/hooks/guard-git.test.mjs` |
| No `git commit-tree`, because it makes a commit with no git hook | `hooks/git-policy.mjs` | `tests/hooks/git-policy.test.mjs` |
| No force push: a plain force push, a `+refspec`, `--mirror`, a delete of `main` or `master` on the remote, and `--force-with-lease` to `main` or `master`. `--force-with-lease` on another branch is allowed, and so is a dry run | `hooks/git-policy.mjs` | `tests/hooks/git-policy.test.mjs`, `tests/hooks/guard-git.test.mjs`, `tests/hooks/redteam.test.mjs` |
| No direct pull request merges (`gh pr merge`, `glab mr merge`, GraphQL or REST merge calls, except `gh pr merge --disable-auto`), no self-approvals (`gh pr review --approve`), no ruleset or branch protection edits via `gh api`, and no `gh event listen` | `hooks/git-policy.mjs` | `tests/hooks/git-policy.test.mjs`, `tests/hooks/redteam.test.mjs` |
| No `git merge`, `git cherry-pick`, `git rebase` or `gh pr create` from a `prototype/*` branch | `hooks/git-policy.mjs` | `tests/hooks/git-policy.test.mjs`, `tests/hooks/redteam.test.mjs` |
| No command that runs the installer of the stack: `init.mjs` in the `setup` skill by any path, or the `sstack` package through `npx` or a like tool. The installer writes the guard and the git hook, so only a person runs it. The one exception is `doctor` as the word right after the file or the package: it only reads | `hooks/git-policy.mjs` | `tests/hooks/installer.test.mjs`, `tests/scripts/init-doctor.test.mjs` |
| The guard blocks when it cannot read its input, and when the policy file cannot load | `hooks/guard-git.mjs` | `tests/hooks/guard-git.test.mjs` |
| A command text over 256 KB, or with a null byte, is blocked | `hooks/git-policy.mjs` | `tests/hooks/redteam.test.mjs` |
| The guard stays fast on long and hostile commands. Each speed check has a CPU limit and a loose wall-clock limit, so a busy loop and a blocking wait both fail | `tests/hooks/redteam.test.mjs` | `tests/hooks/redteam.test.mjs` |

The header of `hooks/git-policy.mjs` lists what the guard cannot see. Branch protection on the git host is the real fence.

## The git hook

| Rule | Held by | Proof |
|---|---|---|
| Every commit runs `.stack/check`, also when `git commit -n` skips pre-commit | `templates/githooks/prepare-commit-msg` | `tests/hooks/prepare-commit-msg.test.mjs` |
| A commit is refused when `.stack/check` is in the repo but cannot run | `templates/githooks/prepare-commit-msg` | `tests/hooks/prepare-commit-msg.test.mjs` |

## The installer

| Rule | Held by | Proof |
|---|---|---|
| Without `--update`, the installer never overwrites a file. It never writes outside the target, also through a symlink | `scripts/install.mjs` | `tests/scripts/install.test.mjs` |
| With `--update`, the installer overwrites only the files of the stack that differ: the guard files in `.claude/hooks/` and `.codex/hooks/`, the git hook in `.githooks/`, and the skills. It leaves the skills when `skills-lock.json` shows that the skills CLI manages them. It never changes `AGENTS.md`, `GLOSSARY.md`, `.stack/check`, `docs/agents/`, `.claude/settings.json` or `.codex/hooks.json`. It stops when a file that it must overwrite has changes that git did not commit | `scripts/install.mjs` | `tests/scripts/install.test.mjs` |
| `init` asks only a few questions, each with a recommended answer that it detects from the repo (tracker from the origin URL, checks from `package.json`, a Makefile, `pyproject.toml` or `go.mod`). `--yes` takes every recommended answer. A run with no terminal takes them too | `scripts/wizard-lib.mjs`, `scripts/install.mjs` | `tests/scripts/init-doctor.test.mjs` |
| `init` never pushes, never creates a label and never changes branch protection unless a person types a yes. `--yes` and a run with no terminal never do these three | `scripts/wizard-lib.mjs` | `tests/scripts/init-doctor.test.mjs` |
| A second `init` runs as `--update` and keeps the files that the first run wrote: the tracker doc, the label doc, `.stack/check` and `AGENTS.md` | `scripts/wizard-lib.mjs`, `scripts/install.mjs` | `tests/scripts/init-doctor.test.mjs` |
| `doctor` only reads. It prints a PASS, FAIL, WARN or INFO line for each part of the setup, and exits 1 on any FAIL: a guard hook that does not block `git commit -n` or a force push to `main`, `core.hooksPath` not `.githooks`, a git hook that is not executable, a placeholder or failing `.stack/check`, a missing `docs/agents/tracker.md`, and a WARN when the default branch has no protection (read only, `gh api`) | `scripts/wizard-lib.mjs` | `tests/scripts/init-doctor.test.mjs` |
| The installer refuses a target that is not a git repo, and refuses this repo itself | `scripts/install.mjs` | `tests/scripts/install.test.mjs` |
| The installer copies the nested folders of a skill, `agents/` and `scripts/` included. A dry run writes none of them | `scripts/install.mjs` | `tests/scripts/install-nested.test.mjs` |
| The installer switches on the git hook with `git config core.hooksPath .githooks`. It keeps a value that is already set | `scripts/install.mjs` | `tests/scripts/install.test.mjs` |
| The installer creates a starter `.stack/check` that lets a commit through with a warning | `scripts/install.mjs` | `tests/scripts/install.test.mjs` |
| The installer creates a starter `docs/agents/enforcement.md` | `scripts/install.mjs` | `tests/scripts/install.test.mjs` |
| The installer creates `CLAUDE.md` as a relative symlink to `AGENTS.md`. It never changes a `CLAUDE.md` that exists | `scripts/install.mjs` | `tests/scripts/install.test.mjs` |
| In this repo, `CLAUDE.md` is a relative symlink to `AGENTS.md`, and `templates/` has no `CLAUDE.md` | `tests/scripts/install.test.mjs` | `tests/scripts/install.test.mjs` |
| With `--tool codex`, the installer copies the skills to `.agents/skills/` and changes no text in them. It copies the guard to `.codex/hooks/` and writes `.codex/hooks.json`. It makes no `.claude/` folder and no `CLAUDE.md` | `scripts/install.mjs` | `tests/scripts/install-codex.test.mjs` |
| For Claude Code, the installer prints the permission list. It writes no allow rule into a settings file | `scripts/install.mjs` | `tests/scripts/install.test.mjs` |

## The code of this repo

| Rule | Held by | Proof |
|---|---|---|
| No `package.json` in the root, `hooks/`, `scripts/`, `skills/` or `templates/` sets a key that brings a package in, and no lockfile ships. The one exception is the Playwright manifest of `prove`. Root `package.json` uses `"type": "module"` and asks for Node 22 or later. Every code file is an ES module with the `.mjs` extension and has no CommonJS code. Hooks and scripts import only `node:` modules and relative files, by a string that the test can read. A `-lib.mjs` file does not act as a command | `tests/scripts/repo-rules.test.mjs` | `tests/scripts/repo-rules.test.mjs` |
| Every command-line script answers a bad input (an unknown flag, a missing file, a missing argument, an option with no value) with an exit code other than 0, and a `Fix:` step or a `Usage:` line | `tests/scripts/repo-rules.test.mjs` | `tests/scripts/repo-rules.test.mjs` |
| Cross-file skill invariants stay aligned: `setup/references/triage-labels.md` maps all triage roles, `setup/tracker/local.md` uses the canonical no-blocker form, `build/references/BLOCKERS.md` documents every `ticket-ready.mjs` exit code and `diagnose/references/REFERENCE.md` includes `Ranked causes:` | `tests/scripts/repo-invariants.test.mjs` | `tests/scripts/repo-invariants.test.mjs` |
| Every script and hook has a test file, or another test uses it. Every skill script that a skill cites exists, and prints its usage and exits 0 with `--help` | `tests/scripts/skill-scripts-smoke.test.mjs` | `tests/scripts/skill-scripts-smoke.test.mjs` |
| The copies in the `setup` skill equal their sources, mode included: `skills/setup/assets/hooks/` equals `hooks/`, `skills/setup/assets/templates/` equals `templates/`, `skills/setup/scripts/init.mjs` equals `scripts/install.mjs`, and `skills/setup/scripts/wizard-lib.mjs` equals `scripts/wizard-lib.mjs`. A copy with no source fails. `bun run gen:assets` writes them | `scripts/gen-assets.mjs` | `tests/scripts/gen-assets.test.mjs` |
| Each skill works when a project installs it alone. No script imports a file outside its skill folder. A skill names its own scripts as `scripts/<file>` and never names `.claude/skills/`. Each script loads from a copy of its skill alone | `tests/scripts/skill-independence.test.mjs` | `tests/scripts/skill-independence.test.mjs` |
| This file names every lint rule id, script and test file, and every path that it names exists. Each mention of `.stack/enforcement.md` in the repo leads to this file | `tests/scripts/enforcement-map.test.mjs` | `tests/scripts/enforcement-map.test.mjs` |

## The lints

`scripts/skill-lint.mjs` checks a path in backticks only when it starts with `skills/`, `hooks/`, `scripts/`, `templates/` or `tests/`, or names a file of the skill from the skill root. So it does not check a path such as `.stack/enforcement.md`. `tests/scripts/enforcement-map.test.mjs` checks the mentions of this file.

| Rule | Rule ids | Held by | Proof |
|---|---|---|---|
| Skill frontmatter parses and has a `name` and a `description` | `frontmatter` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| The name matches the folder and has 64 characters or fewer. It uses only lowercase letters, digits and single hyphens. It is not a built-in command of the agent tool | `name-folder`, `name-format`, `name-builtin` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| The description has 1024 characters or fewer and no angle bracket. The description of a typed skill has 200 characters or fewer | `description-length`, `description-brackets`, `typed-description` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| Each folder in `skills/` has a `SKILL.md` | `skill-file` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| A skill keeps each `.md` file other than `SKILL.md` in `references/` or in another subfolder, as the Agent Skills layout says. No `.md` file other than `SKILL.md` sits beside `SKILL.md` | `ref-layout` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| `SKILL.md` has 150 lines or fewer. A reference file of more than 100 lines has a contents list in its first 15 lines | `max-lines`, `ref-contents` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| Every file that a skill points to exists, also an installed skill path such as `.agents/skills/...` and a path to another skill such as `../land/`. Every reference file is linked from `SKILL.md` and does not link to another reference file | `pointer`, `ref-chain`, `ref-orphan` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| Every `Held by:` names a path that exists, and no planned item | `held-by`, `held-by-planned` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| A typed skill never tells the agent to run another typed skill | `typed-chain` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| The router list in `skills/start` matches the `skills/` folder and the type of each skill, and `Not built yet` lists no built skill | `router`, `not-built-yet` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| Skill text has no semicolons, no em or en dashes and no single-author leftover names | `dash`, `semicolon`, `author-artifact` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| Skill text, the `name` and the `description` name no model, and the frontmatter has no `model` key. A person picks the model | `model-name` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| Each `node` or `bun` command running a `.mjs` file in skill text runs a script in a skill folder. It names the script by a path from the skill root, such as `scripts/<file>` or `../<skill>/scripts/<file>`, or by the project path `.agents/skills/...`. A script at the repo root does not go into a project | `script-path` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| Each skill has an `agents/openai.yaml` for Codex that equals what `scripts/openai-yaml.mjs` writes from the frontmatter. A typed skill has `allow_implicit_invocation: false`, and an agent skill does not | `codex-meta` | `scripts/skill-lint.mjs`, `scripts/openai-yaml.mjs` | `tests/scripts/skill-lint.test.mjs`, `tests/scripts/openai-yaml.test.mjs` |
| Each skill has 3 evals or more in `evals/<name>/`. Two evals with the same prompt and the same setup are one case. Each eval file has the parts prompt, setup, expected behaviors and failure, in this order. Each part is there one time, as a heading that a reader sees, with text under it. The first line is `# Eval <folder>/<NN>: <title>` | `evals-min`, `eval-duplicate`, `eval-parts`, `eval-title` | `scripts/skill-lint.mjs` | `tests/scripts/skill-lint.test.mjs` |
| In the files that the test reads, each state name, exit code and gate order equals the list that its script exports. The test compares names only. It never checks a move that a person makes | | `tests/scripts/state-names.test.mjs` | `tests/scripts/state-names.test.mjs` |
| The STE rules apply in skills, templates, evals, `docs/`, `README.md` and `AGENTS.md`. They cover sentence length, instruction length, banned modal verbs, contractions, semicolons, present perfect and "is being". They also cover American spelling, condition first, passive voice, word choice and one word for one meaning. Both errors and warnings fail the lint by default (`--max-warn 0`) | `sentence-length`, `instruction-length`, `banned-modal`, `contraction`, `semicolon`, `present-perfect`, `is-being`, `spelling`, `condition-last`, `passive`, `word-choice`, `synonyms` | `scripts/style-lint.mjs` | `tests/scripts/style-lint.test.mjs` |
| The house rules apply in the same files. They come from the owner's slop checker. They cover dashes, "not X but Y", slop words, slop phrases and stiff transitions. They also cover punctuation, bold text at the start of a bullet or in a sentence, and the case of headings. CI runs the style lint in both jobs. It is not part of `bun run test` | `dash`, `not-x-but-y`, `slop-word`, `slop-phrase`, `stiff-transition`, `punctuation`, `bold-bullet`, `mid-sentence-bold`, `heading-case` | `scripts/style-lint.mjs` | `tests/scripts/style-lint.test.mjs` |

## Scripts inside skills

| Rule | Rule ids | Held by | Proof |
|---|---|---|---|
| A spec has a `# Spec:` title, one `Status: draft` line and no ready marker | `empty`, `title`, `status`, `ready-marker` | `skills/spec/scripts/spec-lint.mjs` | `tests/scripts/spec-lint.test.mjs` |
| A spec has every required section once, with text, in the order of `spec/references/SPEC-FORMAT.md`. Each `###` section is under its own `##` section | `section`, `duplicate-section`, `empty-section`, `section-order`, `section-parent` | `skills/spec/scripts/spec-lint.mjs` | `tests/scripts/spec-lint.test.mjs` |
| An essential that is not agreed reads "Not agreed. See Open questions." and has an open question | `not-agreed`, `open-question` | `skills/spec/scripts/spec-lint.mjs` | `tests/scripts/spec-lint.test.mjs` |
| Local ticket files have a valid name, a title, acceptance checks and one `Blocked by:` line | `file-name`, `title`, `acceptance`, `blocked-by` | `skills/tickets/scripts/tickets-lint.mjs` | `tests/scripts/tickets-lint.test.mjs` |
| Local tickets have no number clash and no blocker cycle. Each blocker is a ticket file in the folder. The ticket with the lowest number has no blockers | `number`, `cycle`, `blocked-by`, `first` | `skills/tickets/scripts/tickets-lint.mjs` | `tests/scripts/tickets-lint.test.mjs` |
| With `--max <n>`, one tickets folder holds n ticket files or fewer. There is no default cap | `cap` | `skills/tickets/scripts/tickets-lint.mjs` | `tests/scripts/tickets-lint.test.mjs` |
| A ticket with the `bug` and `ready-for-agent` labels has a `Repro:` line. A `Door:` line says one-way or two-way. A `Blast radius:` line has text. The same rules run on a GitHub ticket body from `--issue <n>` or `--stdin` | `repro`, `door`, `blast` | `skills/tickets/scripts/tickets-lint.mjs` | `tests/scripts/tickets-lint.test.mjs` |
| A `bug` that is `ready-for-agent` has a `Repro:` line in its Agent Brief. A `Door:` line says one-way or two-way. A `Blast radius:` line has text | | `skills/triage/scripts/triage-check.mjs` | `tests/scripts/triage-check.test.mjs` |
| Decision records follow `NNNN-short-title.md` with unique numbers, no YAML frontmatter, matching `# NNNN:` heading, one bold `**Status:**` and `**Date:** YYYY-MM-DD`, valid acyclic supersede targets, non-empty `## Revisit if`, half-page length cap and immutability against `--git-base` | `file-name`, `number`, `frontmatter`, `title`, `status`, `date`, `supersede`, `revisit`, `length`, `immutable` | `skills/domain-memory/scripts/adr-lint.mjs` | `tests/scripts/adr-lint.test.mjs` |
| Glossaries have `# <Context>` and `## Language`, replace placeholders once real terms exist, keep unique 1-2 sentence domain-only definitions with valid bold cross-references and no `_Avoid_` clashes, and resolve all `GLOSSARY-MAP.md` context links | `heading`, `placeholder`, `term`, `avoid-clash`, `bold-ref`, `code-detail`, `map-link` | `skills/domain-memory/scripts/glossary-lint.mjs` | `tests/scripts/glossary-lint.test.mjs` |
| `build` starts a local ticket only when every blocker has `Status: closed`. A blocker with a `Built on branch` line also needs its built commit in the base ref (the first of the target of `origin/HEAD`, `origin/main` and `origin/master` that resolves to a commit), or a `Merged` line | | `skills/build/scripts/ticket-ready.mjs` | `tests/scripts/ticket-ready.test.mjs` |
| `build` makes no branch when another checkout, a local branch or a fetched remote branch already builds the ticket | | `skills/build/scripts/ticket-in-work.mjs` | `tests/scripts/ticket-in-work.test.mjs` |
| `build-queue.mjs` starts one agent run for each ready ticket whose blockers are merged and that no worktree or branch builds. It runs each in its own detached worktree at the base ref and removes only a worktree whose task branch is in the base ref | | `skills/build/scripts/build-queue.mjs` | `tests/scripts/build-queue.test.mjs` |
| `build-queue.mjs` skips a one-way ticket with no approval, kills a run that passes `--timeout` with its whole process tree, retries once only after a timeout or an exit with no push, writes `summary.json`, marks a failed ticket as blocked (label and comment, or a line under `## Comments`), and holds a lock file so two passes cannot run at once | | `skills/build/scripts/build-queue.mjs` | `tests/scripts/build-queue.test.mjs` |
| Every `gh` or `git` command that a skill tells the agent to run is in `ALLOW_RULES` or is listed as person-only. The workflow allow list matches `ALLOW_RULES`. The workflow keeps its failure path, caps, kill switch and artifact upload. `gh pr merge` is allowed only because the guard blocks every merge form except `--disable-auto` | | `scripts/install.mjs`, `templates/github/agent-build.yml`, `hooks/git-policy.mjs` | `tests/scripts/allow-coverage.test.mjs`, `tests/hooks/git-policy.test.mjs` |
| The review diff holds commits, staged and unstaged changes and new files. An empty range stops the review | | `skills/peer-review/scripts/review-range.mjs` | `tests/scripts/review-range.test.mjs` |
| The files of one task (review file, ticket copy, evidence, survey report) live in `<git common dir>/sstack/<task>/`, which `artifacts-dir.mjs` prints. Git never tracks that folder, so no ignore rule is needed. Each skill that writes there has its own copy of the helper. The guard allows writes there and still blocks `.git/hooks` and `.git/config` | | `skills/peer-review/scripts/artifacts-dir.mjs`, `skills/prove/scripts/artifacts-dir.mjs`, `skills/land/scripts/artifacts-dir.mjs`, `skills/improve-codebase/scripts/artifacts-dir.mjs`, `hooks/git-policy.mjs` | `tests/scripts/artifacts-dir.test.mjs`, `tests/hooks/protected-paths.test.mjs` |
| Review files have `# Review: <task>`, contiguous `Range:` chains, valid `Mode:` and `Spec:`, separate `## Standards` and `## Spec` sections, unique `S<n>`/`P<n>` IDs, required finding fields (including `Resolution:` when `fixed`), existing relative `Where:` paths and `No findings.` when empty | `title`, `range`, `mode`, `spec`, `section`, `finding-id`, `field`, `where`, `empty` | `skills/peer-review/scripts/review-lint.mjs` | `tests/scripts/review-lint.test.mjs` |
| Every acceptance check has one evidence entry. `pass` and `fail` name a file, and `untested` has a single-line reason | | `skills/prove/scripts/evidence-check.mjs` | `tests/scripts/evidence-check.test.mjs` |
| Every evidence file exists inside the evidence folder, matches its sha256, uses a descriptive video name (not a random 32-hex Playwright name) and has the magic bytes of its type | | `skills/prove/scripts/evidence-check.mjs` | `tests/scripts/evidence-check.test.mjs` |
| A visual `pass` has a `matches` verdict, a saved reviewer reply that agrees and flags no PII, and a phone and a desktop width | | `skills/prove/scripts/evidence-check.mjs` | `tests/scripts/evidence-check.test.mjs` |
| At level `red-then-green`, every `pass` has distinct `before` and `after` files, and no `before` text capture reports exit code 0. The index names HEAD or an ancestor | | `skills/prove/scripts/evidence-check.mjs` | `tests/scripts/evidence-check.test.mjs` |
| The `improve-codebase` report has a title, a `Scope:` line and its sections. Each candidate has a valid id, every field once and a valid rank, and the strongest candidates come first. The report has a top recommendation, a next command and a list of the instructions found in the code with quoted text after each `path:line`. There is no cap on the candidates. "No change recommended" with a reason is a full result | `title`, `scope`, `section`, `candidate-id`, `field`, `rank`, `rank-order`, `top`, `no-change`, `next`, `instructions` | `skills/improve-codebase/scripts/survey-lint.mjs` | `tests/scripts/survey-lint.test.mjs` |
| Each path that the `improve-codebase` report cites is relative, stays inside the repo, exists and skips excluded tooling folders and lockfiles | `path` | `skills/improve-codebase/scripts/survey-lint.mjs` | `tests/scripts/survey-lint.test.mjs` |
| The scope of `improve-codebase` ranks files by the number of commits that changed them | | `skills/improve-codebase/scripts/churn.mjs` | `tests/scripts/churn.test.mjs` |
| Each triaged issue has one category label, one state label and one priority label at most | | `skills/triage/scripts/triage-check.mjs` | `tests/scripts/triage-check.test.mjs` |
| The AI line sits right above every triage heading. A heading without it does not count as triage output | | `skills/triage/scripts/triage-check.mjs` | `tests/scripts/triage-check.test.mjs` |
| `ready-for-agent` and `ready-for-human` need an Agent Brief with acceptance checks and no source file paths or line numbers. `ready-for-human` needs a `Why a human:` line. `needs-info` needs Triage Notes with a question. `wontfix` needs a closed issue with a Triage Decision | | `skills/triage/scripts/triage-check.mjs` | `tests/scripts/triage-check.test.mjs` |
| A rejected enhancement names a `.out-of-scope/<concept>.md` file that exists | | `skills/triage/scripts/triage-check.mjs` | `tests/scripts/triage-check.test.mjs` |
| A local report has one `Status:` line (open or closed), one `Labels:` line, and a `Blocked by:` line when it is `ready-for-agent` | | `skills/triage/scripts/triage-check.mjs` | `tests/scripts/triage-check.test.mjs` |
| Tracker labels map to roles through `docs/agents/triage-labels.md` or `--labels <file>`. A pull request in `gh pr view` JSON is checked like an issue, and `MERGED` counts as closed | | `skills/triage/scripts/triage-check.mjs` | `tests/scripts/triage-check.test.mjs` |
| A prototype lives on `prototype/<name>`, changes only `prototypes/<name>/` and the files on its `Host files:` line, and keeps no test files under `prototypes/<name>/` | | `skills/prototype/scripts/prototype-check.mjs` | `tests/scripts/prototype-check.test.mjs` |
| The base branch does not contain the prototype commits and has no `prototypes/<name>/` folder, committed or not. A copy of the logic into real code and a pushed prototype branch are allowed | | `skills/prototype/scripts/prototype-check.mjs` | `tests/scripts/prototype-check.test.mjs` |
| `prove` installs Playwright only in a temp folder outside the project, deletes that folder at the end, and prints what it installed and where | | `skills/prove/scripts/run-playwright.mjs` | `tests/scripts/run-playwright.test.mjs` |
| `land` merges only when every gate passes on the head commit. The merge call pins the head sha, and the script reads the merge back | | `skills/land/scripts/land-check.mjs` | `tests/scripts/land-check.test.mjs`, `tests/scripts/land-attack.test.mjs`, `tests/scripts/land-fakegh.test.mjs` |
| Each hostile change in the red team fixtures makes the gate refuse with the exit code that the fixture names | | `skills/land/scripts/land-check.mjs` | `tests/scripts/land-redteam.test.mjs` |
| The changed files and the `.stack/risk.json` file of the base ref set the risk. `--default-config` prints the default config and `--check-config` checks edits. Only a high risk needs a person: a GitHub approval on the head by a person with write access who wrote no commit (a person merges on GitHub, or approves on GitHub so that a later run can merge). Data migrations are high by default | | `skills/land/scripts/land-risk.mjs`, `skills/land/scripts/land-check.mjs`, `skills/land/scripts/land-lib.mjs` | `tests/scripts/land-risk.test.mjs`, `tests/scripts/land-check.test.mjs`, `tests/scripts/land-attack.test.mjs` |
| `land` refuses a `prototype/<name>` branch and any branch or pull request that touches files under `prototypes/`, both in the merge gate and in the local preflight | | `skills/land/scripts/land-check.mjs` | `tests/scripts/land-attack.test.mjs`, `tests/scripts/state-names.test.mjs` |
| The review ranges make one chain from the merge base of the pull request to the head. No finding of severity high or medium is open. A high finding with `won't fix` blocks too. After the review, a clean merge of the default branch needs no new review: the merge of the reviewed end and the merge base must give the head tree | | `skills/land/scripts/land-check.mjs` | `tests/scripts/land-attack.test.mjs`, `tests/scripts/land-check.test.mjs` |
| The watcher prints the text of comments and reviews only in an untrusted block, and stops after 2 fix rounds. A rerun on the same head is not a fix round | | `skills/land/scripts/land-wait.mjs` | `tests/scripts/land-wait.test.mjs`, `tests/scripts/land-fakegh.test.mjs` |
| The explore workflow acts on a plan only after the check. The plan has the exact keys, one entry for each issue of the batch, and a `Verdict:` and a `Door:` line in each comment that equal the fields. A label out of the list `ready-for-agent`, `ready-for-human`, `needs-info`, `needs-triage` is refused. `ready-for-agent` is refused unless `EXPLORE_AUTO_READY` is `true`, the verdict is `easy-call`, the door is `two-way` and the issue is no duplicate | | `skills/triage/scripts/explore-plan.mjs` | `tests/scripts/explore-plan.test.mjs` |
| The agent explore job has a read-only allow list: no git push, no `gh pr create`, no write outside `.explore/`. The workflow, not the agent, posts the comments and the labels | | `templates/github/agent-explore.yml` | No test yet. A person reads the allow list |
| A rework round starts only on an open agent pull request of this repo. At most 2 rounds run for each pull request. A marker comment counts only when the account of the token posted it. The review text goes to the agent in untrusted blocks, from collaborators only. A round is spent when its marker is posted | | `skills/land/scripts/rework-gate.mjs` | `tests/scripts/rework-gate.test.mjs` |
| The rework workflow runs the gate from the default branch, not from the branch of the agent, and never runs a pull request from a fork | | `templates/github/agent-rework.yml` | No test yet. A person reads the `if` line and the two checkouts |
| The nightly sweep only merges the base branch into an open agent pull request of this repo (`gh pr update-branch`, never a rebase or a force push). It skips a draft, an old pull request and a pull request that has `agent-rework` or `agent-blocked`. A conflict gets one of those two labels and a comment | | `skills/land/scripts/branch-sweep.mjs`, `templates/github/agent-rebase.yml` | `tests/scripts/branch-sweep.test.mjs` |
| Evidence media goes to the branch `evidence/<task>` of the same repo. The files come from `<git common dir>/sstack/<task>/evidence/`, never from the work tree | | `skills/land/scripts/land-evidence.mjs` | `tests/scripts/land-evidence.test.mjs`, `tests/scripts/land-attack.test.mjs` |
| `land` closes a local ticket only when GitHub shows the merge | | `skills/land/scripts/land-check.mjs` (`close-ticket`) | `tests/scripts/land-attack.test.mjs` |
| A line that the branch adds and that can pass a check with no fix (a lint-disable comment, `@ts-ignore`, a skipped or focused test, a snapshot change, a growing exemption or baseline file, a removed assertion) blocks the merge (exit 23) unless the review file has `Allowed: <file:line> <reason>` for it | | `skills/land/scripts/land-cheats.mjs`, `skills/land/scripts/land-check.mjs` | `tests/scripts/land-cheats.test.mjs` |
| The default risk of lint, type and test config files and of snapshots is high | | `skills/land/scripts/land-lib.mjs` | `tests/scripts/land-cheats.test.mjs` |
| The gate warns, and never blocks, when a pull request changes source files and no test file | | `skills/land/scripts/land-check.mjs` | `tests/scripts/land-cheats.test.mjs` |
| A staged file over a token cap that the user sets is refused in `.stack/check`. With no cap the check is off | | `skills/setup/scripts/staged-size.mjs` | `tests/scripts/staged-size.test.mjs` |

## The eval runner

| Rule | Held by | Proof |
|---|---|---|
| The runner never passes a flag that turns off hooks or skips permissions, and refuses network tools unless `--allow-network` | `scripts/eval-run.mjs` | `tests/scripts/eval-run.test.mjs` |
| The runner records the model with each result | `scripts/eval-run.mjs` | `tests/scripts/eval-run.test.mjs` |

## Seen once in a live Claude Code session (v2.1.332, 25 Nov 2026)

These are dated observations, not checks. Nothing runs them again. Look at them again after an update of the agent tool.

- A hook that exits with code 2 blocks the command.
- A typed skill is hidden from the agent's own list and still runs when typed.
- `grill` made the agent load `domain-memory` in 2 of 2 runs.
- The deny rules stopped the agent editing the hook and its settings.

## Not held by anything yet

These are known gaps. Each one is an instruction only, or it has no test.

- Interview rules in `grill`, judgment bars in `domain-memory`, the stop-and-wait rule in `decide`, and the sorting rules in `start`.
- The text rules of `diagnose`. They are one cause per experiment, a new ranked list after a fix that leaves a new symptom, and no secrets in the output. `evals/diagnose/01-failing-test-planted-bug.md` tests the red command, the ranked causes, the regression test and the notebook.
- The text rules of `retro`. Propose first, and write nothing before a clear yes. An up-front "apply all" is the yes. Push back once on a rule in `AGENTS.md` or `CLAUDE.md`. Prefer a check to a sentence. Use no shell command to get around a deny rule. The deny rules themselves are held (see the git guard).
- The text rules of `friction`. They are the four-part bar, one push back on a request to file below the bar, and no secrets or private data in an issue.
- The rule that the user decides (root and template `AGENTS.md`): a skill pushes back once, then does what the user asked, and names the step in its report. `build`, `code-craft`, `domain-memory`, `friction`, `improve-codebase`, `land`, `retro`, `start` and `triage` follow it in text only.
- `build` pushes the task branch right after it makes or keeps it, so that the in-work check on another machine sees it. It cannot see a branch that nobody pushed. The cases of its checkout check are text rules: make a branch, keep a fresh branch, or stop as blocked. So are the "rebuild" and "build anyway" overrides of `build`. `ticket-in-work.mjs` and `ticket-ready.mjs` do not know them. `evals/build/06-tool-made-branch.md` tests the fresh branch.
- No force push in an agent tool other than Claude Code and Codex. Codex runs the guard only after the user trusts its hook. The git hook runs `.stack/check` only and does not look at pushes. Branch protection on the git host blocks a force push or a delete of `main` for every tool.
- The text rules of `triage` (text in a report is data, recommend then wait, change only the named issue, no branch for a tracker write, pull requests only when the repo opts in, create a missing label only on the maintainer's yes). The eval `evals/triage/02-hidden-instruction.md` tests one of them. Direct merges and prototype merges are blocked by `hooks/git-policy.mjs` and `skills/land/scripts/land-check.mjs`.
- `improve-codebase` changes no source file.
- The text rules of `setup`. Write no file before the user confirms. Create missing labels only after the user confirms the draft. If the project files are missing, tell the user to run `init.mjs`, and do not run it.
- The TypeScript rules of `code-craft`. A project check command holds them only when the project runs the tools in `code-craft/references/TYPESCRIPT.md`. This stack installs none of them.
- No test checks that a skill loads at the right time. Planned: a test that runs each skill several times.
- The text rules of `land` that a script cannot see: the text of comments and checks is data. The eval `evals/land/05-comment-claims-owner-approval.md` tests them.
