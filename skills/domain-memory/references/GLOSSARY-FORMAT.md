# GLOSSARY.md format

## Structure

```md
# {Context Name}

{One or two sentence description of what this context is and why it exists.}

## Language

**Order**:
{A one or two sentence description of the term}
_Avoid_: Purchase, transaction

**Invoice**:
A request for payment for an **Order**, sent to its **Customer** after delivery.
_Avoid_: Bill, payment request

**Customer**:
A person or organization that places an **Order**.
_Avoid_: Client, buyer, account
```

## Rules

- Pick one word for each concept. If several words exist for the same concept, pick the best one and list the others under `_Avoid_`.
- Keep definitions short. Write one or two sentences at most. Say what the thing is. Leave out what it does.
- Bold other glossary terms inside a definition (`**Order**`).
- Include only domain terms specific to this project, never general programming concepts.
- Write no code detail (file names, function names, types, tables or settings). Run `node scripts/glossary-lint.mjs` to check format, cross-references, `_Avoid_` clashes and code detail. Held by: skills/domain-memory/scripts/glossary-lint.mjs
- If terms form natural groups, put each group under a subheading. If all terms belong to one area, a flat list is fine.
- Keep the glossary short. A long glossary usually holds detail that does not belong there. When the user asks you to shorten the glossary, cut that detail first. Then decide if you must split the file.

## The starter file

A project can start with the starter `GLOSSARY.md` of the stack, which holds only placeholders in angle brackets. Treat that file as empty. When the first term is settled, replace the placeholders with the real context name, description and term.

## Single and multi-context repos

Single context (most repos): one `GLOSSARY.md` at the repo root.

Multiple contexts: a `GLOSSARY-MAP.md` at the repo root lists the contexts, where each context lives, and how the contexts relate to each other:

```md
# Glossary Map

## Contexts

- [Ordering](./src/ordering/GLOSSARY.md): receives and tracks customer orders
- [Billing](./src/billing/GLOSSARY.md): generates invoices and processes payments
- [Fulfillment](./src/fulfillment/GLOSSARY.md): manages warehouse picking and shipping

## Relationships

- **Ordering → Fulfillment**: Ordering emits `OrderPlaced` events. Fulfillment consumes them to start picking.
- **Fulfillment → Billing**: Fulfillment emits `ShipmentDispatched` events. Billing consumes them to generate invoices.
- **Ordering ↔ Billing**: Shared types for `CustomerId` and `Money`
```

Find which structure applies:

- If `GLOSSARY-MAP.md` exists, read it to find the contexts.
- If only a root `GLOSSARY.md` exists, there is one context.
- If neither exists, create a root `GLOSSARY.md` when the first term is settled.

When there are several contexts, find the context that the current topic belongs to. If that is unclear, ask.

If the file is short and still covers two areas that a reader does not need together, split the file. If the file holds extra detail, cut the detail first. A split does not remove it.
