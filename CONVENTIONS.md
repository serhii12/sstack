# Conventions for this stack

These rules apply to every skill, hook, script and text in this repo. This file has the rules that need judgment. The lints and the tests hold many other rules. They do not hold every rule, so a clean run means only that the checks found nothing. The rules for skills follow the owner's Skill Authoring Playbook. Where this file or a lint is stricter, it wins.

## Human or machine

- A human picks the model, ends a grill, gives approvals and judges the output. These items get no rule, lint, hook or eval.
- A machine runs the git guard, the installer, the scripts, the lints and the tests. These items get tests.

## Vendor-neutral

The agent will not always be Claude. A skill is a plain `SKILL.md` plus scripts. Do not put a feature of one agent tool into a skill.

Put enforcement first into scripts, git hooks and CI. A hook for one agent tool is an adapter.

The frontmatter of a skill is the one source of truth for the facts about that skill. A frontmatter key is a fact. A tool feature is an instruction in the text, such as a tool name. Each agent tool must get every fact. If a tool cannot read a fact from the frontmatter, a script writes it into the file that the tool reads.

## Skills

- A typed skill runs only when the user types its command. It sets `disable-model-invocation: true`. A typed skill never calls another typed skill. It tells the user the next command to type.
- An agent skill is a skill that the agent can load on its own. If the agent or another skill must reach a skill alone, make it an agent skill. Do not make any other skill an agent skill. If the user starts the skill by hand, make it a typed skill.
- The description of an agent skill is in the third person. It says the job in a few words, then when to use the skill. It uses the words that users type. It has a "Do NOT use for" line when a neighbor skill overlaps. It never lists the steps. Aim for fewer than 500 characters.
- The description of a typed skill is one short line for the user. It has no list of triggers.
- Put critical rules near the top of `SKILL.md`, under a heading such as `## Important`.
- Move long reference material to a file beside `SKILL.md`. Link to it straight from `SKILL.md` and say when to read it.
- Every rule that matters ends with one of these lines:
  - `Held by: <path from the repo root to the script, hook or test that enforces it>`
  - `No fence yet` (nothing enforces it, so it is only an instruction)
- A typed skill needs one eval for each kind of task that it sorts. It also needs one eval for a request that it must refuse. An agent skill needs one eval where it must load. It also needs one eval where one option is obvious, and one eval where it must not load. Run each eval live on a fresh instance before you ship. If an eval fails, fix the skill and run the eval again.

## Writing

Write all repo text in Simplified Technical English (ASD-STE100 Issue 9), strict mode, with American spelling. `scripts/style-lint.mjs` checks part of it. Its `RULES` list names each rule that it checks. It does not check the STE dictionary. No check holds these rules in full:

- Write one instruction per sentence (STE 5.2). Write an instruction in the imperative (STE 5.3).
- Use simple tenses (STE 3.2) and the active voice (STE 3.6). The lint finds only some breaks.
- Use one word for one concept (STE 1.11). Explain a new term the first time that it appears.
- Say what a thing does. A word such as `good` or `fast` alone says nothing.
- A ticket is our unit of work. An issue is the object in GitHub or GitLab that holds a ticket. Use each word only for its own meaning.

Declared exception: use `check` as a verb. STE approves `check` only as a noun.

## Code

- Scripts and hooks run on Node 22 or later. CI runs the tests on Node 22. Do not use a Node API that Node 22 does not have.

## Reuse rules

- Copy and adapt from any of the five source repos, rstack included. `NOTICE` lists them. Take only the pieces we need.
- Record every source in `NOTICE`, the one place for credits. Give the repo, the commit, the path, the author, and the license that the file carries (or "no license file").
- If a source file ships a license notice (MIT files, `rstack/before-and-after`), keep that notice in `NOTICE`.
- Remove everything that belongs to the setup of one author. This means Kody, Greptile, Effect, XState, Alchemy, Cloudflare, rat-stack file paths, site links.
