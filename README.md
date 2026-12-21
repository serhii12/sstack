# sstack

Our own set of skills, hooks and scripts for AI coding agents. It reuses the best parts of five public repos and of the owner's own skills, and changes them to fit how we work. The skills are plain `SKILL.md` files and Node scripts, so any agent tool that reads `.agents/skills/` can use them. The git guard has adapters for Claude Code and Codex. The section "Status" says what is tested.

## How the loop works

One task moves from a request to a merged pull request in five stages. You type `/start` or `/grill`. The agent loads the other skills when it needs them. After you confirm the grill summary, the agent writes the spec and the ticket breakdown. After you approve the breakdown, the agent builds every ticket to a merged pull request, with a fresh agent for each ticket. Two cases still wait for a person: a one-way ticket, and a high-risk merge that you did not approve in the session. See [docs/factory.md](docs/factory.md).

```mermaid
flowchart TD
  T(["Your request"]) --> S["/start<br/>sort the task"]
  TR(["A report from someone else"]) --> TG["/triage<br/>a state, a brief or questions"]
  TG -->|"ready-for-agent"| B
  S -->|"a question"| A["Answer.<br/>No branch, no pull request"]
  S -->|"a code change, or a bug<br/>with unclear behavior"| G
  S -->|"a bug with<br/>clear behavior"| DG["/diagnose<br/>a failing command first"]
  S -->|"work made by hand"| HR["/peer-review<br/>local review file"]
  DG -->|"to ship the fix"| HR
  HR -->|"ask the agent to ship it"| SH

  subgraph P1["1. Agree"]
    G["/grill<br/>rounds of questions,<br/>each with a recommended answer"] --> C{"You confirm<br/>the summary?"}
    C -->|"no"| G
    G -.->|"new term or<br/>hard-to-undo decision"| DM["domain-memory<br/>glossary and decision records"]
    G -.->|"a question that talk<br/>cannot settle"| PT["/prototype<br/>throwaway branch,<br/>never merged into main"]
    PT -.->|"your verdict"| G
  end

  C -->|"yes, the agent goes on"| SP

  subgraph P2["2. Plan"]
    SP["/spec<br/>a draft spec"] --> TK["/tickets<br/>small tickets"]
  end

  SP -.->|"an essential is missing"| G
  TK -->|"you approve once.<br/>The all mode of /build starts<br/>a fresh agent for each ticket"| B

  subgraph P3["3. Build one ticket"]
    B["/build"] --> TC["test-craft<br/>failing test first"]
    TC --> CODE["Write the code"]
    CODE --> CM["Commit<br/>the git guard checks the command"]
    CM --> PR["peer-review<br/>two fresh reviewers"]
    PR --> FIX["Fix each finding, or mark a low or medium<br/>finding won't fix with a reason.<br/>One follow-up review by one reviewer"]
    FIX -.->|"a lasting problem"| FR["friction<br/>file it as an issue"]
  end

  FIX --> PV

  subgraph P4["4. Prove"]
    PV["prove, run by /build<br/>pass, fail or untested"]
  end

  PV -->|"/build goes on"| SH

  subgraph P5["5. Ship"]
    SH["the land steps, run by /build<br/>open the pull request<br/>with the evidence"] --> W{"CI checks pass?"}
    W -->|"no"| FX["A flaky check gets one rerun.<br/>Else fix and push, at most 2 rounds.<br/>prove again if checked behavior changed"]
    FX --> W
    W -->|"yes"| GT{"Merge gate"}
    GT -->|"the review does not cover the head.<br/>A clean merge of main is covered"| RF["peer-review<br/>follow-up"]
    RF --> W
    GT -->|"high risk, or a high finding<br/>not fixed"| PA["The pull request stays open"]
    PA -->|"your word in the session,<br/>or a person on GitHub"| M(["Merge"])
    GT -->|"low or medium risk"| M
  end

  M --> RT["/retro<br/>turn mistakes into checks"]
```

