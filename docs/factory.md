# Software factory

The software factory builds each ready ticket to a merged pull request, with no person between the tickets. It has two ways to run:

- The local way: the all mode of `build` (`skills/build/references/ALL.md`). The agent of the session is the orchestrator. It starts a fresh agent for each ticket, each in its own worktree. It uses subagents of the agent tool, or the runner `skills/build/scripts/build-queue.mjs`. A person, a scheduler or the all mode of `build` runs that runner.
- The remote way: the GitHub Actions workflow `agent-build.yml`. Each labeled issue gets a disposable runner.

The all mode starts by itself after your "approve" of the ticket breakdown in `spec` or `tickets`. You can also type `/build all`, or say "build all the tickets", "build the spec", "run the factory" or "full send". If `.github/workflows/agent-build.yml` exists, the all mode starts no local run, because the label already starts the remote way.

## What the runner does

For each pass, the runner does these steps:

1. Read `docs/agents/tracker.md`. It supports the local and GitHub trackers. For any other tracker it stops with a message.
2. List the ready tickets.
   - Local: each file `.scratch/*/tickets/*.md` with `Status: open`.
   - GitHub: each open issue with the label of the `ready-for-agent` role. The label comes from `docs/agents/triage-labels.md`. The default is `ready-for-agent`.
3. If a blocker is not merged, skip the ticket. Skip a ticket that has the line `Door: one-way` and no approval. The approval is the label `human-approved` (GitHub) or an `Approved-by:` line (local). The runner starts a ticket with no `Door:` line. `tickets-lint.mjs` requires the line, so a linted ticket always has it. If another worktree or branch already builds it, skip the ticket. The runner prints one line for each skipped ticket with the reason.
4. Run `git fetch origin`. Then make one worktree for each ticket: `git worktree add --detach ../<repo>-queue/<task key> <base ref>`. `/build` makes the task branch itself.
5. Run the agent in that worktree with the prompt `/build <ticket>`. A local ticket file is not in the worktree, so the prompt holds its absolute path.
6. Write the output of the run to `../<repo>-queue/<task key>.log`. Print one line for each run with the exit code and the log path.
7. Write `../<repo>-queue/summary.json`: for each run, the ticket, the exit code, the duration, the number of attempts and the log path.
8. If a run fails, mark the ticket so that a person sees it. On GitHub, the runner adds the label `agent-blocked`, removes the ready label and comments on the issue. For a local ticket, it adds a line that starts with `agent-blocked:` under `## Comments`. `Status` stays `open`. The next pass skips a ticket that has the marker. To try again, a person adds the ready label again (GitHub), or deletes the line (local).

Each agent run gets `SSTACK_HEADLESS=1`. Then the merge gate refuses the word of the user (`--owner-word`), because no person is in that run. So a high-risk pull request of a runner stays open. The all mode of `build` handles it afterwards, in the session that heard the word.

A pass takes a lock file, `sstack-queue.lock`, in the git common dir. A second pass exits with code 4 while the first holds it. A lock older than `--lock-hours` (default 12) is stale, and the next pass takes it.

The runner never passes a flag that skips hooks or permissions. The permissions of the agent are the permissions of your project.

## Run it by hand

Run it from the repo root.

```bash
node skills/build/scripts/build-queue.mjs --dry-run          # print the plan, change nothing
node skills/build/scripts/build-queue.mjs                    # one pass, one agent at a time
node skills/build/scripts/build-queue.mjs --parallel 2 --max 10
node skills/build/scripts/build-queue.mjs --agent codex
node skills/build/scripts/build-queue.mjs --agent-cmd 'my-agent --task {prompt}'
node skills/build/scripts/build-queue.mjs --watch 300        # repeat every 300 seconds
node skills/build/scripts/build-queue.mjs --cleanup          # first remove merged queue worktrees
node skills/build/scripts/build-queue.mjs --drain --parallel 2 --retries 1 --timeout 90 --cleanup
```

