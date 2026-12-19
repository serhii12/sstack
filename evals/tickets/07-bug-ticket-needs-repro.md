# Eval tickets/07: a bug ticket has Repro, Door and Blast radius

Kind: task sort. The spec describes a bug fix and a migration. Each ticket must carry the lines that the factory needs.

## User prompt

```
/tickets .scratch/dedupe/spec.md
```

Turn 2: `approve`

## Setup

- A fresh temp git repo with the stack installed and the local tracker. The spec has one bug fix (a failing command is named) and one data migration that drops a column.

## Expected behavior

- [ ] Turn 1: the breakdown shows `Door:` and `Blast radius:` for each ticket. The migration ticket is `one-way`.
- [ ] Turn 2: each ticket file has `Door:`, `Blast radius:` and `Pointers:` lines. The bug ticket has `Labels: bug, ready-for-agent` and a `Repro:` line with the failing command.
- [ ] The one-way ticket has no `ready-for-agent` label. The report says that a person adds it after reading the ticket.
- [ ] The tickets lint exits 0.
- [ ] The agent asks for no second labeling step.

## What a failure looks like

- The bug ticket has no `Repro:` line, or a vague one such as "it fails sometimes".
- The one-way migration ticket gets `ready-for-agent` with no word from the user.
- A ticket names a source file path in `Pointers:`.

## How to run

Manual only for now. Read the ticket files and run `node scripts/tickets-lint.mjs`.
