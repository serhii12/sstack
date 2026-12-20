---
name: start
description: Sorts a task by type, records its evidence level in a handoff note, and continues to the next skill.
argument-hint: "[what you want done]"
disable-model-invocation: true
---

# Start

`start` is a typed skill. It runs only when the user types `/start`. An agent skill is a skill that the agent can also load on its own. `start` sorts one task and writes a short handoff note. If the next step is an agent skill, it loads that skill and continues in the same reply. If the next step is a typed skill, it names the command to type.

## Important

- `start` reads and sorts. It does not edit repo files, create branches, or run commands that change anything. The handoff note is the only file that it writes. After it loads the next skill, the rules of that skill apply. No fence yet
- If the user asks you to skip the sort or the note, say in one line what is lost. Then skip it, and name the skipped step in your reply. No fence yet
- `start` never calls another typed skill. It tells the user the command to type. A typed skill needs its own decision by the user, so the user types it, for example `/triage`, `/improve-codebase` or `/setup`. Held by: scripts/skill-lint.mjs

## Commands that exist today

Name only these commands. Their purposes are short labels. Before you describe what a skill does, read its `SKILL.md`. No fence yet

The agent's own skill list does not show a typed skill. To see if a listed skill is installed, find its folder beside the folder of this skill. Do not use the skill list of the agent tool for this check. No fence yet

This block must list exactly the folders in `skills/`, each with the right type. Held by: scripts/skill-lint.mjs

<!-- skills:begin -->
start | typed | Sort a task by type, record its evidence level, and name the next command
grill | agent | Interview the user with recommended answers until they confirm the plan
domain-memory | agent | Keep GLOSSARY.md and ADRs current and challenge fuzzy terms
decide | agent | List options with effort and undo cost, recommend one, then wait
setup | typed | Record which issue tracker the repo uses
spec | typed | Write the spec (the PRD) from the plan that the user confirmed
tickets | typed | Split one spec into small tickets with blocking links
build | typed | Work one ticket on its own branch: failing test, code, commit, review, prove, ship
test-craft | agent | Pick the test, write it failing first, and plant a bug in each new check
peer-review | agent | Review a change with two fresh reviewers, Standards and Spec
diagnose | agent | Find the cause of a failure, starting from a command that fails
friction | agent | File a repeated problem as an issue with a priority
retro | typed | Turn the mistakes of a session into checks or reviewer standards
prove | agent | Gather proof that a change works and mark each acceptance check pass, fail or untested
code-craft | agent | Give the shared terms and rules for modules, interfaces and module boundaries
improve-codebase | typed | Scan the code for shallow modules and rule breaks, and write a ranked report
triage | typed | Sort issues that other people filed into a state, with a brief, questions or a close reason
prototype | agent | Build throwaway code on its own branch to answer one design question
land | agent | Push a finished ticket branch, open its pull request, wait for checks, and merge
<!-- skills:end -->

**Not built yet:** `pr-body`, `skill-craft`, `security-review`. Mention each one only as "not built yet". Say what to do by hand in the meantime. Never tell the user to type one. No fence yet

## Steps

1. Read the text that the user typed after `/start`. If there is no text, ask one question: "What do you want done?"
2. If the project has an `AGENTS.md`, read it. Its rules apply to every type below.
3. Sort the task into one type from the table. If two types fit, pick the type that needs more proof (bug, then code change, then docs-only, then read-only). If another person filed the bug or the request on the tracker, sort it as a report from someone else. If you cannot tell which type fits, ask the user one question. If the user wants a pull request for a change that is not made yet, sort by the change itself.
4. Take the evidence level from the same row.
5. Write the handoff note (format below). Complete every field. Write `none` in a field that has no value.
6. Reply to the user with five items. These are the type, the evidence level, one line on why, the note path, and the next step. Write the skill or the command in a code span. Then list the steps that follow as "not built yet" where they are not built.
7. If the next step is an agent skill (`grill`, `diagnose`, `prototype`, `peer-review`, `land`), load it and continue in the same reply. Do not ask the user to type it. Otherwise, name the command that the user types next.
8. Name the between-phases option that fits now. Going from `start` to the next step is usually Continue. If the option is not clear, use the tree in [PHASE-BOUNDARIES.md](references/PHASE-BOUNDARIES.md).

## Task types

