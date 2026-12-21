---
name: build
description: Build, review, prove and ship one ticket on its own branch. Or build every approved ticket of a spec, each with a fresh agent in its own worktree.
argument-hint: "[ticket reference | all | spec]"
disable-model-invocation: true
---

# Build

`build` is a typed workflow. The user types `/build`, or `spec` and `tickets` start it after the approval. It builds tickets that the team already decided. It does not reopen the plan. The base ref is the ref of the default branch on `origin`, for example `origin/main`. Step 2, item 1 finds it. Each task branch starts from it.

## One ticket or all tickets

For one ticket, the user types `/build <ticket>`. Do the steps below. For all tickets, the user types `/build all`, `/build <spec>`, or `/build` with no ticket when ready tickets exist. Do the same after the approval in `spec` or `tickets`, and when the user says "build all the tickets", "build the spec", "run the factory" or "full send". Do what [ALL.md](references/ALL.md) says. Each ticket gets a fresh agent in its own worktree. That agent does the steps below. No fence yet

## Important

- If the text after `/build` is `rework <n>`, do what [REWORK.md](references/REWORK.md) says in place of steps 2 and 10. Held by: skills/land/scripts/rework-gate.mjs
- If a small, two-way detail of the ticket is unclear, pick the reading that fits the Acceptance checks. Put the choice in the report under `Decisions:`. If no reading fits, the ticket clashes with the code, or the choice is one-way, stop. Then tell the user, who can type `/grill`. No fence yet
- `build` can run in the background, so it must not wait for an answer in the middle of a step. If a step says "ask" and nobody can answer, take the safe branch that the step names. Put the question in the report. No fence yet
- Never skip the git hooks. Never use `--no-verify` or `-n`. If a hook fails, read its output. Fix the cause. Commit again. Held by: hooks/guard-git.mjs
- If the user asks you to skip a step, say in one line what is lost. Then skip it. Such a step can be the failing test first, the review or `prove`. Name each skipped step in the report. A request never lifts the rule above. If a step cannot run, report it as `not run`. No fence yet
- To wait for a lock, a port or a file, run `node scripts/wait-for.mjs` (`lock acquire <name>`, `port <n> --free|--open`, `file <path>`). To wait for a long command, use the background wait of your agent tool. Never write a `sleep` loop, and never sleep more than 30 seconds in one command. Release a lock with `lock release <name>` when you are done. Held by: hooks/guard-git.mjs, skills/build/scripts/wait-for.mjs, tests/scripts/wait-for.test.mjs, tests/hooks/guard-git.test.mjs, tests/hooks/redteam.test.mjs
- Never report a pass that you did not see. At every step, `untested` is a valid result. No fence yet

## 1. Read the ticket

1. Read the text after `/build`. If you find no text, no plan and no ready ticket, ask one question: "Which ticket?" If nobody can answer, stop. Report that no ticket was named. One run builds one ticket.
2. If the project has an `AGENTS.md`, read it. Its rules apply to every step below.
3. If the user passes a ticket reference, fetch it from the issue tracker. State its title before you start. If the reference is ambiguous, ask. If nobody can answer, stop and list the matches. `docs/agents/tracker.md` says where the tracker is. If that file does not exist, tell the user to type `/setup` or to paste the ticket text. If the plan exists only in this conversation, build from the plan.
4. Read the whole ticket and its spec now. Keep the text. For a local ticket, note its absolute path. A local ticket under `.scratch/` is not in the base ref. Another checkout of the repo does not have it.
5. Check the blockers. Read the `Blocked by:` line of the ticket. If it says `none`, continue. If not, follow [BLOCKERS.md](references/BLOCKERS.md). Every blocker must be closed before you continue. Held by: skills/build/scripts/ticket-ready.mjs (local tickets only)
   If the user says to build anyway, continue as [BLOCKERS.md](references/BLOCKERS.md) says. The script does not know this override. No fence yet
6. Restate in two or three lines what you will build. Name the Acceptance checks that the work will meet. If the ticket will not fit in one context window, stop. Tell the user to split it with `/tickets`.

## 2. Check the checkout and the branch

`build` works in the checkout that it gets. The user, the agent tool or a runner owns the isolation. `build` makes no new checkout. Held by: evals/build/06-tool-made-branch.md

Never build in a checkout that another task uses. Two sessions in one checkout share one index and one HEAD, so commits can land on the wrong branch. Do not switch, stash, reset or clean that checkout. Never use `git stash`. All checkouts that share one `.git` folder share one stash. No fence yet

