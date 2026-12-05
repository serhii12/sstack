# Conventions for this stack

These rules apply to every skill, hook and script in this repo. This file holds only the rules that need judgment. The lints and the tests hold the other rules. Each of their messages gives the limit and the fix. The rules for skills follow the owner's Skill Authoring Playbook. Where this file or a lint is stricter, it wins.

## Human or machine

Sort each item into one of two groups.

- A human decides which model to use and when a grill has enough questions. A human also gives approvals and decides if the output is good. These items get no rule, lint, hook or eval.
- A machine runs the git guard, the installer, the scripts, the lints and the tests. These items get tests.

## Vendor-neutral

The agent will not always be Claude. A skill is a plain `SKILL.md` plus scripts. Do not put a feature of one agent tool into a skill.

Put enforcement first into scripts, git hooks and CI. A hook for one agent tool is an adapter.

The frontmatter of a skill is the one source of truth for the facts about that skill. A frontmatter key is a fact. A tool feature is an instruction in the text, such as a tool name. Each agent tool must get every fact. If a tool cannot read a fact from the frontmatter, a script writes it into the file that the tool reads.

## Skills

- A typed skill runs only when the user types its command. It sets `disable-model-invocation: true`. A typed skill never calls another typed skill. It tells the user the next command to type.
- An agent skill is a skill that the agent can load on its own. If the agent or another skill must reach a skill alone, make it an agent skill. Do not make any other skill an agent skill. If the user starts the skill by hand, make it a typed skill.
- The description of an agent skill is in the third person. It says the job in a few words, then when to use the skill. It uses the words that users type. It has a "Do NOT use for" line when a neighbor skill overlaps. It never lists the steps. Aim for fewer than 500 characters.
- Put critical rules near the top of `SKILL.md`, under a heading such as `## Important`.
- Move long reference material to a file beside `SKILL.md`. Link to it straight from `SKILL.md` and say when to read it.
- Every rule that matters ends with one of these lines:
  - `Held by: <path from the repo root to the script, hook or test that enforces it>`
  - `No fence yet` (nothing enforces it, so it is only an instruction)
- Each skill has at least 3 evals in `evals/<name>/`. An eval has the user prompt, the setup, a checklist of expected behaviors, and a description of a failure. A typed skill needs one eval for each kind of task that it sorts. It also needs one eval for a request that it must refuse. An agent skill needs one eval where it must load. It also needs one eval where one option is obvious, and one eval where it must not load. Run each eval live on a fresh instance before you ship. If an eval fails, fix the skill and run the eval again.

## Reuse rules

- Copy and adapt from any of the five source repos, rstack included. `NOTICE` lists them. Take only the pieces we need.
- Record every source in `NOTICE`, the one place for credits. Give the repo, the commit, the path, the author, and the license that the file carries (or "no license file").
- If a source file ships a license notice (MIT files, `rstack/before-and-after`), keep that notice in `NOTICE`.
- Remove everything that belongs to the setup of one author. This means Kody, Greptile, Effect, XState, Alchemy, Cloudflare, rat-stack file paths, site links.

## Writing

Write all text in Simplified Technical English (ASD-STE100 Issue 9), strict mode, plus the house rules of the owner's slop ban list. `scripts/style-lint.mjs` checks them, and each finding names its basis. No tool can prove that text follows STE. A clean lint run means only that the lint found nothing.

The lint cannot check these rules:

- Write one instruction per sentence (STE 5.2). Use the imperative (STE 5.3).
- Use one word for one concept (STE 1.11). Explain a coined term the first time it appears.
- Say what a thing does (STE 4.1).
- A ticket is our unit of work. An issue is the object in GitHub or GitLab that holds a ticket. These are two concepts, so use each word only for its own meaning (STE 1.11).

Declared exception: use `check` as a verb. STE approves `check` only as a noun.

## Code

- Scripts make every decision that a script can check. Exit codes say why a script stopped.
- Give every new script and hook a test file.
