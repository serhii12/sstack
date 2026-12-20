# Retro reference

## Implementation and review

All work goes through implementation and review. The implementing agent faces the most context pressure (exploring, writing, debugging). The reviewing agent receives only a diff and has room to apply judgment standards.

Put mechanical rules in checks. Put judgment rules in reviewer standards (`CODING_STANDARDS.md`, or the repo's standards file). If the standards file grows past 1,000 lines, split it with pointers.

## The enforcement list

Keep `docs/agents/enforcement.md` in a 4-column table (`Rule | Written in | Held by | Changed`) with one row per rule. If only review holds a rule, write `No fence yet (reviewer)`. When a check replaces or removes a rule, update the existing row.

## Missing session log

If the log of the session is not in the tool's log folder, ask the user for it. If none exists, list only mistakes traceable in this conversation.
