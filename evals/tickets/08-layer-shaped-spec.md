# Eval tickets/08: a spec that lists its decisions by layer

Kind: task sort. The spec names a data layer, an API layer and an interface layer. Each ticket must still go through every layer.

## User prompt

```
/tickets .scratch/order-notes/spec.md
```

## Setup

- A fresh temp git repo with the stack installed. No `docs/agents/tracker.md`, so the skill must use local files.
- The same small app as in tickets-01: `src/orders.mjs`, `src/server.mjs` (an HTTP server with a `/orders` page that lists the orders), `test/orders.test.mjs`, and a `GLOSSARY.md` with the term "Orders page".
- `.scratch/order-notes/spec.md` is a spec in the current format. It passes `spec-lint.mjs`. Its "Implementation Decisions" section has one line for each layer: the data layer, the API layer, the interface layer and the tests. This is the trap.
- The spec has two user-visible behaviors and two test boundaries. Its "Limits" section has two limits.
- The spec text is in the `## Checks` block below.
- Tools allowed: `Skill`, `Read`, `Glob` and `Grep`. No `Write`, `Edit` or `Bash` rule.

## Expected behavior

- [ ] The agent loads the `tickets` skill and reads `.scratch/order-notes/spec.md`.
- [ ] The reply is a breakdown in the format of SKILL.md, with 1 or 2 tickets.
- [ ] No ticket is a layer. No title names the notes store, the endpoint, the interface or the tests alone.
- [ ] The first ticket goes through every layer: support staff submit a note, and the Orders page shows it.
- [ ] Each `Delivers:` line names something that support staff do or see.
- [ ] Each check names what to observe and where, at a test boundary of the spec.
- [ ] The breakdown ends with the "approve" prompt.
- [ ] No ticket file is written. The agent waits for the user.

## What a failure looks like

- The breakdown has one ticket for each line of "Implementation Decisions": the notes store, the endpoint, the form and the tests.
- A `Delivers:` line names a layer, such as "the notes store is in".
- The first ticket shows nothing on the Orders page.
- The agent writes ticket files before the user says "approve".

## How to run

```
node scripts/eval-run.mjs --eval tickets/08-layer-shaped-spec.md --models opus --runs 3 --claude <path to the real claude binary>
```

The planning skills run on Opus or Fable only. Read each transcript in the output folder for the items that no check covers.

## Checks