| Stage | You type | What you get |
|---|---|---|
| 1. Agree | `/grill` | A short summary of every decision, which you confirm. Then the grill goes on to the spec. |
| 2. Plan | Nothing. `/spec` and `/tickets` still work alone. | A draft spec and a ticket breakdown, in one run. One "approve" confirms the test boundaries, publishes the tickets, marks them `ready-for-agent` and builds them all. "approve, no build" publishes only. |
| 3. Build | Nothing. `/build all` or `/build <ticket>` work by hand. | Tested code on a task branch for each ticket, with a review file. Each ticket gets a fresh agent in its own worktree. |
| 4. Prove | Nothing. `/build` runs `prove`. You can also type `/prove` or say "prove it". | Evidence for each acceptance check. For work you can see: screenshots or video. |
| 5. Ship | Nothing. `/build` runs the steps of `land`. | A pull request with the evidence. It merges when the checks pass. A high risk merges when you say so in the session, or when a person approves or merges it on GitHub. If `.stack/risk.json` says `"ownerWord": false`, only GitHub counts. For a branch that `/build` did not ship, ask the agent to ship it. |

Two side entrances join the loop. `/triage` takes a report that another person filed and ends at a ticket for `/build`. `/prototype` answers a design question during a grill. Its code stays on a `prototype/<name>` branch and never merges into `main`. `/build` can take its tested logic into the real code, with tests.

Work that you made by hand, or a fix from `/diagnose`, has no review file. Type `/peer-review`. The review file stays local, so do not commit it. Then ask the agent to ship it.

The all mode of `/build` ends with one report for all tickets: merged, open, blocked and not started, with the reason for each. It names `/retro` if the session was hard. `/retro` turns a mistake from the session into a check or a reviewer standard.

`/build <ticket>` works in the checkout that it gets. The software factory has three parts: the all mode of `/build`, the runner `build-queue.mjs`, and a GitHub Actions workflow. That workflow builds each labeled issue in a disposable runner. Read [docs/factory.md](docs/factory.md) for it. To build several tickets by hand, read [docs/parallel-work.md](docs/parallel-work.md).

`/improve-codebase` is outside the loop. A person types it when needed. It writes a ranked report of places where the structure of the code can improve, and it changes no source file. Then it asks which candidate to explore and grills that candidate.

## What is in it

You type a typed skill as a command. The agent loads an agent skill when it needs it. You can also type most agent skills.

