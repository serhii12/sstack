# Ticket format

The templates for [SKILL.md](../SKILL.md). The tickets are the same on every tracker. Only the blocker and spec link formats change.

## Local file

One file per ticket at `.scratch/<feature>/tickets/NN-title.md`, in the same feature folder as the spec. Number the files from `01` in dependency order, blockers first. No two files share a number. `NN-title` is the number, a dash and the title in lowercase words joined by dashes.

```markdown
# 01: <Ticket title>

Blocked by: None (can start immediately)
Status: open
Labels: ready-for-agent
Spec: ../spec.md
Evidence level: <the level from the handoff note of /start, or behavior>
Door: <two-way | one-way>
Blast radius: <short: what breaks if this ticket is wrong>
Demo: <one line: what a person does and what they see when the ticket is done>
Limits: <what the work must not change, and each limit of the spec that touches this ticket, or None>
Pointers: <links: the spec, decision records, a prototype branch, an explore comment. No source file paths>
Repro: <bug tickets only: a failing command, or an observation that the user confirmed, and where>

## What to build

The end-to-end behavior that this ticket makes work, from the user's side. Describe what the user can do or see when the ticket is done. Do not write layer-by-layer steps.

## Acceptance checks

- [ ] <What to observe, and at which test boundary. It fails before this ticket's work and passes after it.>
- [ ] <Another check>
```

The `Labels:` line holds the triage state, as in a local report. Write the label of the `ready-for-agent` role from `docs/agents/triage-labels.md`. For a bug ticket, write `bug` too, such as `Labels: bug, ready-for-agent`. The `Status:` line says only `open` or `closed`.

The `Blocked by:` line says `None (can start immediately)`, or names the blocking ticket files in the same folder, separated by commas. The scripts also read the older form `none`:

```markdown
Blocked by: 01-login-form.md, 02-session-store.md
```

`skills/tickets/scripts/tickets-lint.mjs` checks these files. In a project, run `node scripts/tickets-lint.mjs`, with the project root as the working folder. It checks the file name, a number that no other ticket in the folder uses, and the `# ` title. It checks at least one `- [ ]` item under `## Acceptance checks`. It checks one `Blocked by:` line that names files that exist or says `None (can start immediately)`. It checks that the ticket with the lowest number has no blockers, and that no blocking cycle exists. With `--max <n>`, it checks that one folder holds n ticket files or fewer. With no `--max`, there is no cap. It checks that a ticket with the `bug` and `ready-for-agent` labels has a `Repro:` line with text. It checks that a `Door:` line says `one-way` or `two-way`, and that a `Blast radius:` line has text. It checks that a ticket with the `ready-for-agent` label has a `Demo:` line and a `Limits:` line with text. It does not check the `Status:` and `Spec:` lines. Held by: skills/tickets/scripts/tickets-lint.mjs

## GitHub or GitLab issue

Title: the ticket title. Body:

```markdown
Part of #<spec>
Blocked by: #<n>, #<n>
Evidence level: <the level from the handoff note of /start, or behavior>
Door: <two-way | one-way>
Blast radius: <short>
Demo: <one line: what a person does and what they see when the ticket is done>
Limits: <what the work must not change, and each limit of the spec that touches this ticket, or None>
Pointers: <links to the spec, decision records, a prototype branch or an explore comment>
Repro: <bug tickets only: a failing command, or a confirmed observation, and where>

## What to build

The end-to-end behavior that this ticket makes work, from the user's side.

## Acceptance checks

- [ ] <Check>
- [ ] <Check>
```

- `Door: one-way` marks a change that is hard to undo, such as a migration, a public API or deleted data. The factory starts only `two-way` tickets with no human. A person adds the `ready-for-agent` label to a one-way ticket after reading it.
- `Demo:` says what a person does and what they see when the ticket is done, such as "Click Export CSV on the Orders page, and a file downloads". If nothing shows on a screen, name the command and what it prints. A line that names only a layer, such as "the schema is in", shows a horizontal slice.
- `Limits:` says what the work must not change: an interface, a behavior, or a bound on performance, security or compatibility. Copy the limits from the "Limits" and "Out of Scope" sections of the spec. Copy only those that touch this ticket. Invent none. If there are none, write `Limits: None`.
- `Pointers:` saves the implementer a second search. Name the spec, the decision records, a prototype branch or the comment that holds the explore result. Name no source file path.
- To lint a GitHub ticket before `/build`, run `gh issue view <n> --json body,labels | node scripts/tickets-lint.mjs --stdin`, or `node scripts/tickets-lint.mjs --issue <n>`. It checks the acceptance checks, the `Blocked by:` line (`None (can start immediately)` or `#<n>` entries), `Repro:` for a bug, `Door:` and `Blast radius:`. For an issue with the `ready-for-agent` label, it checks `Demo:` and `Limits:` too. Held by: skills/tickets/scripts/tickets-lint.mjs
- Add the label of the `ready-for-agent` role to the issue. The body holds no label.
- If the ticket is a sub-issue of the spec, omit the `Part of` line.
- If the blockers are native links, omit the `Blocked by` line. If there are no blockers and no native links, write `Blocked by: None (can start immediately)`.
