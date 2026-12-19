# Software factory

`skills/build/scripts/build-queue.mjs` starts `/build` for each ready ticket. A person or a scheduler runs it. The agent never runs it.

## What the runner does

For each pass, the runner does these steps:

1. Read `docs/agents/tracker.md`. It supports the local and GitHub trackers. For any other tracker it stops with a message.
2. List the ready tickets.
   - Local: each file `.scratch/*/tickets/*.md` with `Status: open`.
   - GitHub: each open issue with the label of the `ready-for-agent` role. The label comes from `docs/agents/triage-labels.md`. The default is `ready-for-agent`.
3. If a blocker is not merged, skip the ticket. Skip a ticket that has the line `Door: one-way` and no approval. The approval is the label `human-approved` (GitHub) or an `Approved-by:` line (local). A ticket with no Door line is not blocked by this rule. If another worktree or branch already builds it, skip the ticket. The runner prints one line for each skipped ticket with the reason.
4. Run `git fetch origin`. Then make one worktree for each ticket: `git worktree add --detach ../<repo>-queue/<task key> <base ref>`. `/build` makes the task branch itself.
5. Run the agent in that worktree with the prompt `/build <ticket>`. A local ticket file is not in the worktree, so the prompt holds its absolute path.
6. Write the output of the run to `../<repo>-queue/<task key>.log`. Print one line for each run with the exit code and the log path.
7. Write `../<repo>-queue/summary.json`: for each run, the ticket, the exit code, the duration, the number of attempts and the log path.
8. If a run fails, mark the ticket so that a person sees it. On GitHub, the runner adds the label `agent-blocked`, removes the ready label and comments on the issue. For a local ticket, it adds a line that starts with `agent-blocked:` under `## Comments`. `Status` stays `open`. The next pass skips a ticket that has the marker. To try again, a person adds the ready label again (GitHub), or deletes the line (local).

A pass takes a lock file, `sstack-queue.lock`, in the git common dir. A second pass exits with code 4 while the first holds it. A lock older than `--lock-hours` (default 12) is stale, and the next pass takes it.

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
- `--timeout <minutes>` kills the run, with all its child processes, after this time. The exit code in the summary is 124. The default is no cap.
- `--retries 1` starts a run once more after a timeout, or after an exit when no `agent/<key>*` branch reached origin. A run that pushed work is never started again. The default is 0.
- `--lock-hours <n>` sets when a lock is stale.
- `--cleanup` removes a queue worktree only when its task branch is in the base ref. It never uses `--force`. It keeps a worktree with unmerged work.

Exit codes: 0 means the pass is done. 1 means an agent run failed. 2 means a usage error. 3 means that the tracker or git cannot be read. 4 means that another pass holds the lock.

## Run it from cron or a CI schedule

Run one pass for each tick. Do not use `--watch` there.

```cron
*/15 * * * * cd /path/to/repo && node skills/build/scripts/build-queue.mjs --cleanup --parallel 2 --max 5 >> /tmp/build-queue.out 2>&1
```

A CI schedule works the same way. Check out the repo with full history, make sure `git fetch origin` and `gh` can authenticate, then run the command. A pass that starts nothing is normal.

A run that is still alive keeps its branch and worktree. So the next pass sees the ticket as in work and skips it. The lock stops two passes in one repo.

## Run it in GitHub Actions

A runner on your machine shares its CPU and its checkout folder with you. A disposable runner per ticket scales better, and a bad run damages only its own runner. The stack has a workflow for this: `templates/github/agent-build.yml`. In an installed project it is at `.agents/skills/setup/assets/templates/github/agent-build.yml`.

