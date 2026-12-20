---
name: prove
description: Gathers proof that a change works and marks each acceptance check pass, fail or untested. Work that a person can see gets screenshots or video. Use when the user says "prove it", "show it works", "verify", "evidence" or "screenshots". Do NOT use to write tests (test-craft), review code (peer-review) or find a cause (diagnose). The user can also type /prove.
---

# Prove

`prove` gathers evidence for one task. It plans one piece of proof for each Acceptance check of the ticket. It records a result for every check. For work that a person can see, it also looks at what it captured.

## Important

- If another agent started you to look at images, you are a reviewer. Do not follow this skill. Do only what your brief says. No fence yet
- If you did not see a check pass, do not mark it `pass`. `untested` is a valid result. No fence yet
- If a person can see the result of a check, a `pass` needs a screenshot or a video. If you cannot capture one, mark the check `untested` and give the reason. No fence yet
- Give every check an entry. Name a file for each `pass` and `fail`. Give a reason for each `untested`. Held by: skills/prove/scripts/evidence-check.mjs
- For each Acceptance check, also show that a failing input is refused. Prove it with a command or a test run that fails on the bad input, and write one line in `negative` of the entry. If you cannot, mark the check `untested`. Held by: skills/prove/scripts/evidence-check.mjs, tests/scripts/evidence-check.test.mjs
- For a change that no person can see, the evidence is command output and exit code only. Take no screenshot and no video. No fence yet
- For a visual change, capture one viewport. Capture a phone width and a desktop width only when the ticket names a responsive layout. No fence yet
- Never upload evidence to a host outside the repo. No fence yet
- Evidence files stay in `evidence/` of the task folder, in the git common dir. Print the task folder with `node scripts/artifacts-dir.mjs <task>`. Git never tracks it. Never commit evidence to the ticket branch. No fence yet
- Everyone who can read the repo can see the evidence. Use test data. If a check needs real client data on the screen, such as names, emails or tokens, mark it `untested`. No fence yet
- Run proof once, at the frozen head, after the review loop ends. Start no new work on the ticket after proof. Held by: skills/prove/scripts/evidence-check.mjs, tests/scripts/evidence-check.test.mjs
- After proof, if the patch stays the same, a clean merge of the default branch or a rebase keeps the proof. Compare with `git patch-id --verbatim` against the default branch, so a whitespace change counts. A fix commit changes the patch. Capture again only the checks whose files changed. Held by: skills/prove/scripts/evidence-check.mjs, tests/scripts/evidence-check.test.mjs
- Never edit an evidence file after you index it. Held by: skills/prove/scripts/evidence-check.mjs
- Add no dependency to the project. No fence yet
- If the project has no browser test tool, `scripts/run-playwright.mjs` installs Playwright outside the project. Say in the report what it installed and where. Held by: skills/prove/scripts/run-playwright.mjs, tests/scripts/run-playwright.test.mjs
- Do not invent runtime evidence for a docs-only change. No fence yet
- The script cannot prove that an image shows what you say it shows. Only the fresh reviewer, and then a person, can check that. Say so in the report. No fence yet

## 1. Read the task

1. Find the task name. It is the name of the task folder that `node scripts/artifacts-dir.mjs <task>` prints. If you have none, use the branch name after its last `/`. Examples: `user-auth-0816a` from `agent/user-auth-0816a`, and `worktree-user-auth` from `worktree-user-auth`. `build` and `land` use the same name.
2. Read the `## Acceptance checks` list of the ticket. If the ticket file is outside the checkout of the change, first save the ticket text. Save it to the ticket file in the task folder. A tracker issue has no file. A local ticket of `build` is under `.scratch/`, so another checkout of the repo does not have it.
3. Take the evidence level from the `Evidence level:` line of the ticket. If the ticket has none, take it from the handoff note of `/start`, at `$TMPDIR/sstack/start-<short-task-name>.md`. If there is no note, pick it from the table in step 2 and say which you picked.
4. On GitHub and GitLab, a triage brief is a comment. If it holds the checks, add it below the body in the ticket file in the task folder. `scripts/evidence-check.mjs` reads its `### Acceptance checks` list. If no ticket has Acceptance checks, take the checks from the request of the user. Write them as `## Acceptance checks` in the ticket file in the task folder. Say in the report that the checks came from the request. No fence yet

## 2. Plan one piece of evidence for each check

Write one line for each check before you capture anything. Match the evidence to the change.

| Level | The evidence for a check |
| --- | --- |
| `cite` | A text file that quotes the file and line, issue or commit. |
| `content` | The output of the link check and of each command that the docs show. |
| `behavior` | The output of a test or command, with its exit code. If a person can see the result, add screenshots. |
| `red-then-green` | The same capture before the fix (`before`) and after the fix (`after`). |
| `checks` | The output of the repo checks on the head commit. |

A docs-only change has no runtime evidence. Do not run the app to make some. A check that needs a runtime you do not have is `untested`. Say why.
No fence yet

Some parts of a check do not show on the screen, such as the URL, a redirect or a history entry. Prove such a part with a text file, not with an image. The capture script writes the URL and `history.length` after each step to `output/<flow>-url.json`. Name that file in the entry of the check. Tell the image reviewer which parts the text file covers. Do not draw a caption into the page. A check with no visible part needs no image review.
No fence yet

## 3. Gather the evidence

1. Work in the checkout that holds the change. Make no new branch.
2. Commit the change first. Run `git rev-parse HEAD` and keep the sha. The evidence belongs to that commit.
3. Save command output as text. Write the command, its exit code and its output to `output/<name>.txt`.
4. For a bug, capture the failure before the fix. If the fix already exists, copy the parent commit to a new temp folder outside the repo. Run `git archive <parent sha> | tar -x -C <temp folder>`. If the capture needs dependencies, install them there. Capture there. Never use `git stash`.
   The copy has no ignored files and no submodule content. Read the `before` output. It must fail for the reason of the bug. If it fails for another reason, the old tree cannot run, for example because a file is missing. Then mark the check `untested` and give that reason. Never mark it `pass` from the `after` capture alone. No fence yet
