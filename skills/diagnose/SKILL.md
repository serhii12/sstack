---
name: diagnose
description: Finds the cause of a bug, proves the fix with a regression test and ships through the merge gate. Load it first, before you read any code. Use when a test or command fails for an unknown reason, or a result is wrong. Use when a failure is flaky, or something worked before and now does not. Use when the user says "diagnose", "debug", "why does this fail", "I do not know why" or "this keeps breaking". Do NOT use for a question about what an error message means, or when the user knows the fix. The user can also type /diagnose.
---

# Diagnose

This skill finds the cause of a bug before it changes any code. A "red" run fails on the bug. A "green" run passes.

## Important

Follow these rules in this order. Print the `Red command:` line as plain text in your reply. A person or a script can search your reply for it.

1. Before you form any theory, run one command that goes red on the exact symptom. Then print `Red command: <command>`. Held by: evals/diagnose/01-failing-test-planted-bug.md
2. Before the first probe, edit or fix, write `Ranked causes:` with 3 to 5 causes in the notebook. Give each cause a prediction. Phase 3 has the format. Held by: evals/diagnose/01-failing-test-planted-bug.md
3. If one cause looks obvious, write the list too. Do not wait for an answer. Test the top cause next. No fence yet
4. If a fix leaves a new symptom, write a new `Ranked causes:` list in the notebook before the next change. After three failed fixes in a row, Phase 3 says what to do. No fence yet
5. Before you fix the cause, write a failing regression test. Give `test-craft` the agreed test boundary from Phase 5. Load it also for an existing regression test. Held by: evals/diagnose/01-failing-test-planted-bug.md (the load of `test-craft` only)
6. Test one cause at a time. Change one thing per experiment. No fence yet
7. Write every result in the notebook, including each disproved cause. A first cause that was right also gets an entry. Held by: evals/diagnose/01-failing-test-planted-bug.md (the notebook file only)
8. Before you show anything, write `<REDACTED>` in place of every secret. No fence yet

## When this skill fits

Use it for one failure that you can name as a symptom. A symptom is an error, a wrong output, a flaky test, or a slow run with a known before and after. This skill does not audit a codebase for problems that nobody saw.

If the user asks a quick question and wants a direct answer, answer it. Then stop. Offer the full diagnosis in one line: "Type /diagnose if you want me to reproduce it first."
No fence yet

If `GLOSSARY.md` or `docs/adr/` exists, read the glossary and the decision records for the area that you touch.

## Remove secrets first

Before you show a command, an output or a captured file, write `<REDACTED>` in place of every secret. This rule also applies to the notebook. Pass credentials to the command through environment variables. Quote only the lines that show the bug. If the redacted output does not give enough information to find the bug, say so and ask the user.
No fence yet

## Keep a notebook