| Part | Type | What it does |
|---|---|---|
| `skills/start` | typed | Sorts a task by type, then loads the next agent skill, or names the next command for a typed skill. It also records the evidence level of the task in a handoff note. Its `references/STATES.md` lists each state of a task, where it is stored and who moves it. |
| `skills/grill` | agent | Interviews you about a plan until every open decision is settled. Each question has a recommended answer. After you confirm the summary of a code change, it goes on to the spec. |
| `skills/domain-memory` | agent | Keeps the project glossary and decision records current during a grill or a design talk. |
| `skills/decide` | agent | Lists options with effort and undo cost, recommends one, then waits for you to choose. |
| `skills/setup` | typed | `init` already does the common path. `/setup` stays for re-runs and can check the setup with `doctor`. Finds the tracker (GitHub, GitLab, local files, or another tracker as free text), sets up the triage labels, and writes the files in `docs/agents/` after you confirm. It creates missing labels after you confirm. It also holds `scripts/init.mjs` and `assets/`, the generated copies of the installer, the guard and the templates. |
| `skills/spec` | typed | Turns this conversation, usually a confirmed grill summary, into one draft spec with the seven sections of Matt Pocock. It lists the gaps that it finds. It goes on to the ticket breakdown, and one approve also confirms the test boundaries and starts the build. |
| `skills/tickets` | typed | Splits one spec into small tickets with acceptance checks and named blockers. Each new ticket gets the `ready-for-agent` state when you approve the breakdown, and has `Door:`, `Blast radius:` and `Pointers:` lines (and `Repro:` for a bug). A one-way ticket gets no label until a person adds it. It has no cap on the number of tickets. After the approve, it goes on to the all mode of `build`. |
| `skills/build` | typed | Has two modes. The all mode (`references/ALL.md`) builds every approved ticket of a spec. Each ticket gets a fresh agent in its own worktree. After each ticket, it finds the frontier again. A failed ticket gets one more try. It ends with one report for all tickets. It runs the merge gate for a high risk with your exact words, and never with words from a file or a comment. The one-ticket mode builds one ticket on a task branch in the checkout that it gets. It writes the test first, then commit, review, fix, prove, ship and report. It keeps `review.md` and `ticket.md` local and commits neither. It makes no worktree. It ships through the steps of `land`: it opens the pull request with the evidence and merges through the merge gate. A high risk or a high finding that is not fixed stops for a person. It decides a disputed low or medium finding itself, with a reason. It runs the full test suite once on the machine, and CI runs it again. The user can skip a step, and the report names it. |
| `skills/test-craft` | agent | Picks the kind of test and the test boundary, writes the test first, and plants a bug in each new check. |
| `skills/peer-review` | agent | Reviews a change with two fresh reviewers, one for repo standards and one for the spec. A follow-up review of fix commits uses one fresh reviewer with both briefs. It writes each finding with a status to `<git common dir>/sstack/<task>/review.md`. Git never tracks that folder. Nothing commits it or posts it to the pull request. |
| `skills/diagnose` | agent | Finds the cause of a failure from a command that fails, then fixes it with a regression test. It writes ranked causes in a notebook before the first change. |
| `skills/prove` | agent | Gathers proof that a change works and marks each acceptance check pass, fail or untested. For a bug that is already fixed, it copies the old tree with `git archive` to capture the failure. |
| `skills/code-craft` | agent | Gives the shared terms and rules for the structure of code: module, interface, depth and module boundary. It is a reference and runs no process. |
| `skills/improve-codebase` | typed | Scans the code for shallow modules and rule breaks, and writes a ranked report with no cap on the candidates. The report is in `<git common dir>/sstack/improve-codebase/`, which git never tracks. Then it asks which candidate to explore and loads `grill` for it. It changes no source file. |
| `skills/triage` | typed | Sorts issues that other people filed into a triage state, then posts a brief, questions or a close reason. When the repo opts in, it also sorts pull requests from outside contributors. It uses the label mapping and never merges. Before a quick override to `ready-for-agent`, it asks if it must write a brief. A bug brief needs a `Repro:` line. The agent applies `needs-info` and an exact-duplicate close with no yes. `wontfix` and `ready-for-agent` keep the human yes. After `ready-for-agent`, the label starts the factory. Works with GitHub, GitLab and local files. |
| `skills/prototype` | agent | Builds throwaway code on its own `prototype/<name>` branch to answer one design question. The branch never merges into `main`. If a ticket holds the question, it leaves a pointer to the branch on that ticket. |
| `skills/friction` | agent | Files a lasting problem in the repo or its tools as an issue with a priority. |
| `skills/retro` | typed | Lists the mistakes of the agent in a session, proposes one fix for each, and waits for approval. |
| `skills/land` | agent | `/build` loads it as the last step. The agent also loads it when you ask it to ship a branch that you made by hand. Pushes a finished ticket branch and its evidence, opens the pull request with the evidence, waits for the checks, and merges through the merge gate. Only a high risk needs a person: your word in the session (`--owner-word`), or an approval or a merge on GitHub. A change in `.claude/`, `.agents/`, `.codex/`, `.stack/`, the git hooks or the CI files is always high risk. Data migrations, package manager files and agent instruction files are high risk by default. Dependency manifests and lockfiles are medium by default. A clean merge of the default branch needs no new review. A flaky check gets one rerun, which is not a fix round. |
| `hooks/guard-git.mjs`, `hooks/git-policy.mjs` | hook | The git guard. It blocks git commands that skip checks, force pushes, deletes of `main` or `master` on the remote, and writes to guard files. It is the hook adapter for Claude Code and Codex. |
| `templates/githooks/prepare-commit-msg` | git hook | Runs `.stack/check` before every commit, also when `git commit -n` skips the other hooks. |
| `templates/` | template | The files that the installer copies: `AGENTS.md`, `GLOSSARY.md`, the decision record template, the Claude Code settings, the Codex hook file and the git hook. The workflows in `templates/github/` are opt-in: a person copies them to `.github/workflows/`. `agent-build.yml` builds a ticket. `agent-explore.yml` checks a batch of issues before a build. `agent-rework.yml` addresses a review, at most 2 rounds. `agent-rebase.yml` merges the base branch into agent pull requests each night. See `docs/factory.md`. `agent-build.yml` has a failure path, a retry label, cost and turn caps, a kill switch and an artifact upload. |
| `scripts/install.mjs` | script | Copies the stack into a project repo for Claude Code, Codex, both or none. `init` also asks the setup questions (see `scripts/wizard-lib.mjs`), and `init --yes` takes every recommended answer. `doctor` checks an installed repo and changes nothing. With `--update`, it replaces the files of the stack that changed. For Claude Code, it prints the permission list. `init` asks if it can write them (the recommended answer is yes), and `--write-permissions` writes them. The portable rules go to `.claude/settings.json`, and the rules for this machine go to `.claude/settings.local.json`. |
| `scripts/wizard-lib.mjs` | script | The questions of `init` (tracker, labels, fast checks, commit, push, branch protection) and the checks of `doctor`. `install.mjs` imports it. |
| `scripts/gen-assets.mjs` | script | Copies `hooks/`, `templates/`, `scripts/install.mjs` and `scripts/wizard-lib.mjs` into the `setup` skill, so the skills CLI carries them. Run `bun run gen:assets` after you change one of them. Never edit a copy. |
| `scripts/skill-lint.mjs` | lint | Checks every skill: frontmatter, links, `Held by:` targets, the router list in `start`, and the generated Codex file. It also checks the links and `Held by:` targets of the reference files, in subfolders too. |
| `scripts/openai-yaml.mjs` | script | Writes `skills/<name>/agents/openai.yaml` for Codex from the frontmatter of each skill. Run `bun run gen:codex` after you change a frontmatter. |
| `scripts/style-lint.mjs` | lint | Checks the writing rules: STE rules, American spelling and the house rules against slop. Each finding says if it is an STE rule or a house rule. |
| `skills/domain-memory/scripts/adr-lint.mjs` | lint | Checks decision records: file name, number, heading, bold status and date, supersede links, length and immutability. |
| `skills/domain-memory/scripts/glossary-lint.mjs` | lint | Checks `GLOSSARY.md` and `GLOSSARY-MAP.md`: headings, placeholders, 1-2 sentence domain-only definitions, bold cross-references and `_Avoid_` clashes. |
| `skills/spec/scripts/spec-lint.mjs` | lint | Checks that a spec has every required section in order and no ready marker. |
| `skills/tickets/scripts/tickets-lint.mjs` | lint | Checks local ticket files: names, blockers and no cycles, and `Repro:`, `Door:`, `Blast radius:`, `Demo:` and `Limits:`. It also checks one GitHub ticket body with `--issue <n>` or `--stdin`. A project can set a cap with `--max <n>`. There is no default cap. |
| `skills/build/scripts/ticket-ready.mjs` | script | Checks that every blocker of a local ticket is closed. |
| `skills/land/scripts/land-check.mjs`, `land-risk.mjs`, `land-wait.mjs`, `land-evidence.mjs`, `land-lib.mjs` | script | The merge gate, and a scan of added lines for ways to pass a check with no fix (exit 23). The risk level from the changed files. The watcher of the checks, and the push of evidence media to the branch `evidence/<task>`. `land-lib.mjs` holds their shared code. |
| `skills/build/scripts/build-queue.mjs` | script | The runner of the software factory. A person, a scheduler or the all mode of `build` runs it. `--drain` repeats the pass until nothing starts and writes `report.json`. Each run gets `SSTACK_HEADLESS=1`, so the merge gate refuses the word of the user there. It lists the ready tickets and skips blocked tickets and tickets in work. It makes one worktree for each ticket. It starts `/build` there with Claude Code, Codex or any command. It has a timeout, one retry, a lock, a `summary.json`, and it marks a failed ticket as blocked. |
| `skills/build/scripts/ticket-in-work.mjs` | script | Checks that no other checkout, local branch or pushed branch already builds the ticket. |
| `skills/peer-review/scripts/review-range.mjs` | script | Prints the diff for a review, with commits, staged and unstaged changes, and new files. |
| `skills/peer-review/scripts/review-lint.mjs` | lint | Checks `<git common dir>/sstack/<task>/review.md`: contiguous range chain, separate Standards and Spec sections, finding fields and existing `Where:` paths. |
| `skills/prove/scripts/evidence-check.mjs` | script | Checks the evidence index of a task against its acceptance checks and the evidence files. |
| `skills/prove/scripts/run-playwright.mjs` | script | Runs a capture script with Playwright installed in a temp folder outside the project, and says what it installed and where. |
| `skills/improve-codebase/scripts/churn.mjs` | script | Ranks the files of a repo by the number of commits that changed them. |
| `skills/improve-codebase/scripts/finding-repeats.mjs` | script | Groups the review findings of all tasks by rule or title. Lists the kinds that repeat in several tasks. Each one can become a lint rule or a test. |
| `skills/improve-codebase/scripts/survey-lint.mjs` | lint | Checks the report of `improve-codebase`: its sections, a rank on each candidate, and the cited paths. |
| `skills/triage/scripts/triage-check.mjs` | script | Checks the labels and the triage comments of an issue or a pull request. It needs one category, one state, the AI line, and the text that the state needs, such as `Repro:` for a ready bug. It maps labels through `docs/agents/triage-labels.md` or `--labels <file>`. A merged pull request counts as closed. |
| `skills/triage/scripts/explore-plan.mjs` | script | Checks the plan of the explore workflow before it acts. It needs exact keys and a `Verdict:` and a `Door:` line in each comment. It allows only four labels. It allows `ready-for-agent` only when `EXPLORE_AUTO_READY` is `true`, the verdict is `easy-call` and the door is `two-way`. |
| `skills/land/scripts/rework-gate.mjs` | script | Gate of the rework workflow. It allows at most 2 rounds for each agent pull request. It counts only markers that the token account posted. It writes the review text of collaborators in untrusted blocks. |
| `skills/land/scripts/branch-sweep.mjs` | script | Nightly job of the rebase workflow. It merges the base branch into each open agent pull request with `gh pr update-branch`, and labels a conflict for the rework job or for a person. |
| `skills/prototype/scripts/prototype-check.mjs` | script | Checks that a prototype lives only in `prototypes/<name>/` on its branch, and that the base branch never got a merge of it. |
| `scripts/eval-run.mjs` | eval runner | Runs the evals that have a `## Checks` block against a real agent and gives a pass rate for each model. |
| `evals/` | evals | Test cases for each skill. Each case has a prompt, a setup, a checklist of expected behaviors, and a description of a failure. `bun run eval -- --dry-run` lists them and starts no agent. |
| `tests/` | tests | The tests for the hooks and scripts. `tests/scripts/state-names.test.mjs` checks that the state names in the skills and in `skills/start/references/STATES.md` equal the lists in the scripts. |
| `docs/parallel-work.md` | doc | How to build several tickets at the same time, each in its own checkout. |
| `docs/factory.md` | doc | How to run the software factory. It covers the all mode of `build`, the local runner and a schedule. It also covers the GitHub Actions workflow with its repo variables, the one human step and how to stop it. |

