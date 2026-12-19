# Software factory

`skills/build/scripts/build-queue.mjs` starts `/build` for each ready ticket. A person or a scheduler runs it. The agent never runs it.

## What the runner does

For each pass, the runner does these steps:

1. Read `docs/agents/tracker.md`. It supports the local and GitHub trackers. For any other tracker it stops with a message.
2. List the ready tickets.
   - Local: each file `.scratch/*/tickets/*.md` with `Status: open`.
   - GitHub: each open issue with the label of the `ready-for-agent` role. The label comes from `docs/agents/triage-labels.md`. The default is `ready-for-agent`.
3. If a blocker is not merged, skip the ticket. If another worktree or branch already builds it, skip the ticket. The runner prints one line for each skipped ticket with the reason.
4. Run `git fetch origin`. Then make one worktree for each ticket: `git worktree add --detach ../<repo>-queue/<task key> <base ref>`. `/build` makes the task branch itself.
5. Run the agent in that worktree with the prompt `/build <ticket>`. A local ticket file is not in the worktree, so the prompt holds its absolute path.
6. Write the output of the run to `../<repo>-queue/<task key>.log`. Print one line for each run with the exit code and the log path.

The runner never passes a flag that skips hooks or permissions. The permissions of the agent are the permissions of your project.

## Run it by hand

Run it from the repo root.

```bash
node skills/build/scripts/build-queue.mjs --dry-run          # print the plan, change nothing
node skills/build/scripts/build-queue.mjs                    # one pass, one agent at a time
node skills/build/scripts/build-queue.mjs --parallel 3 --max 10
node skills/build/scripts/build-queue.mjs --agent codex
node skills/build/scripts/build-queue.mjs --agent-cmd 'my-agent --task {prompt}'
node skills/build/scripts/build-queue.mjs --watch 300        # repeat every 300 seconds
node skills/build/scripts/build-queue.mjs --cleanup          # first remove merged queue worktrees
```

- `--parallel <n>` runs up to n agents at the same time. The default is 1.
- `--max <n>` caps the tickets that one pass starts.
- `--dir <folder>` sets the folder for worktrees and logs. The default is `../<repo>-queue`.
- `--watch <seconds>` repeats the pass. A ticket starts in a later pass, after its blocker merges.
- `--cleanup` removes a queue worktree only when its task branch is in the base ref. It never uses `--force`. It keeps a worktree with unmerged work.

Exit codes: 0 means the pass is done. 1 means an agent run failed. 2 means a usage error. 3 means that the tracker or git cannot be read.

## Run it from cron or a CI schedule

Run one pass for each tick. Do not use `--watch` there.

```cron
*/15 * * * * cd /path/to/repo && node skills/build/scripts/build-queue.mjs --cleanup --parallel 2 --max 5 >> /tmp/build-queue.out 2>&1
```

A CI schedule works the same way. Check out the repo with full history, make sure `git fetch origin` and `gh` can authenticate, then run the command. A pass that starts nothing is normal.

A run that is still alive keeps its branch and worktree. So the next pass sees the ticket as in work and skips it. Do not start two passes at the same time in one repo.

## Run it in GitHub Actions

A runner on your machine shares its CPU and its checkout folder with you. A disposable runner per ticket scales better, and a bad run damages only its own runner. The stack has a workflow for this: `templates/github/agent-build.yml`. In an installed project it is at `.agents/skills/setup/assets/templates/github/agent-build.yml`.

1. Use the GitHub tracker. A local ticket under `.scratch/` is not in git, so a remote runner cannot read it.
2. A person copies the workflow to `.github/workflows/agent-build.yml` on the default branch. The agent cannot edit CI files.
3. Add two secrets to the repo: `FACTORY_PAT` and `CLAUDE_CODE_OAUTH_TOKEN`. The header of the workflow says what each one needs. A push with the built-in `GITHUB_TOKEN` starts no CI run, so the merge gate needs the token.
4. Limit issue creation to collaborators. The agent reads the text of the issue.
5. Turn on branch protection that requires the CI checks.
6. Add the test and lint commands of your project to the allow list in the last step of the workflow.

Then a person adds the label `ready-for-agent` to an issue. The workflow runs `/build <issue number>` in a new runner. Only people with the triage role or higher can add a label, so the label is the approval. `/tickets` adds it for you after your "approve".

The workflow is the orchestrator and the runner. The tracker is GitHub issues, and the git host is GitHub. The stack has no dashboard for cost and success rate yet. Read the run logs in the Actions tab.

## The one human step

A person approves WHAT gets built. This is one approval, not two. A person answers "approve" to the ticket breakdown that `/spec` or `/tickets` shows. That answer is also the approval of the `ready-for-agent` label. The skill then publishes the tickets with the label, so nobody labels them again by hand.

- Local: the skill writes `Status: open` and the `ready-for-agent` label in the ticket.
- GitHub: the skill adds the `ready-for-agent` label to the issue.
- A ticket from `/triage` gets the label after the maintainer says yes to it.

Nothing else waits for a person, except a one-way ticket and a high-risk merge. Read the breakdown with care before you approve it, because the agent builds every ticket that has the label.

### One-way and two-way tickets

Each ticket has a `Door:` line. A two-way ticket is easy to undo. A one-way ticket is hard to undo, such as a migration, a public API or deleted data. The `Blast radius:` line says what breaks if the ticket is wrong.

- The runner and the workflow start a two-way ticket by themselves.
- A one-way ticket is not started by them. A person reads it and then adds the `ready-for-agent` label by hand. The `tickets` skill adds no label to a one-way ticket, unless the user asked for it in the approval.
- A ticket with no `Door:` line counts as one-way. The runner must not guess.

Lint a GitHub ticket before the build with `node scripts/tickets-lint.mjs --issue <n>`. In CI, pipe `gh issue view <n> --json body,labels` into `node scripts/tickets-lint.mjs --stdin`.

## How a run ends

`/build` runs to an open pull request. A low or medium risk pull request merges through the merge gate (see `skills/land/SKILL.md`). A high risk pull request stays open, and the build report says so. A person reviews and merges it. The runner does not merge anything.

## Stop it

- Remove the label from a ticket, or set `Status: closed`, so the next pass skips it.
- Stop the scheduler (remove the cron line or disable the schedule), or press Ctrl-C on a `--watch` run.
- To stop one agent run, stop its process. Its worktree and branch stay, so no work is lost.
- To remove a worktree by hand, run `git worktree remove <dir>`. Do not use `--force` while the branch holds unmerged work.