- `--parallel <n>` runs up to n agents at the same time. The value is 1 or 2, and the default is 2. A higher value fails.
- `--max <n>` caps the tickets that one pass starts.
- `--dir <folder>` sets the folder for worktrees and logs. The default is `../<repo>-queue`.
- `--watch <seconds>` repeats the pass. A ticket starts in a later pass, after its blocker merges.
- `--timeout <minutes>` kills the run, with all its child processes, after this time. The exit code in the summary is 124. The default is no cap.
- `--retries 1` starts a run once more after a timeout, or after an exit when no `agent/<key>*` branch reached origin. A run that pushed work is never started again. The default is 0.
- `--lock-hours <n>` sets when a lock is stale.
- `--cleanup` removes a queue worktree only when its task branch is in the base ref. It never uses `--force`. It keeps a worktree with unmerged work.
- `--drain` repeats the pass until a pass starts no ticket. A ticket that waits on a blocker starts in the pass after the blocker merges. Then the runner writes `report.json` in the queue folder and stops. `--drain` and `--watch` do not go together.
- `--max-passes <n>` caps the passes of `--drain`. The default is 50.

`report.json` has four keys. `passes` is the number of passes. `stopped` says why the run stopped. `runs` lists each run: pass, ticket, key, exit, attempts, `duration_s`, log and `outcome` (`failed`, `pushed`, `closed` or `nothing`). `waiting` lists each ticket that the last pass did not start, with the reason (`ticket`, `why`).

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

Then a person adds the label `ready-for-agent` to an issue. The workflow runs `/build <issue number>` in a new runner. Only people with the triage role or higher can add a label, so the label is the approval. `/tickets` adds it for you after your "approve".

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

## Three more jobs in GitHub Actions

Three workflows add to `agent-build.yml`. Each is opt-in, and a person copies each one to `.github/workflows/`. They have the same security model as `agent-build.yml`. A label that a collaborator adds is the approval. `FACTORY_PAT` makes pushes and labels start other workflows. The agent runs with an allow list, never with a flag that skips permissions. The text of an issue or a review is data. Create the labels once: `agent-explore`, `agent-rework`, `agent-blocked` and the triage labels.

| Label | Set by | What it starts |
|---|---|---|
| `agent-explore` | a person on issues | `agent-explore.yml`. The workflow removes it from each issue that it handled |
| `agent-rework` | a person on an agent pull request, or the nightly sweep after a conflict | `agent-rework.yml`. The workflow removes it at the end of each run |
| `agent-blocked` | the rework job at the cap, or the sweep when rework is not installed | Nothing. The sweep skips the pull request until a person removes the label |

### Explore: `templates/github/agent-explore.yml`

Use it for issues from outside the team. A person adds `agent-explore` to issues. A manual run takes the open issues with no label. One pass reads the whole batch, so it can find duplicates. The agent has a read-only token, no stored git credential and a read-only allow list. It writes `.explore/plan.json`. A second job, with no agent, checks the plan with `skills/triage/scripts/explore-plan.mjs`. Then it posts one comment for each issue and adds the labels from the plan.

Each comment has `Verdict:` (`easy-call`, `needs-a-human` or `blocked`), `Door:` (`one-way` or `two-way`), the blast radius, duplicates and open questions. The check refuses a label that is not `ready-for-agent`, `ready-for-human`, `needs-info` or `needs-triage`. It refuses `ready-for-agent` unless the repo variable `EXPLORE_AUTO_READY` is `true`, the verdict is `easy-call` and the door is `two-way`. By default a person marks the issue ready.

Stop it: remove the label, disable the workflow, or leave `EXPLORE_AUTO_READY` unset.

### Rework: `templates/github/agent-rework.yml`

A person reviews an agent pull request, then adds `agent-rework`. A "changes requested" review and comments come first, and the label starts the run. The workflow runs `skills/land/scripts/rework-gate.mjs` from the default branch. The gate allows 2 rounds for each pull request (the variable `REWORK_MAX_ROUNDS` sets another cap). It counts a round when the account of `FACTORY_PAT` posts a comment with the marker `<!-- sstack-rework round=N -->`. It writes the review text of collaborators to `.git/sstack/rework/review.md`, in untrusted blocks. The agent then runs `/build rework <pull request number>` on the branch.

At the cap, the workflow adds `agent-blocked` and posts a comment, and a person takes over. A pull request from a fork never runs.

Stop it: remove the label, disable the workflow, or set `REWORK_MAX_ROUNDS` to 1.

