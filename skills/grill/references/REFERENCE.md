# Grill reference

Background for [SKILL.md](../SKILL.md). When you must explain a rule or handle a long grill, read it.

## Why there is no limit

Some plans need three questions and some need fifty. A fixed cap cuts off hard plans and feels arbitrary on easy ones. The user ends the questions at any time.

A long session fills the context window, and later questions degrade. When a grill grows very long, suggest splitting the subject and grilling each part in a fresh session.

## The user owns the scope

If the user accepts every recommendation without comment, say so. A grill where the user never pushes back produces the agent's plan with a rubber stamp. Good signs of real engagement:

- The user says "I don't know".
- The user flags scope drift.
- The user asks for detail on a question.

## Diagnostics

- If the agent asks every question at once with no recommendations, check whether the `grill` skill loaded.
- If `GLOSSARY.md` did not update on a settled term, check whether `domain-memory` loaded (`Loaded domain-memory.` next to the Round 1 header).