1. Use the GitHub tracker. A local ticket under `.scratch/` is not in git, so a remote runner cannot read it.
2. A person copies the workflow to `.github/workflows/agent-build.yml` on the default branch. The agent cannot edit CI files.
3. Add two secrets to the repo: `FACTORY_PAT` and `CLAUDE_CODE_OAUTH_TOKEN`. The header of the workflow says what each one needs. A push with the built-in `GITHUB_TOKEN` starts no CI run, so the merge gate needs the token.
4. Add the repo variable `AGENT_ALLOWED_COMMANDS`. It is required. Put the test and lint commands of your project in it, one allow rule on each line, for example `Bash(npm test:*)`. If it is empty, the run fails at once with a message.
5. Limit issue creation to collaborators. The agent reads the text of the issue.
6. Turn on branch protection that requires the CI checks. `doctor` warns when the default branch has none.

Before the agent starts, the workflow checks the door and lints the ticket. If the issue says `Door: one-way` and has no label `human-approved`, the job comments on the issue and fails. Then `tickets-lint.mjs --stdin` checks the issue (title, body and labels as JSON) and a failed lint stops the job. Both stops mark the issue as blocked.

The workflow installs the dependencies of the project before the agent starts. It detects the lockfile: `bun install --frozen-lockfile`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile` or `npm ci`. For another language, add a step.

Then a person adds the label `ready-for-agent` to an issue. The workflow runs `/build <issue number>` in a new runner. Only people with the triage role or higher can add a label, so the label is the approval. The job fails before the agent starts if the issue body changed after the label. Then a person reads the new text and adds the label again. A person can also start the workflow by hand (`workflow_dispatch`) with an issue number.

Repo variables:

| Variable | Meaning |
| --- | --- |
| `AGENT_ALLOWED_COMMANDS` | Required. The test and lint allow rules of your project. |
| `AGENT_MAX_TURNS` | Turn cap for one run. The default is 200. |
| `AGENT_MAX_BUDGET_USD` | Cost cap for one run. The default is 20. |
| `FACTORY_PAUSED` | `true` stops every new run. A run that already goes continues. |
| `FACTORY_SERIAL` | `true` puts all runs in one group, so one agent runs at a time. Without it, one run for each issue can go at the same time. |

The concurrency group holds one running job and one waiting job. If more jobs wait, GitHub cancels the older waiting jobs. So with `FACTORY_SERIAL`, label a few issues at a time, or use the local runner with `--parallel` for a larger queue.

Every outcome is visible. The agent runs with `claude -p --output-format json`. The workflow writes the cost, the turns and the final report of the agent to the step summary. It also posts them to the issue, also when the run fails. If a run fails, hits a cap or is canceled, the workflow comments with the run link and the pushed branch. It adds the label `agent-blocked` and removes `ready-for-agent`. To try again, a person adds the label `agent-rebuild`. That runs `/build <n> rebuild` on a new branch. The workflow uploads the task folder (`.git/sstack/`) and the logs as an artifact for each run.

The workflow is the orchestrator and the runner. The tracker is GitHub issues, and the git host is GitHub. The stack has no dashboard for cost and success rate yet. Read the step summaries in the Actions tab, or the comments on the issues.

## The one human step

A person marks a ticket ready.

- Local: write `Status: open` and the `ready-for-agent` label in the ticket. The `tickets` skill does this.
- GitHub: add the `ready-for-agent` label to the issue.

Nothing else waits for a person. Review a ticket list before you mark it ready, because the agent builds every ticket that has the label.

## How a run ends

`/build` runs to an open pull request. A low or medium risk pull request merges through the merge gate (see `skills/land/SKILL.md`). A high risk pull request stays open, and the build report says so. A person reviews and merges it. The runner does not merge anything.

## Stop it

- Remove the label from a ticket, or set `Status: closed`, so the next pass skips it.
- Pause all new runs of the workflow: set the repo variable `FACTORY_PAUSED` to `true`. To switch the workflow off, run `gh workflow disable agent-build`. To cancel a run that goes, run `gh run cancel <run id>`. The failure path then marks the issue as blocked.
- Stop the scheduler (remove the cron line or disable the schedule), or press Ctrl-C on a `--watch` run.
- To stop one agent run, stop its process. Its worktree and branch stay, so no work is lost.
- To remove a worktree by hand, run `git worktree remove <dir>`. Do not use `--force` while the branch holds unmerged work.