### Rebase: `templates/github/agent-rebase.yml`

Each night, `skills/land/scripts/branch-sweep.mjs` runs `gh pr update-branch` for each open pull request from an `agent/*` branch. This merges the base branch into the branch. The stack never rebases a pushed branch, and the job never force pushes. No agent runs. The job skips drafts, pull requests that nobody changed for `REBASE_MAX_AGE_DAYS` days (default 14), and pull requests with `agent-rework` or `agent-blocked`.

On a conflict, the job adds `agent-rework` and a comment if `agent-rework.yml` is in the repo. Otherwise it adds `agent-blocked` and a comment, and a person resolves the conflict. Run it by hand to see the plan: `node skills/land/scripts/branch-sweep.mjs --dry-run`.

Stop it: disable the workflow. To keep one pull request out, add `agent-blocked`.

## The one human step

A person approves WHAT gets built. This is one approval, not two. A person answers "approve" to the ticket breakdown that `/spec` or `/tickets` shows. That answer approves the `ready-for-agent` label and the build. The skill publishes the tickets with the label. Then it goes on to the all mode of `build` in the same run. Nobody labels the tickets again, and nobody types `/build` for each one.

- Local: the skill writes `Status: open` and the `ready-for-agent` label in the ticket.
- GitHub: the skill adds the `ready-for-agent` label to the issue.
- A ticket from `/triage` gets the label after the maintainer says yes to it.
- "approve, no build" publishes the tickets and builds nothing. Type `/build all` later.

Read the breakdown with care before you approve it, because the agent builds every ticket that has the label.

Three things can still wait for a person:

- A one-way ticket with no approval. The runner and the all mode skip it.
- A high-risk merge. Say in the session to merge it, for example "approve, merge everything". The all mode then passes your exact words to the merge gate. With `"ownerWord": false` in `.stack/risk.json`, or in the remote way, a person approves on GitHub or merges there.
- A ticket that failed two times. The all mode tries a failed ticket one more time when it can fix the cause, then reports it as blocked.

### One-way and two-way tickets

Each ticket has a `Door:` line. A two-way ticket is easy to undo. A one-way ticket is hard to undo, such as a migration, a public API or deleted data. The `Blast radius:` line says what breaks if the ticket is wrong.

- The runner and the workflow start a two-way ticket by themselves.
- A one-way ticket is not started by them. A person reads it and then adds the `ready-for-agent` label by hand. The `tickets` skill adds no label to a one-way ticket, unless the user asked for it in the approval.
- The runner starts a ticket with no `Door:` line, as a two-way ticket. `tickets-lint.mjs` fails on a ticket with no `Door:` line, so publish only linted tickets.

Lint a GitHub ticket before the build with `node scripts/tickets-lint.mjs --issue <n>`. In CI, pipe `gh issue view <n> --json body,labels` into `node scripts/tickets-lint.mjs --stdin`.

## How a run ends

`/build` runs to an open pull request. A low or medium risk pull request merges through the merge gate (see `skills/land/SKILL.md`). A high risk pull request stays open, and the build report says so. The runner does not merge anything. The all mode of `build` then runs the merge gate for each open high-risk pull request of the run. It merges one only with the word of the user from the session. Else a person merges it on GitHub, or approves it there.

The all mode ends with one report: `Build report: all tickets`. It counts the tickets that merged, that stay open, that are blocked and that did not start. It has one line for each ticket, the decisions that the agents made, and a short list for a person.

## Stop it

- Remove the label from a ticket, or set `Status: closed`, so the next pass skips it.
- Pause all new runs of the workflow: set the repo variable `FACTORY_PAUSED` to `true`. To switch the workflow off, run `gh workflow disable agent-build`. To cancel a run that goes, run `gh run cancel <run id>`. The failure path then marks the issue as blocked.
- Stop the scheduler (remove the cron line or disable the schedule), or press Ctrl-C on a `--watch` run.
- To stop one agent run, stop its process. Its worktree and branch stay, so no work is lost.
- To stop the all mode, stop the runner process or the subagents. The worktrees and branches stay.
- To remove a worktree by hand, run `git worktree remove <dir>`. Do not use `--force` while the branch holds unmerged work.