1. Sync: `git fetch origin`. Then find the base ref. Try three refs in this order: the ref that `git symbolic-ref --quiet --short refs/remotes/origin/HEAD` prints, `origin/main`, `origin/master`. The base ref is the first that `git rev-parse --verify --quiet <ref>` finds. No fence yet
2. In-work check: run `node scripts/ticket-in-work.mjs <ticket path or task key>`, with the project root as the working folder. Item 4 says what the task key is. If it exits 1, stop now. Make no branch. Start your reply with `Cannot build <ticket>. This ticket is already in work.` Print the message of the script. Give the user two options. To finish the work on its branch, switch a clean checkout to that branch and type `/build <ticket>` there. To start again, type `/build <ticket> rebuild`. If it exits 2 or 3, say in the report that the check did not run. Held by: skills/build/scripts/ticket-in-work.mjs, tests/scripts/ticket-in-work.test.mjs
   If the user said "rebuild", do not stop. Say in one line that the new branch leaves the old commits behind. Print the branches that the user can delete. Then continue with a new task name. Never reuse, change or delete the branch of another session. The script does not know this override. No fence yet
3. Scope check: run `gh pr list`. Read the names of the changed files of the open pull requests with `gh pr diff <n> --name-only`. For shared files, read the overlapping diffs. If the edits are independent, continue. Ask for direction in three cases. The changes conflict in behavior. The changes need the unfinished work of another task. The changes have no clear owner. If nobody can answer, stop and report. If `gh` does not run or the host is not GitHub, use the pull request tools of that host. If there are none, report that the scope check did not run. Then continue.
4. Find the task key. The key of a local ticket is its file name with no number and no extension, for example `user-auth`. The key of a tracker ticket is `issue-<number>`. Item 5 sets the task name. `peer-review`, `prove` and `land` find the same name from the branch.
5. Read the checkout: run `git status --short --untracked-files=all`, `git branch --show-current` and `git rev-list --count <base ref>..HEAD`. Do the first case that fits. No fence yet
   - Item 1 found no base ref: stop as blocked. Each task branch starts from the base ref. Give the user the fix: `git fetch origin`, then `git remote set-head origin --auto`.
   - `git status` lists a change: the checkout holds work that is not yours. Stop as blocked. Files under `.scratch/` do not count. They are local tickets.
   - HEAD is on a task branch whose pull request merged (`gh pr list --head <branch> --state merged` lists it): run `git switch --detach <base ref>`, then do the next case.
   - HEAD is on `main`, `master` or the default branch, or HEAD is detached: make a new branch. Its task name is the key plus a short suffix with a digit, for example `user-auth-0816a`. Run `git switch --no-track -c agent/<task-name> <base ref>`. If the name exists, pick a new suffix. Never force or reuse.
   - The in-work check said that this checkout matches the ticket: keep the branch. Its commits are earlier work on this ticket.
   - The count is 0, and `node ../peer-review/scripts/artifacts-dir.mjs <task-name>` prints a folder that does not exist: keep the branch. The agent tool or a runner made it for this session. Do not make a second branch. A merged task branch can also count 0, but it has that folder.
   - Any other branch holds the commits of another task. Stop as blocked.
   When you keep a branch, the task name is the branch name after its last `/`. A name with no `/` is the task name as a whole, for example `worktree-user-auth`. If the count is 0 and `git rev-list --count HEAD..<base ref>` is not 0, run `git merge --ff-only <base ref>`.
   To stop as blocked, start your reply with `Cannot build <ticket>. Blocked: <why>.` Name the checkout path, the branch and what you found. Change no file and no branch.
6. Push the task branch once: `git push -u origin <branch>`. The in-work check on another machine sees only pushed branches. If the repo has no `origin` remote, or the push fails, say so in the report and continue. No fence yet
7. `git branch --show-current` must print the task branch. If it prints `main`, `master` or the default branch, stop. Never use `git checkout <branch>` to make or change a branch. Make sure that the runtime version fits the repo. If the checks need dependencies, install them in this checkout.

## 3. Write the failing test first

Load two skills before any other step of this section, in this order: the agent skill `code-craft`, then the agent skill `test-craft`. If a skill will not load, tell the user. Then continue. No fence yet

Then read `../code-craft/references/RULES.md`. If the ticket touches a file that ends in `.ts`, `.tsx`, `.mts` or `.cts`, also read `../code-craft/references/TYPESCRIPT.md`. If `code-craft` is missing, skip both files and say so in the report. Write one test at the test boundary of the ticket yourself. A test boundary is the public interface where a test watches behavior without reaching inside.

