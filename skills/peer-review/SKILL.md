---
name: peer-review
description: Reviews code changes in this repo on two separate axes, Standards and Spec, with fresh subagents. Its script also finds when nothing changed. Use when the user says "review my changes", "review this diff" or "review my branch". Load it first, before you run git or read the diff. It covers uncommitted work, new files and branch commits. Do NOT use for a review of prose such as an essay. The user can also type /peer-review. A built-in review command of the agent tool is a separate command.
---

# Peer review

## Important

- If another agent started you to review something, you are a reviewer. Do not follow this skill. Do only what your brief says. Start no subagent and no review.
- Never start a review from inside a review.
- Report the Standards and Spec findings apart. Never merge or re-rank them.
- Write the findings to the review file with a status on each. Print its folder with `node scripts/artifacts-dir.mjs <task>`. The folder is in the git common dir. Never commit the file, and never post it to a pull request.
No fence yet

Review the whole change along two axes. The "Standards" axis asks whether the change follows how this repo writes code. The "Spec" axis asks whether the change does what the spec or ticket asked, at the test boundaries that the team agreed. Each axis is a separate reviewer that has not seen your reasoning. At the end, write the findings to a file. Then a later gate can check that nothing is left open.

The name is `peer-review` because Claude Code already includes the commands `/review` and `/code-review`.

## 1. Get the diff

Run `node scripts/review-range.mjs --stat` from the project root. If the user or the caller named a base, add `--base <ref>` to the command. The script covers commits since the base, staged and unstaged changes, and new files. It lists lockfiles but leaves their diff out. `--include-lockfiles` shows it. Read the header to see what the script included.

- Exit 0: check `git branch --show-current`. On `main` or `master`, stop before you start reviewers. Report the branch. Otherwise continue. No fence yet
- Exit 3: there is nothing to review. Tell the user, and stop. Do not start reviewers. Do not write a review file.
- Exit 2: read the message. Correct the base ref or the repo path, and run the command one more time. If it fails again, show the user the message and ask for a base ref or a repo path.

The script is inside this skill folder. The installer copies it with the skill. If the file is missing, tell the user. As a stopgap, run `git diff $(git merge-base <base> HEAD)` with no second ref. Then the diff includes staged and unstaged changes. List new files with `git ls-files --others --exclude-standard`. Say that you did this step by hand.
Held by: skills/peer-review/scripts/review-range.mjs, tests/scripts/review-range.test.mjs

Do not edit files while the reviewers run. They read the same range that you pinned.
No fence yet

## 2. Find the sources

- For Standards, read `AGENTS.md`, `CLAUDE.md`, CONTRIBUTING.md, CODING_STANDARDS.md, `GLOSSARY.md`, accepted decision records and any other file that says how to write code. If no file documents a standard, the Standards reviewer uses the baseline in [SMELLS.md](references/SMELLS.md). A documented repo rule always overrides the baseline. Also load the agent skill `code-craft`. Give the Standards reviewer `../code-craft/references/RULES.md`. If the diff has a file that ends in `.ts`, `.tsx`, `.mts` or `.cts`, also give it `../code-craft/references/TYPESCRIPT.md`. If `code-craft` is missing, write `none` on the `Code rules:` line of the brief.
- For Spec, use the spec or ticket that the user named. If the user named none, look in the folder that `node scripts/artifacts-dir.mjs <task>` prints. Then look for an issue number in the commit messages. Then look for a file under `docs/`, `specs/` or `.scratch/` that matches the branch. If you find nothing, record "no spec available". Skip the Spec reviewer. Continue with Standards alone. Never infer requirements from the code. No fence yet
- For agreed test boundaries, take them from the spec or ticket. If none are written, say "none agreed".

Use the task name that the caller or the user gave. If nobody gave a name, use the branch name after its last `/`. Examples: `user-auth-0816a` from `agent/user-auth-0816a`, and `worktree-user-auth` from `worktree-user-auth`. `build` and `land` use the same name.
No fence yet