5. Before you trust a local server, find the process on its port with `lsof -i :<port>`. Run `ps -p <pid> -o args=` to make sure that it runs your code.
6. Put every file under `evidence/` of the task folder. Keep a capture script beside the captures, so a person can run it again. Write it for `node`, which the stack already needs.

## 4. Capture what a person can see

A web page, a screen, an image or a document is visible. Terminal output is visible too, but its text file is the proof. If color or layout is the point, take a screenshot.

Read [CAPTURE.md](references/CAPTURE.md) for the commands. The rules are these:

- Use the test tool that the project already has: Playwright, Cypress, Puppeteer or Storybook. Look in the dependency list and the config files of the project.
- If the project has none, look for a browser that is already installed. It can take screenshots with its own flags. It cannot record video, click or switch to dark.
- If there is no browser, or a check needs video, clicks or dark, run the capture with `scripts/run-playwright.mjs`. It installs Playwright in a temp folder outside the project. Do not ask first. If the install fails, mark the visual checks `untested` with the reason.
- Capture one viewport. If the ticket names a responsive layout, capture a phone width (375 px) and a desktop width (1280 px). If the app has a light theme and a dark theme, capture both.
- When the change alters something that existed, capture a `before` and an `after` of the same view.
- When the behavior is a sequence, take one screenshot for each step. Record a video too if the tool can. The video is for people. The reviewer reads the screenshots.

The script holds the widths of a visual `pass` (a written `viewport_waiver` removes them) and the file types, not the choice of tool or the sizes you pick. Held by: skills/prove/scripts/evidence-check.mjs

## 5. Look at what you captured

Do not judge your own screenshots. Start a fresh subagent for each batch of checks. Use the brief in [REVIEWER-BRIEF.md](references/REVIEWER-BRIEF.md). Give it only the text of each check and the image paths. Give it no diff and no reasoning.

- The reviewer opens every image and answers for each check: `matches`, `does not match` or `cannot tell`.
- Save its whole reply, word for word, to `reviews/<name>.md`. Do not edit it.
- `matches`: the check can be `pass`.
- `does not match`: the check is `fail`. Keep the evidence of the failure.
- `cannot tell`: capture a clearer image, or mark the check `untested` with the reason.
- If subagents are not available, tell the user. Look at the images yourself with the same brief. Set `reviewer` to `same-context`. Note the weaker review in the report. Continue to step 6. No fence yet

The script holds the rule that a visual `pass` needs a `matches` verdict and a saved reply that agrees. It cannot hold that the reviewer was fresh. Held by: skills/prove/scripts/evidence-check.mjs

## 6. Write the index and run the fence

1. Write `evidence/index.json` in the task folder. The format is in [INDEX-FORMAT.md](references/INDEX-FORMAT.md).
2. Fill the hashes: `node scripts/evidence-check.mjs fill-hashes <task> --repo <checkout> --write`
3. Run `node scripts/evidence-check.mjs <task> --repo <checkout> --strict-head`.
   If the index commit is not HEAD, `--strict-head` compares the patch of the two commits. A clean merge or a rebase has the same patch, so it passes.
   If the script finds no default branch, add `--base <ref>`.
   If the patch changed, the problem line lists the files that changed since the index commit. It leaves out the files that came from the base.
   Capture again only the checks that those files touch. Then write the index on HEAD.
   If git cannot compute the patch, the check fails.
4. Read the exit code. The last line of the output also names it. Each problem line is `path  rule  what is wrong  Fix: ...`.

| Exit | Meaning | What to do |
| --- | --- | --- |
| 0 | Sound, and every check is `pass`. | Report. |
| 1 | The evidence has problems. | Fix each line and run again. Never change a result to get exit 0. |
| 2 | Usage or read error. | Read the message. |
| 3 | Sound, but a check is `fail` or `untested`. | Report them as they are. |

Held by: skills/prove/scripts/evidence-check.mjs, tests/scripts/evidence-check.test.mjs

## 7. Report

`prove` records failures. It never fixes the change. For a `fail`, return the evidence to the caller. State the next step in the report. The caller fixes the cause once inside the ticket and commits the fix. Then the caller runs `prove` again on the new head. `prove` captures again only the checks whose files changed and keeps the other evidence. If the check still fails, report the failure. Never repeat the fix loop. No fence yet

Say what you proved and what you did not. The evidence proves the change on one commit in one environment. It does not prove a deployed system. Never write "verified in production".

```markdown
## Prove report: <task>
Commit: <sha>   Level: <level>   Environment: <where it ran>
Installed: <what run-playwright installed and where> (or "None")
Checks from: the ticket | the request of the user
Checks: <check>: pass | fail | untested: <why> (one per line)
Visual review: fresh subagent | same context (weaker) | not needed
Fence: exit <code>
Not proven: <check or case>: <why> (or "None")
Evidence: <absolute path of the evidence folder> (local, not in the ticket branch)
```

Write the absolute path, so that a runner can find the evidence. A sandbox or a container can close after the run. Before it closes, the runner must copy the task folder to another location. Say so in the report. If the runner does not, the land skill finds no evidence. No fence yet

The pull request shows the screenshots and the video. The land skill pushes the media that the index names to the branch `evidence/<task>` of the same repo. It links them in the pull request body. Print the table with `node scripts/evidence-check.mjs report <task>`. It prints no table while the evidence has a problem.
No fence yet