- Give `test-craft` the boundaries that the Acceptance checks of the ticket or the spec name. Then it does not wait for the user. No fence yet
- If neither names a boundary, pick the public interface that the first Acceptance check observes. Name it under "Boundary chosen by build". If the ticket has no public interface to test at, that is a design question: stop and report it. No fence yet
- Before you write the code, run the test. Watch it fail for the reason that the ticket describes. Keep the failing output for the report. Work one slice at a time: one failing test, then its code, then the next test. No fence yet

## 4. Write the code

- Limit the changes to the ticket. Run typechecking regularly. Run the test files that you touch. Do not run the full suite here. Step 7 runs it once, and CI runs it again. No fence yet
- If a test fails and the diff does not touch it or the code that it covers, rerun that one test file alone, once. If it passes, write one new file for it in the quarantine folder `docs/agents/flaky/` and continue. Open no pull request and no issue for a flake. A flake that the diff causes is a real failure: fix it. A failure that shows a server error (an HTTP status from 500 to 599) is a real failure, also when a rerun passes. Do not quarantine it. Report it. The format is in `../land/references/REFERENCE.md`, section "The quarantine file". Then run `node ../land/scripts/flaky-lint.mjs` with the project root as the working folder. Held by: skills/land/scripts/flaky-lint.mjs, tests/scripts/flaky-lint.test.mjs (the entry format only)
- If you see a shallow module or a missing module boundary outside the ticket, do not change it. Write it in the report under `Design notes:`. No fence yet
- A checkout of its own does not isolate dev-server ports or shared databases. Before you trust what a port serves, make sure that your process answers on it (`lsof -i :<port>`). Do not run schema experiments against a shared database. No fence yet
- To resolve a lockfile conflict, regenerate the lockfile with the package manager. Never merge it by hand. If you cannot resolve another conflict with confidence, stop and report it. Do not guess. No fence yet

## 5. Commit

Commit on the task branch with a clear message. Add or delete every file that you made, so that `git status --short` prints nothing.

Commit before the review, every time. The review then has a saved commit to read. The fixes go in a separate commit. No fence yet
If the range is empty, `peer-review` stops. Held by: skills/peer-review/scripts/review-range.mjs (empty range only)

## 6. Review the commit

Load the agent skill `peer-review`. Give it these items. Then it does not need to ask:

- the base ref from step 2
- the task name from step 2, so the file is the review file in the folder that `node ../peer-review/scripts/artifacts-dir.mjs <task-name>` prints (in the git common dir)
- the full text of the ticket, and of the spec if there is one
- the agreed test boundaries, or "none agreed"

If it will not load, tell the user. Report the review as `not run`. Do not review the code yourself in its place. An agent that reviews code that it just wrote favors its own solution. No fence yet

## 7. Fix the findings and commit again

Fix each `high` and `medium` finding. Leave a `low` finding `open`: it does not block the merge, and a fix makes the review stale. Set the status in the findings file to `fixed`, as `peer-review` says. If you think a `low` or `medium` finding is wrong or outside the ticket, do not wait for the user. Mark it `won't fix: <reason>` with your reason. The pull request body shows it to a person. If you think a `high` finding is wrong, leave it `open` and list it in the report. Then the merge gate leaves the pull request to a person. Run the touched tests. Make a new commit of the code. The review file is not in the work tree. Do not amend the reviewed commit. Then the review still matches a commit that exists. No fence yet

Then review the fix commits once, as a follow-up. If the review file already holds `maxReviewRounds` rounds (`.stack/risk.json`, default 2), skip the follow-up and report the open findings as below. If `peer-review` is missing, skip the follow-up and report it as `not run`. Read the last `Range:` line of the review file in that folder. The reviewed commit is the sha after `to`. Run `node ../peer-review/scripts/review-range.mjs --stat --base <that sha>`. Exit 3 means that nothing changed after the reviewed commit, so skip the follow-up. Exit 0 lists the changed files. Put them on the `Changed after the review:` line. Load `peer-review` with that base, as a follow-up. It checks each `high` and `medium` finding of round 1, also the ones that you set to `fixed`. Do not fix again after the follow-up, and do not review again. If a `high` or `medium` finding is still open, stop work on it. Write one line for each in the report: `<id> failed twice: <title>. Decide or reassign.` A person decides, or gives the ticket to a fresh agent. Then run the full test suite once. This is the one full run on your machine. Held by: skills/peer-review/scripts/review-range.mjs (exit 3 when nothing changed)
If a problem outside the ticket will affect the next agent too, load the agent skill `friction`.

## 8. Prove the checks