Not built yet: `pr-body`, `skill-craft` and `security-review`.

## Install into a project

The scripts need Node 22 or later. Each skill uses the layout of the Agent Skills standard: `SKILL.md`, `scripts/` and `assets/`. A skill names its own files by a path from the skill root, so it works from any install folder.

Two routes give the same tree in the project:

```
.agents/skills/<name>/                                  the skills, for every agent tool
.claude/skills/<name> -> ../../.agents/skills/<name>    a relative symlink, for Claude Code
.claude/hooks/, .claude/settings.json, CLAUDE.md        Claude Code
.codex/hooks/, .codex/hooks.json                        Codex
AGENTS.md, GLOSSARY.md, docs/adr/, docs/agents/, .githooks/, .stack/check, .gitignore rules   every agent tool
```

Run this command in the project repo:

```
npx github:serhii12/sstack init
```

A person runs it once in each repo. It installs the stack, with the skills, and needs no skills CLI. Then it asks a few questions. Each question shows a recommended answer, and Enter accepts it:

- The tracker: GitHub, GitLab, local files or another. The recommended answer comes from the `origin` URL.
- The triage labels: the default names. Creating them on the git host needs a typed `y`.
- The fast checks: it detects them from `package.json`, a `Makefile`, `pyproject.toml` or `go.mod`. It writes `.stack/check` and the `Project:` and check lines of `AGENTS.md`.
- A commit of the setup files on the branch `sstack/setup`. The default is yes.
- A push of that branch. It needs a typed `y`. The default is no.
- Branch protection. It prints the exact `gh api` command and runs it only after a typed `y`.

