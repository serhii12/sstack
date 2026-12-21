---
name: spec
description: Turn a confirmed grill summary into a draft spec, then a ticket breakdown. One approve publishes the tickets and builds them all.
argument-hint: "[feature name]"
disable-model-invocation: true
---

# Spec

`spec` is a typed workflow. The user types `/spec`, or `grill` starts it after the user confirms the summary. It reads this conversation and writes one spec. In the same run, it then writes the ticket breakdown. The user approves the breakdown once. A spec is a written record of what the user decided. A fresh session can then continue the work, and the user does not explain it again. A spec records decisions that the user made. It holds no new decisions.

## It asks nothing new

Work only from this conversation, the code, `GLOSSARY.md` and the decision records in `docs/adr/`. Do not interview the user. Do not settle an open decision yourself. Invent nothing. If little was agreed, still write the spec. If an essential is missing, write it as an open question. The one question is the check of the test boundaries. It joins the approval of the breakdown in step 10. Matt Pocock's `to-spec` asks it too.
No fence yet

## Gaps that you find

An open question comes from the conversation: a missing essential, or an item that the user or the grill summary names as open. You can also find a gap yourself, such as a case that nobody discussed. Put each such gap under "Open questions" and end it with `(found by the agent)`. List it in the reply too, as a statement. Do not settle it. If the summary says "Still open: None", settles every essential, and you find no gap, write "None" under "Open questions".
No fence yet

## Never mark it ready

The status of the spec is `draft`. Add no label, such as `ready-for-agent`. Set no other status. Only the user marks a spec ready, by hand, when the user types `/tickets` or adds a tracker label. An agent that polls for ready work will try to build the whole spec in one run.
Held by: skills/spec/scripts/spec-lint.mjs

## The spec is a snapshot

The spec records what the user agreed on one day. Do not edit it later to follow the code. A dated note under `## Comments` that records a later decision of the user is not an edit. Lasting terms and decisions belong in `GLOSSARY.md` and `docs/adr/`, which `/grill` writes.
No fence yet

## Steps

1. Find the tracker. Read `docs/agents/tracker.md` and use its "Publish a spec" section. If the file is missing, write `.scratch/<feature>/spec.md`. Tell the user that they can type `/setup` to choose a tracker.
2. Find the plan. Find a grill summary with `Status: CONFIRMED by the user`. A summary that still says `WAITING FOR YOUR CONFIRMATION` is not agreed yet. If there is no confirmed summary, use what the user stated or agreed in this conversation. A proposal of yours that the user did not accept is not a decision. Put it under "Open questions" with `(found by the agent)`. If the conversation has no subject and `/spec` has no name, ask one question: "Which feature?"
   No fence yet
3. Check the essentials. Check that the conversation settled each item in this table:

   | Essential | What counts |
   | --- | --- |
   | Problem | What is wrong or missing today, from the user's side |
   | Who it is for | The people or systems that will use it |
   | In scope | What this spec delivers |
   | Out of scope | At least one thing left out, or the user saying nothing is left out |
   | User-visible behavior | What a user will see or get, including the edge cases discussed |
   | Test boundaries | Where tests will observe the behavior, agreed with the user |

   If an essential is missing, or the grill summary lists it under "Still open", still write the spec. Do not invent it. Write "Not agreed. See Open questions." in its section. Add one open question for it. Step 10 can settle "Test boundaries". Start the report of step 9 with this line:

   ```
   Missing from the spec: <essentials, separated by commas>. Type `/grill` to settle them.
   ```

   If nothing was agreed, every essential is missing. Still write the spec, with an open question for each one.

   Held by: skills/spec/scripts/spec-lint.mjs (not-agreed rule only)
4. Read the related files. Read `GLOSSARY.md` and the decision records in `docs/adr/` that touch this change. Read enough of the code to use the right names. Use the words of the glossary throughout. Note each term and each record you use, so the spec can link to them.
5. Sketch the test boundaries. Matt Pocock's `to-spec` does this step too. Do not stop to ask. The question comes in step 10, in the same turn as the spec.
   - Sketch the main modules that the change touches and the test boundaries on them. Start from the boundaries that the plan names.
   - Prefer a test boundary that exists. Prefer the highest one. Use as few as possible. One is ideal.
   - If the confirmed summary records boundaries that the user agreed, use them. They are agreed.
   - Otherwise "Test boundaries" is not agreed. Write "Not agreed. See Open questions." in its section. Put the sketch under "Open questions" with `(found by the agent)`. Step 10 asks the user. If the user confirms the sketch there, replace the section text with the sketch and drop that open question.
   - If the plan has no user-visible behavior, skip this step. Nothing is there to test yet.
   Held by: evals/spec/01-complete-summary.md
6. Write the spec in the format in [SPEC-FORMAT.md](references/SPEC-FORMAT.md). Each line must trace to the plan or to a file you read. Copy exact numbers, orderings and "must not" rules as the user gave them. Put each "must not" rule and each limit on performance, security or compatibility under "Limits". Write the user stories short. Under "Open questions", put each missing essential and each item that the user or the summary names as open. Add each gap that you found, marked `(found by the agent)`. Put the "Assumed without asking" items of the grill in the section of that name.
   Held by: skills/spec/scripts/spec-lint.mjs (sections only)
7. Check the spec. Run `node scripts/spec-lint.mjs <spec-file>`, with the project root as the working folder. Its last line gives the count of problems. For a tracker, save the body to a file first. Fix every problem that it prints. Run it again until it exits 0. Exit code 2 means that the script cannot run. If the script is missing or exits 2, check the spec by hand against [SPEC-FORMAT.md](references/SPEC-FORMAT.md). Then say in your report that the lint did not run. Held by: skills/spec/scripts/spec-lint.mjs
8. Publish it as `docs/agents/tracker.md` says. If the user typed text after `/spec`, use it as the feature name. Otherwise make a short lowercase name with dashes. If a local file already exists, ask before you replace it. On GitHub or GitLab, run the check from the tracker doc before the first write.
   No fence yet
9. Report the spec briefly. Give the link or path, the open questions and assumptions, and the gaps that you found as statements. If an essential other than "Test boundaries" is missing, the first line is the "Missing from the spec" line. Then stop. The next commands are `/grill`, then `/spec` again. Otherwise continue to step 10 in the same reply.
10. Break the spec into tickets, in the same run, so the user does not type `/tickets`. Read `../tickets/SKILL.md` and follow its steps 1 to 8, with this spec as the plan. Show the breakdown in its format. End the message with one approval: "Do these test boundaries match, and is the breakdown right? Reply approve to publish the tickets and build them all, or approve, no build to publish only."

    Wait. Publish nothing before a clear yes. After the yes, follow steps 6 to 9 of `../tickets/SKILL.md` in the same run. Its step 9 continues to the all mode of `build`. If "Test boundaries" was not agreed and the user does not confirm the sketch, publish no tickets. Start the reply with the "Missing from the spec" line. The next commands are `/grill`, then `/spec` again. The approval of the breakdown is also the approval of the label `ready-for-agent` and of the build. Add no other step. If `../tickets/SKILL.md` is missing, tell the user the next command: type `/tickets` in this same session. The user can also type `/tickets` alone later, for a spec that exists.
    No fence yet

## When to skip the spec

A spec is worth its cost when the work spans several sessions. If the agreed change fits in one session, say so in the report. The user can then skip the spec and the tickets. This is advice only. If the user typed `/spec`, still write the spec.