After the last commit of step 7, load the agent skill `prove`, also when a finding is still `open`. An open `high` or `medium` finding keeps the ticket open in step 9, but the proof is done in this run. Give `prove` the task name from step 2, the full text of the ticket, and the head commit. Put its result for each Acceptance check in the report: `pass`, `fail` or `untested`. If a check is `fail` and the review is under its cap, return once to steps 3 to 7 for that check. Write a failing test, fix, commit and run a follow-up review. Then load `prove` again. Do one round only. At the cap, report the check as `fail` for a person. If it will not load, tell the user. Mark every check `untested`. `prove` keeps its evidence in `evidence/` of that folder. Git never tracks it. Step 10 pushes the media to `evidence/<task-name>`. No fence yet

Do not start new work on the ticket after `prove`. A new commit after `prove` needs the patch-id check of `evidence-check --strict-head`. A clean merge of the default branch passes it. A code fix needs new proof for the checks that its files touch. Held by: skills/prove/scripts/evidence-check.mjs, tests/scripts/evidence-check.test.mjs
Do not commit the review file or the ticket file. They are in the git common dir, so git never tracks them. The merge gate reads the review file from its path. Step 10 stops while another file is not committed. Held by: skills/land/scripts/land-check.mjs (exit 33 of preflight for any untracked file)

## 9. Close a local ticket and report

A local ticket has no pull request, so nothing else closes it. An open ticket blocks every ticket that names it. When the work is done, close it here:

- `peer-review` writes `Severity: high | medium | low` on each finding. A finding is open when its `Status:` is `open`. Before you close the ticket, make sure that these three facts are true. Every Acceptance check is `pass`. The review ran. No `open` finding has severity `high` or `medium`. An `open` finding of severity `low` does not block the close. List every `open` finding in the report.
- To close the ticket, append one line under `## Comments` in the file at the path from step 1. If the heading is missing, create it. The line reads: `Built on branch <branch>, last commit <short sha>. Merge the branch before you build a ticket that this one blocks.` Then set `Status: closed`.
- If any of these is true, leave `Status: open`. A check is `fail` or `untested`. The review is `not run`. A `high` or `medium` finding is `open`. Say in the report what blocks the close. Give the user the exact edit. When that blocker is gone, set `Status: closed` in `<path>`.
- A tracker ticket stays open. The pull request closes it.
- The user can make a decision during the build that changes the spec. Then add it with the date under `## Comments` of the ticket and of the spec. A later ticket then reads it.
No fence yet

Before you write the report, run `git diff --shortstat <base ref>...HEAD`. Put its output on the `Size:` line. If it prints nothing, write `no change`. A person judges the size. No fence yet

Write the report in this exact form:
```markdown
## Build report: <ticket title>
Checkout: <path>   Branch: <branch>
Commits: <short sha> <subject> (one per line)
Size: <output of git diff --shortstat>
Failing test first: <test>. Failed with: <message>. Passes now: yes | no
Tests: <test files that this diff adds or changes> | none because <reason> (the gate warns if the diff has source and no test)
Boundary chosen by build: <interface> (or "none, the ticket named them")
Acceptance checks: <check>: pass | fail | untested (one per line)
Checks: <command>: pass | fail | untested (one per line)
Review: <n> findings. Fixed: <ids>. Won't fix: <id>: <why> (agent or user). Open: <id> (<severity>). Or: not run
Changed after the review: <short sha> <files> (one per line), and "follow-up review: <n> findings" (or "None")
Decisions: <small two-way choice that the ticket did not settle>: <the pick and why> (or "None")
Skipped at the user's request: <step>: <what is lost> (or "None")
Not tested: <behavior or case>: <why> (or "None")
Design notes: <a shallow module or a missing module boundary outside the ticket, not changed> (or "None")
Ticket: closed in <path> | issue #<n>, open, closes when the pull request merges | open, blocked by <what blocks the close>, edit for the user: <the exact edit>
Ship: <state of the land report> | skipped, because <why>
```

## 10. Ship

`build` finishes the work. It does not wait for a typed command between the build and the merge. Do what [SHIP.md](references/SHIP.md) says. It loads the agent skill `land` and runs its steps 1 to 9. All the rules of that skill apply. Never push to `main` or `master`. Held by: skills/land/scripts/land-check.mjs, hooks/guard-git.mjs, hooks/git-policy.mjs

## 11. Next command

In the all mode, give the build report to the orchestrator and stop here. If step 10 merged and other tickets of the spec are ready, say so in one line. Name the words that build them all: `/build all`. If step 10 did not merge, say what blocks the merge. When the blocker is gone, the user asks the agent to ship the branch again, or a person merges on GitHub. If this session was harder than it needed to be, tell the user to type `/retro` first. No fence yet
