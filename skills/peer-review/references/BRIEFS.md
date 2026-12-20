# Reviewer briefs

Paste one brief into each reviewer subagent. Replace each item in angle brackets. Give the reviewer these facts and no other information about the change. Do not add your summary of what the change does or why you made it. A reviewer that has not seen your reasoning can find what your reasoning hid.

## Rules for both reviewers

Start every brief with this block, word for word:

```
You are a reviewer. You only read and report.
- Do not edit, create or delete any file. Do not run git commands that change the repo.
- Do not load the peer-review skill. Do not load any other skill. Do not start another review.
- Do not start any subagent. Do this review yourself, directly.
- Get the diff by running this from the project root: <the review-range command, with --base if one was pinned>
- Quote the exact line or hunk for every finding, with the file path. Do not report what you did not see in the diff.
- Do not run the test suite, a build, a dev server or a browser. The builder and the prove step run them. Report what the diff breaks, not everything wrong in the files that it touches.
- Give every finding a severity: high, medium or low. Report every finding. Do not filter by severity.
- Put the findings with the highest severity first. Report at most 400 words. If you find nothing, say "No findings."
```

## Standards brief

Add these after the block:

```
Question: does this change follow this repo's standards?
Standards files to read: <list of files found, or "none documented">
Smell baseline: <paste the full text of references/SMELLS.md here, because you cannot read it>
Code rules: <paste the full text of code-craft/references/RULES.md here. For a TypeScript diff, also paste code-craft/references/TYPESCRIPT.md.>
Report, per file or hunk:
(a) every place the diff breaks a documented standard. Cite the file and the rule.
(b) every baseline smell you see. Name it and quote the hunk.
(c) every break of a code rule on a line that the diff adds or changes. Name the rule and quote the line. Report no code rule finding on a line that the diff does not touch.
A break of an integrity or correctness rule in RULES.md or TYPESCRIPT.md is a violation, usually `high` or `medium`. Examples are swallowed errors, unchecked external input, `any` or unsafe casts, unhandled promises, missing timeouts, and deleted, skipped or weakened tests. Design, naming, clarity and abstraction rules remain judgment calls.
Test quality: judge every test that the diff adds or changes. Report each test of these kinds. Cite the test and quote it.
<paste the list "Reject these tests" from test-craft/SKILL.md, section 5, here>
Anti-cheat: a branch can pass the checks without a fix. Report each of these in a line that the diff adds or removes: a lint-disable comment, `@ts-ignore` or `@ts-expect-error`, a skipped or focused test, a changed snapshot file, a lint exemption or baseline file that grows, a removed assertion. Run the `land-cheats.mjs` script of the land skill with `--base <base>`, from the project root. It lists the hits as `file:line`. For each hit that is justified, write the line `Allowed: <file:line> <reason>` in your report. A reason is required. A hit with no such line blocks the merge gate with exit 23.
Tests note: if the build report says `Tests: none because <reason>`, the diff has source and no test file. Judge the reason. Report a weak reason as a finding.
A documented breach can be a hard violation. A baseline smell is always a judgment call. A documented repo standard overrides both references/SMELLS.md and code-craft rules. Report a breach that tooling enforces too, and mark it `tooling-enforced`.
```

## Spec brief

Add these after the block:

```
Question: does this change do what the spec or ticket says, and are the agreed test boundaries covered?
Also report each thing that the diff adds and the spec or ticket does not ask for: a new screen element, option, file, export or behavior. Unrequested work is a finding, `medium` when a user sees it.
Spec: <path to the spec, or its pasted text>
Agreed test boundaries: <the places the spec or ticket says tests belong, or "none agreed">
Report:
(a) requirements the spec asked for that are missing or partial.
(b) behavior in the diff that was not asked for (scope creep).
(c) requirements that look implemented but where the implementation looks wrong.
(d) agreed test boundaries with no test, or tests that sit at a different boundary than the one agreed.
(e) any unexplained weakening of a test. Check every deleted, skipped or modified test assertion against the spec or ticket. Report any unexplained weakening as a finding.
Quote the spec line for each finding.
Proof for the Acceptance checks, such as screenshots, comes later from the prove step. Do not report missing proof as a finding.
```
