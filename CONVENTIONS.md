# Conventions for this stack

These judgment rules apply to every skill in this repo. Automated checks in `scripts/skill-lint.mjs`, `scripts/style-lint.mjs`, `tests/scripts/repo-invariants.test.mjs`, `tests/scripts/skill-scripts-smoke.test.mjs` and `tests/scripts/state-names.test.mjs` enforce frontmatter, line limits, links, Codex metadata, writing style, zero runtime dependencies and test coverage.

## Skills

- If the user starts a skill by hand, make it a typed skill (`disable-model-invocation: true`). If the agent or another skill must load it alone, make it an agent skill.
- Keep a typed skill description to one short line for the user, with no trigger list.
- Write an agent skill description in the third person, under 500 characters. State the job, then when to use it, with words that users type. When a neighbor skill overlaps, add a "Do NOT use for" line. List no steps.
- Put critical rules near the top of `SKILL.md`, under `## Important`.
- Each eval has the user prompt, the setup, expected behaviors and a failure description. A typed skill needs one eval per task kind plus one refusal eval. An agent skill needs one load eval, one obvious-option eval and one no-load eval. Run each eval live on a fresh instance before you ship, and name the model in the report.

## Reuse

- Copy and adapt only the pieces we need from the five source repos listed in `NOTICE`.
- Record every source in `NOTICE` with repo, commit, path, author and license (or "no license file"). Keep shipped license notices intact.

## Writing exceptions

`bun run lint:style` enforces ASD-STE100 and the house slop rules. Two domain conventions stay here:

- Use `ticket` for our unit of work and `issue` for the tracker object (STE 1.11).
- Declared exception: use `check` as a verb.
