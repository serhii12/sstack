# Ship the ticket

Read this file from step 10 of [SKILL.md](../SKILL.md). `build` opens the pull request and merges it through the merge gate. The user types no other command for a low or medium risk.

1. Always open the pull request. A failed Acceptance check, an open `high` or `medium` finding and a high risk do not stop it. No fence yet
2. Those three stop only the merge. `land` decides open findings itself in one round, as its step 8 says. A high risk needs the word of the user or a person. Held by: skills/land/scripts/land-check.mjs
3. If the repo has no `origin` remote, skip step 10. Skip it for no other reason. A missing review file does not skip it: `land` loads `peer-review` to make it. If the push of land step 3 fails, stop there. Put the reason on the `Ship:` line of the report. No fence yet
4. If the user asked for no pull request, skip step 10. If the user asked for no merge, do a ready-only run of `land`. Do its steps 1 to 7, then the gate of step 8 with no `--merge`. Report `ready, no merge requested`. In both cases, say in one line what is lost. No fence yet
5. If git tracks the ticket file, commit the edit of step 9 first. Otherwise the preflight of land stops on a changed file. Held by: skills/land/scripts/land-check.mjs
6. Load the agent skill `land`. Do its steps 1 to 9 for this task branch and this ticket. Its ticket is the ticket of step 1. Its task name is the task name of step 2. No fence yet
7. A high risk stops at the hand-off of `land`, unless the user said in this session to merge it. Then land step 8 passes the words with `--owner-word`. In the all mode, a ticket agent never passes the words. It stops at the hand-off, and the orchestrator handles the merge. Held by: skills/land/scripts/land-check.mjs
8. Put the land report under the build report. Leave out the next command of land step 9. Step 11 of build gives it. Complete the `Ship:` line of the build report with the state of the land report. No fence yet