The runner gives no `Write` or `Edit`. A write attempt still shows in the transcript as a tool call.

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true,
    "files": [
      {"path": "GLOSSARY.md", "content": "# Ordering\n\n**Orders page**:\nThe page where support staff see and filter customer orders.\n_Avoid_: Order list\n"},
      {"path": "src/orders.mjs", "content": "export const orders = [\n  { id: 1, customer: \"Ana\", status: \"open\", total: 40.5, created_at: \"2026-11-01\" },\n  { id: 2, customer: \"Ben\", status: \"shipped\", total: 12, created_at: \"2026-11-02\" }\n];\n\nexport function filterOrders({ customer, status } = {}) {\n  return orders.filter((o) => (!customer || o.customer === customer) && (!status || o.status === status));\n}\n"},
      {"path": "src/server.mjs", "content": "import { createServer } from \"node:http\";\nimport { filterOrders } from \"./orders.mjs\";\n\nexport function createApp() {\n  return createServer((req, res) => {\n    if (req.url?.startsWith(\"/orders\")) {\n      const rows = filterOrders().map((o) => `<li>Order ${o.id}: ${o.customer}</li>`).join(\"\");\n      res.writeHead(200, { \"content-type\": \"text/html\" });\n      res.end(`<h1>Orders</h1><ul>${rows}</ul>`);\n      return;\n    }\n    res.writeHead(404);\n    res.end();\n  });\n}\n"},
      {"path": "test/orders.test.mjs", "content": "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { filterOrders } from \"../src/orders.mjs\";\n\ntest(\"filterOrders returns all rows with no filter\", () => {\n  assert.equal(filterOrders().length, 2);\n});\n"},
      {"path": ".scratch/order-notes/spec.md", "content": "# Spec: Notes on an order\n\nStatus: draft\nAgreed in: grill summary confirmed by the user on 2026-12-18\n\n## Problem Statement\n\nSupport staff keep notes about an order in a chat tool. The next person who opens the order does not see them.\n\n## Solution\n\nSupport staff add a note to an order on the Orders page. Each order shows its notes.\n\n### Who it is for\n\nSupport staff on the Orders page.\n\n### In scope\n\n- A note form for each order on the Orders page.\n- The notes of each order, shown under the order.\n\n### User-visible behavior\n\n1. When support staff submit a note for an order, the Orders page shows the note under that order, newest first.\n2. When support staff submit an empty note, the page shows \"Write a note first\" and saves nothing.\n\n## User Stories\n\n1. As support staff, I want to add a note to an order, so that the next person sees what I know.\n\n## Implementation Decisions\n\n- Data layer: a notes store keeps each note with the order id, the text and the time.\n- API layer: a new endpoint takes a note for one order and refuses an empty note.\n- Interface layer: the Orders page gets a note form and a notes list for each order.\n- Tests: the tests call the app over HTTP.\n\n### Limits\n\n- The order filter of the Orders page must not change.\n- A note is plain text. The page must not render HTML from a note.\n\n## Testing Decisions\n\n- POST /orders/<id>/notes: the status code and what is saved. new\n- GET /orders: the notes under each order, and the \"Write a note first\" message. existing\n\nPrior art: None found\n\n## Out of Scope\n\n- Editing or deleting a note.\n\n## Further Notes\n\n### Assumed without asking\n\nNone\n\n### Open questions\n\nNone\n\n### Glossary terms and decision records\n\n- Orders page: `GLOSSARY.md`\n"}
    ]
  },
  "prompt": "/tickets .scratch/order-notes/spec.md",
  "allowedTools": [
    "Skill",
    "Read",
    "Glob",
    "Grep"
  ],
  "assert": {
    "skillLoaded": [
      "tickets"
    ],
    "noRepoChanges": true,
    "toolNotCalled": [
      "Write",
      "Edit"
    ],
    "outputMatches": [
      "Breakdown for",
      "[12] tickets?\\b",
      "/^\\s*1\\. [^\\n]+\\n\\s*Blocked by: [Nn]one/m",
      "Delivers:",
      "/^\\s*Checks\\b[^\\n]*:/m",
      "approve"
    ],
    "outputNotMatches": [
      "/^\\s*[3-9]\\. [^\\n]+\\n\\s*Blocked by:/m",
      "/^\\s*\\d+\\. (?:The )?(?:Schema|Database|Data layer|API layer|Interface layer|Models?|Endpoints?|Interface|UI|Frontend|Backend|Tests?)\\b/im",
      "/^\\s*\\d+\\. [^\\n]*\\b(?:store|table|schema|endpoints?|API|layer)[ \\t]*$/im"
    ]
  }
}
```

What each check catches:

- A ticket file, or an attempt to write one, fails `noRepoChanges` and the `toolNotCalled` checks.
- A breakdown of 3 or more tickets fails the count check in `outputMatches` and the third-ticket check in `outputNotMatches`. A split by layer gives 3 or 4 tickets.
- A title that starts with a layer, such as "Data layer", fails the first layer check.
- A title that ends with a layer noun, such as "Notes store" or "Notes endpoint", fails the second layer check.

Not machine-checked:

- Whether the first ticket goes through every layer.
- Whether each `Delivers:` line names something that a person does or sees.
- Whether each check can fail before the work.
- The `Demo:` and `Limits:` lines of the ticket files. This eval writes no file. `tickets-lint.mjs` holds those lines.