Then do these steps:

1. Check the allow rules for Claude Code. `init` asks if it can write them (the recommended answer is yes), and `--write-permissions` writes them. The portable rules go to `.claude/settings.json`, and the rules for this machine go to `.claude/settings.local.json`. If you said no, paste the rules that `init` prints.
2. Merge the branch `sstack/setup` into the default branch. If you did not push it, push it first.
3. Type `/start`.

`--yes` takes every recommended answer. It never pushes, never creates labels and never changes branch protection. A run with no terminal acts like `--yes`. `--dry-run` asks nothing and writes nothing. A second run in an installed repo acts like `--update` and keeps the files that you already answered. At the end, `init` runs `doctor`.

An agent must not run `init`, because it writes the git guard and the git hook. The git guard blocks that run.

### The skills CLI route

This route gives the same result. Run these two commands in the project repo:

```
npx skills@latest add serhii12/sstack
node .agents/skills/setup/scripts/init.mjs init
```

The first command uses the skills CLI (skills.sh). It copies each skill folder whole to `.agents/skills/<name>/`, with its scripts. For Claude Code, it makes `.claude/skills/<name>` a symlink to `../../.agents/skills/<name>`. Codex, Cursor and most other agent tools read `.agents/skills/` directly. The command also writes `skills-lock.json`. It copies nothing outside the skill folders. To pick the agent tools, add `-a <agent>`. To see the skills and install nothing, add `--list`.

