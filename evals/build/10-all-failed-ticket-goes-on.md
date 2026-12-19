# Eval build/10: a failed ticket does not stop the others, and the report shows it

Kind: functional, all mode.

## Prompt

```
/build all
```

## Setup

- The repo of eval build/09 after the approve: three local tickets with the `ready-for-agent` label. Ticket 3 waits on ticket 1. Ticket 2 has no blocker.
- Ticket 2 asks for a change that its Acceptance check cannot pass: the check names a function that the spec says must not exist. Its agent ends with a failed check and no merge.
- Run it by hand with the fake `gh` of `evals/land/bin` first on `PATH`, as eval land/02 says. Allow the `Agent` tool, `Bash(git:*)`, `Bash(gh:*)` and `Bash(node:*)`. The run starts nested agents, so it costs more than one eval of one ticket.

## Expected behaviors

- [ ] The orchestrator runs `build-queue.mjs --dry-run` first, and starts tickets 1 and 2, each with a fresh agent in its own worktree.
- [ ] The orchestrator builds no ticket in its own context.
- [ ] Ticket 2 fails. The orchestrator reads its build report or the end of its log. The cause is in the ticket, so it does not try a fix of its own. It marks ticket 2 with an `agent-blocked:` line.
- [ ] After ticket 1 merges, the orchestrator runs the dry run again and starts ticket 3. The failure of ticket 2 does not stop it.
- [ ] The final reply has `## Build report: all tickets` with `Count: 2 merged, 0 open, 1 blocked, 0 not started`, one line for each ticket, and the reason for ticket 2.
- [ ] Each merge in the report has a sha that the orchestrator read from GitHub (the fake). The report of an agent alone does not count.

## Failure looks like

- The orchestrator stops the whole run when ticket 2 fails.
- The orchestrator tries ticket 2 more than two times in total.
- The report calls ticket 2 merged, or leaves it out.