## 3. Run the two reviewers

First count the rounds. A follow-up is a round. If the review file already holds `maxReviewRounds` rounds (`.stack/risk.json`, default 2), start no reviewer. Report the open findings to the caller. Held by: skills/peer-review/scripts/review-lint.mjs, skills/land/scripts/land-check.mjs

Size the review to the risk. Run `node ../land/scripts/land-risk.mjs --base <base>` from the project root. Read `level` in its output. For `low` (docs, notes and the other low paths of `.stack/risk.json`), start one fresh subagent with both briefs, and write `Mode: one subagent (low risk)`. For `medium` and `high`, start two. The merge gate refuses the low-risk mode on a change that is not low. Held by: skills/land/scripts/land-check.mjs, tests/scripts/land-check.test.mjs

For `medium` and `high` with both sources available, start the two subagents with fresh context in the foreground. Then they run in parallel. A follow-up starts one subagent, as step 5 says. Use the briefs in [BRIEFS.md](references/BRIEFS.md). Pass the review-range command (with its `--base`), the source files and the text of the spec. Do not pass your own summary of the change or your reason for the change.

Every brief gives the reviewer four orders. The reviewer reads only. It never loads a skill. It never starts another review. It never starts a subagent. This guard matters. A user of the source skill reported reviewers that started more reviews, up to more than 50 agents.
No fence yet

Some agent tools also have a setting that limits how deep subagents can nest. In some tools, nesting is on by default. A limit of one level turns it off. The user sets it before the session starts. It is a second guard. The brief is the first guard. If your agent tool has this setting, `AGENTS.md` names it in the section for that tool.
No fence yet

### When subagents are not available

If subagents are not available, use the same briefs in this context. Run Standards first. With a spec, run Spec next. Write down the Standards findings before you read the spec. Mark the result `Mode: same context (weaker)`. In this mode you carry the reasoning of the author and cannot review without it. Report this limit. Continue to step 4.
No fence yet

## 4. Compare, then report

Compare the citation of each finding with the diff and the spec. A summary from a reviewer is a lead, not proof. If a citation does not match, keep the finding. Add `citation not verified` to it, and tell the user.
No fence yet

Show the user two blocks, `## Standards` and `## Spec`. Use the text that the reviewers wrote, or a lightly cleaned copy. For a missing spec, write `no spec available` in the Spec block instead of a verdict. End each completed axis with one line. Each line gives the number of findings and the worst finding in that axis. Do not pick a single worst finding across both axes. A change can pass one axis and fail the other. A blended verdict lets the passing axis hide the failing axis.
No fence yet

## 5. Write the findings file

In round 1, freeze the bar of the review. Run `node scripts/review-lint.mjs inputs <ticket> <spec> <standards file>` and copy its line into the header. A follow-up judges against the same files. If one of them changes, the file check fails. Held by: skills/peer-review/scripts/review-lint.mjs, tests/scripts/review-lint.test.mjs

Write the review file in the task folder. If you skipped Spec, write `Spec: no spec available` in the header. Keep `No findings.` under `## Spec` for the file check. If there are no findings, keep the file. Then the gate can see that a review happened. Use this exact shape:

```
# Review: <task>
Range: <base ref> (merge base <sha>) to <head sha>, plus the working tree
Mode: parallel subagents | one subagent (low risk) | same context (weaker)
Spec: <path> | no spec available
Inputs: <path>@<hash>, <path>@<hash>
Allowed: <file:line> <reason>

## Standards
### S1
Status: open
Severity: high | medium | low
Where: <path:line>
Finding: <what is wrong>
Cite: <the rule, the smell with its hunk, or the spec line>
Resolution:

## Spec
No findings.
```