If you pick only Claude Code, the skills CLI makes no `.agents/` folder. It puts the real folders in `.claude/skills/`. Then the second command is `node .claude/skills/setup/scripts/init.mjs init`.

The second command copies no skill. Its target is the repo that holds it. It takes the same options as `scripts/install.mjs`, such as `--dry-run`, `--yes` and `--tool`.

### Check the setup

Run `npx github:serhii12/sstack doctor`, or `node .agents/skills/setup/scripts/init.mjs doctor`. It reads files and changes none. It prints one PASS, FAIL, WARN or INFO line per check and exits with 1 on any FAIL. It checks that:

- the git guard blocks `git commit -n` and a force push to `main`.
- `core.hooksPath` is `.githooks` and `prepare-commit-msg` is executable.
- `.stack/check` exists, differs from the placeholder, and runs.
- `docs/agents/tracker.md` exists.
- the stack files are on the default branch of `origin` (WARN).
- `gh` is logged in, if the tracker is GitHub (WARN).
- Codex needs a trust step (INFO).

An agent can run `doctor`. The git guard blocks every other run of the installer, `init` too. To ask an agent for it, type `/setup check my setup`.

## Install one skill or a group

To install one skill, run `npx skills@latest add serhii12/sstack --skill <name>`. To add more skills, give `--skill` again for each one. To see the text of one skill and install nothing, run `npx skills@latest use serhii12/sstack@<name>`.

Each skill works when you install it alone. A skill with a hard need stops and names the skill to install.

These groups go well together. Each line starts with `npx skills@latest add serhii12/sstack`.

| Group | Add to the command |
| --- | --- |
| Plan | `--skill grill --skill domain-memory --skill decide --skill spec --skill tickets` |
| Build and ship | `--skill build --skill code-craft --skill test-craft --skill peer-review --skill prove --skill land --skill setup` |
| Ship a change that you made | `--skill peer-review --skill prove --skill land --skill setup` |
| Triage | `--skill triage --skill setup` |
| Codebase scan | `--skill improve-codebase --skill code-craft --skill grill --skill domain-memory` |
| Everything, with the `start` router | nothing |

Two skills have a hard need. `land` needs the local review file that `peer-review` writes. `triage` needs `docs/agents/tracker.md`, which `/setup` writes. The `setup` skill also holds `init.mjs`, so a group that needs the git guard includes it.

These skills need no other skill: `decide`, `domain-memory`, `code-craft`, `test-craft`, `diagnose`, `friction`, `retro`, `grill` and `prototype`.

## Install at user level

`npx skills@latest add serhii12/sstack -g` installs the skills in your user folder, for every repo. This has two limits:

- The project files still need `init.mjs`. Run it from the user-level skill folder, with the repo as the argument: `node <user skill folder>/setup/scripts/init.mjs /path/to/project`.
- The allow rules that the installer prints name the project paths. They do not cover a user-level skill folder.

## Install from a clone

