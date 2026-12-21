---
name: tickets
description: Split one spec or agreed plan into small tickets with acceptance checks and named blockers. One approve publishes them and builds them all.
argument-hint: "[spec issue number, URL or path]"
disable-model-invocation: true
---

# Tickets

`tickets` is a typed workflow. The user types `/tickets`, or `spec` follows its steps after the breakdown. It splits one spec, or a plan that the user agreed in this conversation, into tickets. A ticket is a piece of work that a fresh session can finish alone. Each ticket names the tickets that block it. A blocking ticket must finish before the blocked ticket can start.

Each ticket is a thin working piece (Matt Pocock calls it a tracer bullet). It cuts a narrow path through every layer that the change touches, such as data, logic, interface and tests. When the ticket is done, something works, and the user can check it alone.

## Important

Publish nothing before the user gives a clear yes, such as "approve" or "yes".
The approve also starts the build of every ready ticket in this run, as step 9 says. "approve, no build" publishes only.
No fence yet

## Steps

1. Find the tracker. Read `docs/agents/tracker.md` and use its "Publish tickets" section. If the file is missing, write local files under `.scratch/<feature>/tickets/`. Tell the user that they can type `/setup` to choose a tracker.
2. Find the spec. If the user typed a reference after `/tickets` (an issue number, a URL or a path), fetch it. Read its full body and comments. If the user typed no reference, use the spec published in this session. If there is no spec, use a plan that the user agreed in this conversation. In the steps below, "the spec" also means that plan. If there is neither, stop. Tell the user to type `/spec` first.
   No fence yet
3. Read the area. Read `GLOSSARY.md` and the decision records in `docs/adr/` that touch this change. Read enough of the code to see its current state. Use the words of the glossary in every title and description. Check for prefactoring: a change to the existing code that makes the feature easier to add. "Make the change easy, then make the easy change." Put prefactoring tickets first. To judge a prefactoring, load the agent skill `code-craft`. A merge of shallow modules that the feature needs is a prefactoring ticket. Its acceptance check follows the restructure section of [REFERENCE.md](references/REFERENCE.md). Do not edit the spec. If the code now clashes with a decision in the spec, name the clash at the top of the breakdown. Then continue. If the spec has no agreed test boundary, name the gap at the top of the breakdown. Then continue. Pick a boundary for each acceptance check. Mark it "proposed by the agent". The user can type `/grill` to settle a clash or a gap.
   No fence yet
4. Draft the tickets under the ticket rules and the size rules below.
5. Show the breakdown and ask (format below). Revise the breakdown until the user approves it. This approval is the only human step before the build. It approves the label `ready-for-agent` and the build of each two-way ticket.
6. Publish blockers first, so each ticket can name real blockers. Copy the evidence level of the handoff note in this session to the `Evidence level:` line of each ticket. If there is no note, write `behavior`. Follow `docs/agents/tracker.md`. Use the templates in [TICKET-FORMAT.md](references/TICKET-FORMAT.md). For local files, use the same `<feature>` folder as the spec. On GitHub or GitLab, if the spec is an issue, make each ticket a sub-issue of it. If the tracker doc has native blocking links, use them. Give each ticket the `ready-for-agent` state, as the next section says.
   No fence yet
7. Check the tickets. For a GitHub ticket, run `node scripts/tickets-lint.mjs --issue <n>` for each ticket. Fix the body with `gh issue edit`. Skip the rest of this step for GitLab. For local tickets, run `node scripts/tickets-lint.mjs`, with the project root as the working folder. It checks every file under `.scratch/*/tickets/`. Fix every problem that it prints. It has no cap on the number of tickets. If the project or the user set a cap, add `--max <n>`. Run it again until it exits 0. Exit code 2 means that the script cannot run. If the script is missing or exits 2, read each file for the same checks. Then say in your report that the lint did not run. Held by: skills/tickets/scripts/tickets-lint.mjs
8. Report. Do not close or edit the spec. Reply with the list of tickets (link or path, title, blockers). Then show the frontier. List the tickets that can start now. For each other ticket, name the tickets that it waits on. A ticket with open blockers waits.
   Before the build, run `git status --short -- GLOSSARY.md docs/`. If it lists files, name each one in the report. A task branch starts from the default branch on `origin`. So the build and its reviewers read the old glossary and records. Tell the user to commit them and put them in that branch. Then the user says "build all the tickets". Skip step 9. No skill commits the local spec and ticket files under `.scratch/`. The build reads them from this checkout.
9. Build. If the user said "approve, no build", or asked for no build, stop here. Name the manual way: `/build all`, or `/build <ticket>` for one ticket. If `.github/workflows/agent-build.yml` exists, the label starts a remote build of each ticket. Say so, and start no local run. Otherwise, open `../build/SKILL.md` and follow its all mode in this same run, with these tickets. Do not wait for a new message of the user.
   No fence yet

## The ready-for-agent state