The "notebook" is the running record of the diagnosis. Write each entry as soon as its step is complete. Save the notebook as a file outside the repo, at `$TMPDIR/sstack/diagnose-<short-name>.md`. Do not write it with a shell command. If `TMPDIR` is not set, use `/tmp`. Each entry holds the cause that you tested, the exact command, what happened, and what it rules in or out. For the format, read [REFERENCE.md](references/REFERENCE.md#notebook-format).

A disproved cause is a result. Record it with its evidence, then continue.
No fence yet

## Phase 1: One command that goes red on the bug

This phase is the hard phase. With a fast pass or fail command that goes red on this bug, you can find the cause. Without it, reading code does not find the cause.

Build the command with a failing test at the boundary that reaches the bug. If no test can reach the bug, read [REFERENCE.md](references/REFERENCE.md#ways-to-build-the-command). It lists the other ways in order.

If the failure happens only sometimes, raise the reproduction rate until you can debug against it. Give the rate as counts, for example "7 of 10 runs".

If you cannot build the command, stop and say so. List what you tried. Ask the user for access to an environment that reproduces the bug, or for a redacted capture. Temporary logging on your branch needs no permission.

After you run one command at least once, this phase is done. Show the invocation and the redacted output. The command must have these properties:

- It is red on this bug. It checks the exact symptom of the user. "It did not crash" is not a check.
- It is repeatable. It gives the same verdict on every run, or a stated rate as counts.
- It is fast. It takes seconds, not minutes.
- You can run it yourself, without a person.

Form no theory until this command exists. Guessing before the command exists is the failure that this skill prevents.
No fence yet

## Phase 2: Reproduce and shrink

Run the command and watch it go red. Make sure that it shows the failure that the user described. A nearby failure is a different bug. Capture the exact symptom (error message, wrong output, timing), so that you can compare the fix with it.

Then shrink the command to the smallest case that still goes red. Cut one input, caller, setting or step at a time. After each cut, run the command again. This step is done when removing any one remaining piece makes the command go green. The small case becomes the regression test in Phase 5.
No fence yet

## Phase 3: Rank the causes before you test one

Before you test any cause, do these steps. If one cause looks obvious, or you already read its code, do them too. One guess holds you to the first idea that fits.

1. Write the notebook file again as a whole. Keep every earlier entry, and add `Ranked causes:` below them. Do not append the list with an edit. Do this before the first probe, edit or fix.
2. Write 3 to 5 causes under it, most likely first. Give each cause one line with its prediction.

Use this form for each prediction:

> If <X> is the cause, then <changing Y> makes the bug go away and <changing Z> makes it worse.

If you cannot state the prediction, make the cause more specific or remove it. The user can read the list in the notebook. The user can know of a recent change, or of a cause that is already ruled out. Do not wait for an answer. Test the top cause next. If the user ranks the list again, follow the new order.

If a fix leaves a new symptom, write a new `Ranked causes:` list in the notebook before the next change.

A fix is a change that you make in Phase 5 to remove the cause. It fails when the Phase 1 command stays red after it. After three failed fixes in a row, make no fix until a Phase 4 experiment proves a cause. First write a new `Ranked causes:` list. Put a design cause first in it, such as a wrong interface or a state that two modules own. Tell the user in one line that the cause can be in the design of the module. Do not wait for an answer. Test the top cause next.
No fence yet

## Phase 4: Test one cause at a time

Each experiment tests one cause and its prediction. Change one thing per experiment. Repeat each experiment enough times to see the rate change.

- If the code that runs differs from the code that you read, rebuild what runs first. For a temporary check, write a probe. Read [REFERENCE.md](references/REFERENCE.md#rebuild-what-runs).
- If the environment has a debugger or REPL, use it. If it has none, add a few logs at the boundaries that tell the causes apart.
- Tag every debug log with one unique prefix, such as `[DEBUG-a4f2]`. Then cleanup is one grep.
- An "asynchronous error" appears after the work that caused it. Before you trust its stack trace, make the error synchronous.
- For a performance regression, logs usually mislead. First measure a baseline (a timing script, a profiler, a query plan). Then bisect.

Write each result in the notebook, proved or disproved.
No fence yet

## Phase 5: Fix and regression test

For a diagnosis only, remove your probes and debug logs. Report the cause, evidence and notebook path now. Make no fix, commit or pull request. Otherwise use a dedicated task branch. On a clean default branch, start a new task branch from the latest default branch on `origin`. Never mix unrelated edits into the fix. If you need access to continue, report what is missing. No fence yet

Fix the cause where it starts. The place where the error appeared can be far from the cause. A setting that hides the failure, such as a longer timeout or a disabled feature, is a workaround. Measure its cost and label it a workaround.

Write the regression test before the fix. Use the public interface where the small case shows the bug. Pass it to `test-craft` as the agreed test boundary, also for an existing regression test. Do not wait for confirmation. If the skill does not load, report it and continue at that interface. If the only boundary is too shallow, the missing module boundary is the finding. Write it down and report it. Tell the user that `/improve-codebase <area>` can plan a new module boundary for it.

If the existing failing test already is the regression test, say so. Then do these steps:

1. Turn the shrunk case into a failing test at the boundary.
2. Watch the test fail on the symptom. If you forced the red with a change to code or a fixture, diff it against a clean copy. The diff must show the change.
3. Apply the fix. Watch the test pass.
4. Run the Phase 1 command again on the original case. If it is still red, return to Phase 3 and write a new `Ranked causes:` list first. For a flaky bug, show the new rate as counts, for example "0 of 1,000 runs".
No fence yet

## Phase 6: Remove debug code, prove and ship

Before you say that the work is done, make sure that each item is true:

- The Phase 1 command no longer reproduces the bug.
- The regression test passes, or you wrote down the missing boundary.
- A grep for the debug prefix finds nothing.
- You deleted the throwaway scripts, or moved them to a folder that is marked for debug.

If another workflow owns the fix round, return the fix and both runs to that caller. Never start a second ship run. Otherwise follow these steps:

1. Commit the fix and regression test on the task branch. Name the proven cause in the message.
2. Use the branch name after the last `/` as the task name. Give `prove` the task name, ticket or user request, and both runs for `red-then-green` proof. For a `fail`, fix once and prove again. Report any remaining failure.
3. Load `peer-review` with the task name, default branch as base, ticket or request, and agreed test boundary.
4. Load `land` with the same task and ticket or request. Ship only through `land-check.mjs --merge`. Honor a request for no push, no pull request or no merge. Include the land state in the report.
Held by: skills/land/scripts/land-check.mjs (merge only)

Report the cause and the experiment that proved it. Then report the disproved causes, the fix with its rate before and after, any workaround with its cost, and the notebook path. If the cause is upstream, offer to send the maintainer the repro. Ask the user before you send.
No fence yet

## Troubleshooting

- Problem: the shell does not show `TMPDIR`. Fix: write the notebook to `/tmp/sstack/diagnose-<short-name>.md`.
- Problem: the Phase 1 command goes green on the first run. Cause: the command does not reach the real code path, or the failure is intermittent. Fix: rebuild the command, or raise the rate.