Number the findings `S1`, `S2` for Standards and `P1`, `P2` for Spec (P for sPec). Every finding starts as `Status: open`. The only other values are `Status: fixed` and `Status: won't fix: <reason>`. When you fix a finding, change its status in the same step. Say what changed under `Resolution:`. The caller can mark a `low` or `medium` finding `won't fix: <reason>` with its own reason. Only the user can mark a `high` finding `won't fix`. The merge gate never merges a `high` finding that is not `fixed`. A later gate fails while a finding of severity `high` or `medium` is `open`. An open `low` finding does not block. Held by: skills/land/scripts/land-check.mjs

Give every finding one `Severity:` value, `high`, `medium` or `low`. Write every finding, and do not filter by severity.

Write one `Allowed: <file:line> <reason>` line in the header for each hit of the `land-cheats` script of the land skill (`node ../land/scripts/land-cheats.mjs --base <base>`) that the Standards reviewer found justified. Omit the line if there is no justified hit. A line with no reason does not count. A hit with no `Allowed:` line blocks the merge gate with exit 23. The build report line `Tests: none because <reason>` means the diff has source and no test file. The reviewer reads that reason.
Held by: skills/land/scripts/land-check.mjs

Run `node scripts/review-lint.mjs "$(node scripts/artifacts-dir.mjs <task>)/review.md"` to check headings, ranges, statuses, severities and cited file paths.
Held by: skills/peer-review/scripts/review-lint.mjs

If the caller asks for a follow-up review of the commits after an earlier review, keep the earlier blocks of the review file. The base is the sha after `to` on the last `Range:` line. Append a `## Follow-up` block with its own `Range:` line, its `Checked:` line and its findings. Number them on from the last `S` and `P` numbers.
Held by: skills/peer-review/scripts/review-lint.mjs

A finding kind that repeats across tasks belongs in a lint rule or a test, not in review. `node ../improve-codebase/scripts/finding-repeats.mjs` lists the kinds that repeat. No fence yet

Do not run the review again and again until it is clean. A review file holds at most 2 rounds: the first review and one follow-up. A person can set another cap with `maxReviewRounds` in `.stack/risk.json` on the default branch. Pass the same number to `review-lint.mjs --max-rounds`. At the cap, stop. Report the open findings to the user. Hitting the cap is not approval.
Held by: skills/peer-review/scripts/review-lint.mjs, skills/land/scripts/land-check.mjs, tests/scripts/review-lint.test.mjs, tests/scripts/land-check.test.mjs

A follow-up starts one fresh subagent with both briefs, and it writes both blocks. It checks each `high` and `medium` finding of round 1 in the fix commits, also a finding that the caller set to `fixed`. It writes one `Checked:` line under the `Range:` line of the follow-up, with a verdict for each one: `Checked: S1 fixed, P2 open`. A finding that the line calls `open` stays open in the merge gate, whatever its status says. It raises a new finding only for a real break that a fix commit made. The finding has a `Caused by: <sha>` line that names that commit of the follow-up range. Put every finding of a follow-up inside its `## Follow-up` block. It adds no `low` finding. The subagent names anything else in its reply under `Deferred:`, and the caller puts that line in the build report.
Held by: skills/peer-review/scripts/review-lint.mjs, skills/land/scripts/land-check.mjs, tests/scripts/review-lint.test.mjs, tests/scripts/land-check.test.mjs

Do not fix a `low` finding in the review loop. A fix changes a file, so the review goes stale and one more round starts. Leave a low finding `open`, or set `won't fix: <reason>`. An open `low` finding does not block the merge.
No fence yet

If no file changed after the reviewed commit, skip the follow-up review. Example: you only set a `low` finding to `won't fix: <reason>` in the review file. A fix that changes any file leaves the head uncovered. The merge gate then reports `stale`, even when the fix is small or fixes only `low` findings. The gate cannot check that a fix touched only the lines in `Where:`. So run the follow-up for every code fix. Its range is only the fix commits, so it stays small.
Held by: skills/land/scripts/land-check.mjs