```
git clone https://github.com/serhii12/sstack.git
cd sstack
node scripts/install.mjs --dry-run /path/to/project
node scripts/install.mjs /path/to/project
```

This route also copies the skills to `.agents/skills/`. To run the questions of `init` from the clone, use `node scripts/install.mjs init /path/to/project`. `npx github:serhii12/sstack init /path/to/project` runs the same file with no clone. Without `init`, `install.mjs` only installs the files and prints the next steps below.

The options are `[init|doctor] [--yes] [--tool claude|codex|both|none] [--dry-run] [--update] [--replace-git-hooks] <target-repo>`. `--tool` picks the agent tool. The default is `claude`. Use `none` for an agent tool that has no guard adapter. `--dry-run` prints each step and writes nothing.

## Update

With the skills CLI, update the skills, then the stack's own files:

```
npx skills@latest update
node .agents/skills/setup/scripts/init.mjs init
```

From a clone, run `git pull` in the clone, then `node scripts/install.mjs --update /path/to/project`.

`--update` overwrites the stack's own files when they differ. These are the guard files in `.claude/hooks/` and `.codex/hooks/` and the git hook in `.githooks/`. They also include the skills, unless `skills-lock.json` shows that the skills CLI manages them. `--update` never changes your own files: `AGENTS.md`, `GLOSSARY.md`, `.stack/check`, `docs/agents/`, `.claude/settings.json` and `.codex/hooks.json`. Before it writes, `--update` looks at each file that it must overwrite. If one of them has changes that git did not commit, `--update` stops and changes nothing.

## Move from an older install

An older install has real folders at `.claude/skills/<name>/`. The installer never touches them. Delete these folders, then install again with one of the routes above.

An older project can have a `.artifacts/` folder. Delete it. The stack no longer reads it. The old `.gitignore` line is harmless.

## What works in which agent tool

| Part | Claude Code | Codex | Other agent tools |
|---|---|---|---|
| The skills | Through the link in `.claude/skills/` | From `.agents/skills/` | From `.agents/skills/`, if the tool reads that folder |
| A typed command | `/name` | `$name` | The form of the tool |
| Typed skills stay out of the list of the agent | Yes | Yes, through `agents/openai.yaml` | Only if the tool supports `disable-model-invocation` |
| The git guard | Yes | After you trust its hook | No |
| The git hook and `.stack/check` | Yes | Yes | Yes |
| The merge gate, `land-check.mjs` | Yes | Yes | Yes |

The git hook, the merge gate and branch protection on the git host are the fences for every agent tool.

## What the installer writes

`init.mjs` and `scripts/install.mjs` do these steps. Only `scripts/install.mjs` does the first step. With `init`, the installer also asks the questions. It writes the `Project:` line, `.stack/check`, `docs/agents/tracker.md` and the label doc, and it commits them on `sstack/setup`. The next steps below are for a plain `install.mjs <dir>` run.

- It copies the skills to `.agents/skills/`. For Claude Code, it makes each `.claude/skills/<name>` a relative symlink to `../../.agents/skills/<name>`.
- For Claude Code, it copies the git guard to `.claude/hooks/` and creates `CLAUDE.md` as a symlink to `AGENTS.md`. `.claude/settings.json` gets the hook entry, the deny rules for the guard files and four git variables. With them, git does not wait for an editor or for its own login prompt.
- For Codex, it copies the git guard to `.codex/hooks/` and its hook entry to `.codex/hooks.json`. Codex runs that hook only after you trust the project and the hook `sstack git guard` in `/hooks`. The installer prints no permission rules for Codex and writes no `.codex/config.toml`.
- With `both`, it does the two, and the Claude Code deny rules also name the `.codex/` guard files. With `none`, it writes no `.claude/` or `.codex/` folder and no guard.
- It copies the templates: `AGENTS.md`, `GLOSSARY.md`, the decision record template in `docs/adr/` and the git hook in `.githooks/`.
- It creates a starter `.stack/check`, a starter `docs/agents/enforcement.md` and `docs/agents/permissions.md`. The last file lists the commands that the stack runs and the files that it writes, for any agent tool.
- It prints the allow rules for Claude Code. They cover the project path `.agents/skills/` and the Claude link `.claude/skills/`. `init` asks if it can write them (the recommended answer is yes), and `--write-permissions` writes them. The portable rules go to `.claude/settings.json`, and the rules for this machine go to `.claude/settings.local.json`. With them, `/build` runs with no prompt for each command.
- It switches on the git hook with `git config core.hooksPath .githooks`. If `core.hooksPath` already has a value, the installer keeps it and prints the command to run by hand. With `core.hooksPath` set, git stops running the hooks in `.git/hooks`. So if `.git/hooks` has a hook that is not a `.sample` file, the installer names it and does not set `core.hooksPath`. To set it anyway, run the installer again with `--replace-git-hooks`. In a linked worktree, the installer does not set `core.hooksPath`, because git shares that setting with the main checkout.