Matt Pocock's `to-tickets` marks each new ticket `ready-for-agent`. A ticket needs no triage, because the user approved it. The user's "approve" on the breakdown is the approval. It is also the label approval. Do not ask the user to add the label by hand. Do not ask a second time. Follow these rules:

- Take the label name for the `ready-for-agent` role from `docs/agents/triage-labels.md`. If the file is missing, use `ready-for-agent`.
- On GitHub or GitLab, add that label to each ticket issue. If the label does not exist, create it as the tracker doc says.
- In a local file, write the label on the `Labels:` line of the ticket. The `Status:` line stays `open`.
- Give the state also to a ticket with open blockers, as `to-tickets` does. Its `Blocked by:` line keeps it off the frontier until each blocker is done.
- A ticket with `Door: one-way` gets the label only if the user said so in the breakdown approval. Otherwise add no label. The user adds it after reading the ticket, and the factory then starts it. Say so in the report.
- If the user asks for no label, add none.
- An older tracker doc can say "Add no label" under "Publish tickets". Still add this state.

Then the user can type `/triage` and ask "What is ready to build?". The list holds these tickets. Held by: evals/tickets/06-ready-state-shows-in-triage.md

## Ticket rules

- One thin working piece. Ask of each ticket: "what can I demo or check when this is done?". Write the answer on the `Demo:` line of the ticket. An answer that names a layer shows a horizontal slice. An example is "the schema is in". Cut it again. Held by: skills/tickets/scripts/tickets-lint.mjs (the line only), evals/tickets/08-layer-shaped-spec.md
- One context window. A fresh session that has never seen this conversation can finish the ticket. No fence yet
- Acceptance checks that can fail. Each check names what to observe and where. The "where" is a test boundary that the spec agreed and that exists when the ticket is done. Each check fails before the work of the ticket and passes after it. A check that already passes at the start checks nothing. Rewrite it or drop it. No fence yet
- Real blockers only. `Blocked by:` names only tickets that must finish before this ticket can start, or says `None (can start immediately)`. The first ticket has no blockers. No chain of blockers leads from a ticket back to itself. Held by: skills/tickets/scripts/tickets-lint.mjs (local tickets only)
- Shared code. If a ticket cannot be built correctly without the change of another ticket, that is a real blocker. An example is two tickets that must rewrite the same function. Tickets that only touch nearby code stay parallel. The user approves each edge in the breakdown. No fence yet
- A bug ticket has a `Repro:` line: a failing command, or an observation that the user confirmed, with where it was seen. Held by: skills/tickets/scripts/tickets-lint.mjs
- Each ticket has `Door:` and `Blast radius:` lines, as TICKET-FORMAT.md says. `Door: one-way` marks a change that is hard to undo, such as a migration or a public API. Held by: skills/tickets/scripts/tickets-lint.mjs
- Each ticket has a `Limits:` line. It names what the work must not change, and each limit of the spec that touches this ticket. Take the limits from the "Limits" and "Out of Scope" sections of the spec. Invent none. If the spec gives none, write `None`. Held by: skills/tickets/scripts/tickets-lint.mjs (the line only)
- Each ticket has a `Pointers:` line with links to the spec, the decision records, a prototype branch or an explore comment that the implementer needs. The line saves a second search of the area. Keep the no-paths rule. No fence yet
- No source file paths or code. They go stale. One exception: a snippet from a prototype that states a decision more exactly than prose. Mark it as from the prototype. No fence yet

## Fewer, bigger tickets

Too many tickets is the most reported problem of the skill that we started from. So follow these rules:

- Start from the fewest tickets that keep each ticket inside one context window. One ticket is a valid result.
- Merge what cannot be tested alone. If the checks of a ticket can pass only after the work of another ticket is in, merge the two. Also merge two tickets that always change together.
- Keep apart what can be tested alone. If two pieces can be tested alone and change apart, keep them apart. If a merge makes a ticket too big for one session, undo it.
- There is no cap on the number of tickets. If a breakdown is long, check whether the spec holds two features. If it does, say so in the breakdown. The user can split the spec.

No fence yet

Read [REFERENCE.md](references/REFERENCE.md) to sequence a wide refactor, or to handle a truncated spec.

## Breakdown format

```
Breakdown for <spec title>. 4 tickets.
Gaps: <a clash or a missing test boundary, or "none">

1. <Title>
   Blocked by: None (can start immediately)
   Delivers: <the end-to-end behavior, in one line>
   Checks: <the acceptance checks, short>
   Door: two-way | one-way. Blast radius: <short>

2. <Title>
   Blocked by: 1
   Delivers: ...
   Checks: ...

Merged: <tickets you merged and why, or "none">
Is each ticket the right size, or is it too big or too small?
Are the blocking edges right? Does each ticket depend only on tickets that must finish before it can start?
Should any ticket be merged or split?
Reply "approve" to publish the tickets and build them all, or "approve, no build" to publish only. To merge a high risk with no other stop, add "merge everything". Or tell me what to change.
```
