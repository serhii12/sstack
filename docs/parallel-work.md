# Parallel work

`/build <ticket>` works in the checkout that it gets. It makes no worktree. The all mode of `build` (`/build all`, or the approve of a breakdown) makes one worktree for each ticket and starts a fresh agent in each. [factory.md](factory.md) describes it. This page is the manual way: give each session its own checkout, then type `/build <ticket>` in each one.

Step 2 of `skills/build/SKILL.md` says what `build` does with each state of a checkout.

## One rule

Use one checkout for each task. Two sessions in one checkout share one index, one HEAD and one stash.

## By hand

```bash
git fetch origin
git worktree add --no-track -b agent/<task> ../<repo>-worktrees/<task> origin/main
```

If the default branch is not `main`, use its ref in place of `origin/main`. Run `git remote set-head origin --auto` once. Then `git symbolic-ref --short refs/remotes/origin/HEAD` prints it.

Start the agent in the new folder and type `/build <ticket>`. A local ticket under `.scratch/` is not in the new folder, so give its absolute path.

After the merge, remove the checkout and the branch from the main checkout:

```bash
git worktree remove ../<repo>-worktrees/<task>
git branch -D agent/<task>
```

Use `-D`. After a squash merge or a rebase merge, `-d` refuses, also when the work is merged.

## Claude Code

`claude --worktree <name>` makes `.claude/worktrees/<name>/` on a new branch `worktree-<name>`. The base is the default branch on the remote, unless the setting `worktree.baseRef` is `"head"`.

- Add `.claude/worktrees/` to `.gitignore`.
- A `.worktreeinclude` file copies ignored files, such as `.env`, into the new folder.
- Use the ticket key as `<name>`, for example `slugify`. Then `ticket-in-work.mjs` in another checkout of the same repo finds the folder. In the new folder, it says that the checkout matches the ticket.
- `build` keeps the branch `worktree-<name>`, so the task name is `worktree-<name>`.
- Another clone of the repo does not see `worktree-<name>` as work on the ticket. The check reads the folder name only in this repo, and the branch name does not end with the key.

## Codex

`codex --worktree` and `codex exec --worktree` start in a new managed worktree under `$CODEX_HOME/worktrees`, with a detached HEAD. `build` makes the task branch there with `git switch -c`. Until then, `ticket-in-work.mjs` in another checkout sees that session only when its folder name matches the ticket key.

## Sandcastle

- Use the branch strategy `branchStrategy: { type: "branch", branch: "agent/<task>" }`. Use the ticket key as `<task>`, for example `issue-42`. Then `build` keeps that branch, and the commits stay on it.
- Never use `merge-to-head`. It merges on the host with git that ignores the hooks of the repo. The merge gate of the land skill then never runs.
- `build` pushes its branch at once. With no credential in the sandbox, the push fails, and `build` reports it and goes on. If the run must push, put `GH_TOKEN` in `.sandcastle/.env`.
- `prove` writes the evidence, and `peer-review` writes the review file, to `<git common dir>/sstack/<task>/`. Git never tracks that folder. Every worktree of the clone shares it. A sandbox does not copy it out. A sandbox that closes loses these files unless you keep the git dir. The land skill reads the review file from that folder.

## After the session

`build` ships the ticket at its end. If the push fails in the sandbox, `build` stops before the pull request. Then, after the session ends, ask the agent on the host to ship it, in a checkout of the task branch. It pushes the branch, opens the pull request and merges through the merge gate.

## What a new checkout does not isolate

- The stash. All checkouts of one repo share `refs/stash`, so use no stash. If `.stack/check` runs `lint-staged`, give it `--no-stash`.
- Dev-server ports and shared databases.
- Ignored files. A test that reads an ignored fixture, a local database or a credential can skip with no error in a new checkout.

## Who says that a ticket is taken

`ticket-in-work.mjs` finds the other checkouts of the repo, the local branches and the fetched remote branches. A branch counts when its last part is the ticket key, or the key plus a suffix with a digit. `build` pushes its branch at once, so another machine sees such a branch after `git fetch origin`. Between the check and the push, a second session on another machine does not see the first one. A runner can claim a ticket in its own way, with a fixed branch name, a label or an assignee.

## What was run and what was not

Run in fake repos for this doc: `ticket-in-work.mjs`, `ticket-ready.mjs`, `evidence-check.mjs` and the `git archive` step of `prove`. The cases were a checkout on `main`, a detached HEAD, a fresh branch from the agent tool, and a branch of another task. More cases were a branch behind `origin/main`, a merged task branch, two checkouts on two tickets, and a second clone. One more case moved a checkout. A moved checkout gives the same path mismatch as a container mount.

Not run: `claude --worktree`, Codex, Sandcastle, Docker and any other container. The `--help` output of Claude Code 2.1.332 and Codex CLI 0.172.0 lists the flag `--worktree`. The other Claude Code, Codex and Sandcastle facts come from their docs, read on 25 Nov 2026. That `merge-to-head` skips the hooks is from the Sandcastle docs. That a sandbox loses ignored evidence is an inference from the Sandcastle code.