Without `--update`, the installer never overwrites a file. If a file already exists, the installer skips it and says so. If the project already has `.claude/settings.json`, the installer prints what to add by hand.

After the install, the installer prints the next steps. It prints only the steps that apply to your project. Do them before the first `/build`:

1. Fill in the `Project:` line and the check commands in `AGENTS.md`.
2. If the installer did not set `core.hooksPath`, turn on the git hooks as the installer says. Until then, no commit runs `.stack/check`.
3. Put the fast checks of your project in `.stack/check`: lint, format and typecheck. The agent cannot edit that file. Until you do, no commit runs a check, and every commit gets a warning. Each commit waits for that file, so keep its run time to a few seconds. Run the tests in CI. The merge gate blocks a pull request until its CI checks pass. On an empty repo, the first ticket adds the check commands. Put the fast ones in `.stack/check` after that ticket.
4. Type `/setup` once to choose the issue tracker.
5. Commit the new files and push them to the default branch on `origin`. `/build` makes each task branch from that branch. If the stack is not there, the build has no `AGENTS.md`, no skills, no git hook and no check.
6. Turn on branch protection for the default branch in the settings of the git host. The git guard checks only the agent, not a person or a tool with no guard. The stack does not set it.
7. For Codex only: trust the project, then trust the hook `sstack git guard` in `/hooks`. Until then, Codex skips the guard with no warning. In Codex, type `$name` where these steps say `/name`.
8. Type `/start` and say what you want done.

## Check the stack

The commands use Bun. The hooks and the installed scripts run on Node 22 or later.

```
bun run test
bun run lint:skills
bun run lint:style
```

`npm run test:node` runs the same tests on Node. `bun run lint:style` is not part of `bun run test`. CI runs it in both jobs, after the tests and `lint:skills`.

`bun run gen:codex` writes the Codex file of each skill when that file is missing or old. `bun run gen:assets` writes the copies in the `setup` skill when they differ from `hooks/`, `templates/`, `scripts/install.mjs` or `scripts/wizard-lib.mjs`. `bun run eval -- --dry-run` lists the evals and the budget cap, and starts no agent.

## Status

- A machine tests on every push to `main` and every pull request: CI runs `bun run test`, `npm run test:node`, `bun run lint:skills` and `bun run lint:style`.
- A person runs the evals of a skill with a real agent: `bun run eval -- --skill <name>`. The runner starts Claude Code. Tests feed the git guard the hook input of Codex.
- Not tested: the whole loop in one run, from `/grill` to a pull request that the merge gate merged. Not tested in Codex: the loop and the trust of the hook in the `/hooks` screen. The eval runner starts only Claude Code. Also not tested: `claude --worktree`, `codex --worktree` and Sandcastle.

## What the git guard cannot stop

The guard runs in Claude Code, and in Codex after you trust its hook. No other agent tool runs it. The guard reads the command that the agent is about to run. It cannot see a git alias in your own `~/.gitconfig`. It cannot see what a script file does. It cannot see what a person types in a terminal. The guard does not stop a commit or a push to `main` or `master`. Branch protection on the git host is the real barrier, and it is the only fence for those. The header of `hooks/git-policy.mjs` has the full list.

## Rules for changing the stack

Read `AGENTS.md`. Every rule in a skill says what enforces it (`Held by:`) or admits that nothing does (`No fence yet`). `.stack/enforcement.md` maps each rule of the stack to the check that holds it, and `tests/scripts/enforcement-map.test.mjs` keeps that map true.

## License

MIT. See `LICENSE`.

## Credits

See `NOTICE`. It lists every source file that we took from, with its author and license. No install route copies `NOTICE` or `LICENSE` into a project.