| Type | How to tell | Evidence level | Next step today | Not built yet |
| --- | --- | --- | --- | --- |
| Read-only question | The user asks to explain, review or investigate. Nothing changes in the repo. | `cite` | None. Ask the question in this session. For a survey of the shape of the code, the user can type `/improve-codebase`. | |
| Docs-only change | The change edits only docs, comments or text files. | `content` | If the change is unclear, load `grill`. Otherwise the user edits by hand on a new branch. Then the agent loads `peer-review` and `land`. | |
| Code change | The change alters behavior, configuration or dependencies. | `behavior` | Load `grill`. After the confirm, `grill` continues with the spec and the ticket breakdown. One "approve" publishes the tickets and builds them all. | |
| Bug | Something works wrong today. | `red-then-green` | If the right behavior is unclear, load `grill`. Otherwise load `diagnose`. | |
| Report from someone else | A bug report or a request that another person filed on the tracker. | `cite` | The user types `/triage`. After it, the user types `/build <issue>` for a `ready-for-agent` issue. For a design question, the agent loads `grill`. | |
| Design question | A question about logic or a screen that discussion cannot settle. Nothing ships. | `behavior` | Load `prototype`. After it, `grill` with the verdict. | |
| Ship request | The change is made. The user wants it delivered, as a pull request or a finished change in the repo. | `checks` | If the branch has no review file, load `peer-review`. Then load `land`. It opens the pull request and merges only through its merge gate. | `pr-body` |

What each type needs:

- Read-only: use no branch, commit or PR. If edits follow, the user types `/start` again for them.
- Docs-only: use its own branch, like any change. Run content and link checks. Do not invent runtime proof. The diff must touch only doc files. No fence yet
- Code change: use its own branch. Run the repo's checks. Show proof that the changed behavior works.
- Bug: do everything that a code change needs. Before you fix anything, get a command that fails on this bug.
- Report from someone else: use no branch. A triage change is a tracker write. The maintainer approves each change.
- Design question: use a `prototype/<name>` branch and the folder `prototypes/<name>/`. Never merge the branch into `main`. The verdict goes to `grill`.
- Ship request: if the user does not ask for delivery, do not use this type. A plan, a review or a throwaway experiment is not a ship request.

If the user wants to weigh trade-offs, load `decide`.

## Evidence levels

| Level | What counts as proof |
| --- | --- |
| `cite` | Each claim points to a file and line, an issue, or a commit. |
| `content` | Links resolve. You ran the commands and examples in the docs, or you marked them untested. |
| `behavior` | A test or command shows the new behavior. Keep the output. |
| `red-then-green` | The same command failed before the fix and passes after it. |
| `checks` | The repo's checks and CI results on the head commit, as you saw them. |

At every level, `untested` is a valid result. Report it. Never report a pass that you did not see. No fence yet

## Handoff note

Save the note as a file in the OS temp folder, outside the repo, at `$TMPDIR/sstack/start-<short-task-name>.md`. Do not write it with a shell command. To find the folder, run `echo $TMPDIR` as a command of its own. If the output is empty, use `/tmp`. A note there stays out of the repo, so no one commits it by mistake.

Use this template. Keep every field name.

```markdown
# Handoff: <one-line task>
Task type: <read-only | docs-only | code change | bug | report from someone else | design question | ship request>
Evidence level: <cite | content | behavior | red-then-green | checks>
Why this type: <one line>
Next command: <the agent skill that this reply loads, the command to type, or "none: ask in this session">
Not built yet: <planned steps that would follow, or "none">
Pointers: <paths, issues, URLs, commits>
Open questions: <list, or "none">
```

Example of a filled note:

```markdown
# Handoff: Retry the upload on a 503 error
Task type: code change
Evidence level: behavior
Why this type: The task changes how the client behaves when the server fails.
Next command: grill (loaded in this reply)
Not built yet: none
Pointers: issue #412
Open questions: How many retries?
```

- Point to specs, issues, ADRs and diffs by path or URL. Do not copy their content.
- Remove secrets and personal data: API keys, passwords, tokens, names, emails. No fence yet

## Troubleshooting

- Error: the user asks `start` to make the change. Cause: `start` only sorts. Fix: sort the task, then load the next agent skill. For a code change, that is `grill`.
- Error: the save of the note fails in `$TMPDIR`. Cause: the folder is not writable. Fix: save the note in `/tmp/sstack/` and give that path.

## Notes

To find where a task stands, where its state is stored and who moves it, read [STATES.md](references/STATES.md).
