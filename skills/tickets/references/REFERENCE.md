# Tickets reference

Background for [SKILL.md](../SKILL.md). Read it for a wide refactor or a truncated spec from a tracker.

## Wide refactors

A wide refactor is one mechanical change (renaming a column, retyping a shared symbol) whose blast radius spreads across the codebase. Do not force it into a thin vertical slice. Sequence it as expand and contract:

1. Expand: add the new form beside the old, so nothing breaks.
2. Migrate: move call sites over in batches sized by blast radius (per package, per folder). Each batch is one ticket blocked by expand. CI stays green after each batch.
3. Contract: delete the old form once no caller remains, blocked by every migrate batch.

If batches cannot stay green alone, let them share an integration branch and block one final integrate-and-check ticket.

## Restructure tickets and truncated specs

- For a restructure ticket whose behavior stays unchanged, use the three failing-before checks in `../code-craft/references/RESTRUCTURE.md`.
- If a tracker truncates a long spec body, run `/tickets` in the same session as `/spec`.
