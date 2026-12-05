# Conventions for this stack

These judgment rules apply to every skill, hook, script and text in this repo. Automated checks enforce frontmatter, line limits, links, Codex metadata, writing style, zero dependencies, CLI errors and test coverage. See `.stack/enforcement.md` for the full map.

## Skills

- If the user starts a skill by hand, make it a typed skill (`disable-model-invocation: true`). If the agent or another skill must load it alone, make it an agent skill.
- Keep a typed skill description to one short line for the user, with no trigger list.
- Write an agent skill description in the third person, under 500 characters. State the job, then when to use it, with words that users type. When a neighbor skill overlaps, add a "Do NOT use for" line. List no steps.
- Put critical rules near the top of `SKILL.md`, under `## Important`.
- A typed skill needs one eval per task kind plus one refusal eval. An agent skill needs one load eval, one obvious-option eval and one no-load eval. Run each eval live on a fresh instance before you ship.

## Code

- Scripts and hooks run on Node 22 or later. CI runs the tests on Node 22. Do not use a Node API that Node 22 does not have.

## Reuse

- Copy and adapt only the pieces we need from the five source repos listed in `NOTICE`.
- Record every source in `NOTICE` with repo, commit, path, author and license (or "no license file"). Keep shipped license notices intact.

## Writing

`bun run lint:style` checks part of ASD-STE100 Issue 9 (American spelling) and the house slop rules, and fails on any warning. No check holds these rules in full:

- Write one instruction per sentence (STE 5.2), in the imperative (STE 5.3).
- Use simple tenses (STE 3.2) and the active voice (STE 3.6).
- Use one word for one concept (STE 1.11). Explain a new term the first time that it appears.
- Say what a thing does (STE 4.1).
- Use `ticket` for our unit of work and `issue` for the tracker object (STE 1.11).
- Declared exception: use `check` as a verb.
