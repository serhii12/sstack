# Ship the ticket

Read this file from step 10 of [SKILL.md](../SKILL.md). `build` opens the pull request and merges it through the merge gate. The user types no other command for a low or medium risk.

1. Always open the pull request. A failed Acceptance check, an open `high` or `medium` finding and a high risk do not stop it. No fence yet
2. Those three stop only the merge. The pull request stays open for a person. Held by: skills/land/scripts/land-check.mjs
3. If the review did not run or the repo has no `origin` remote, skip step 10. Skip it for no other reason. If the push of land step 3 fails, stop there. Put the reason on the `Ship:` line of the report. No fence yet
4. If the user asked for no pull request, skip step 10. If the user asked for no merge, stop after land step 5 opens the pull request. In both cases, say in one line what is lost. No fence yet
5. If git tracks the ticket file, commit the edit of step 9 first. Else the preflight of land stops on a changed file. Held by: skills/land/scripts/land-check.mjs
6. Read [land](../../land/SKILL.md). Do its steps 1 to 9 for this task branch and this ticket. Its ticket is the ticket of step 1. Its task name is the task name of step 2. No fence yet
7. Run each command of that file from the checkout of the task. Each `scripts/<file>` path in it is in the land skill folder. No fence yet
8. A high risk stops at the hand-off of that file. The pull request stays open, and the run ends. A person merges it on GitHub. The user can also type `/land <n> merge it` here. Held by: skills/land/scripts/land-check.mjs
9. Put the land report under the build report. Leave out the next command of land step 9. Step 11 of build gives it. Fill the `Ship:` line of the build report with the state of the land report. No fence yet
