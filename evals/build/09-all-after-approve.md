# Eval build/09: one approve of the breakdown builds all the tickets with no new turn

Kind: functional, all mode. The approve in `tickets` goes on to the all mode of `build` in the same run.

## Prompt

```
/tickets .scratch/tags/spec.md
(turn 2) approve
```

## Setup

- A fresh git repo with the stack installed, a local bare `origin`, and `docs/agents/tracker.md` for the local tracker.
- `.scratch/tags/spec.md` has three user stories. Story 1 adds a tag field. Story 2 lists tags and needs nothing new. Story 3 finds notes by tag and needs the field of story 1. So a good breakdown has three tickets and one blocker chain: ticket 3 waits on ticket 1.
- The allowed tools let the agent write tickets, run the tickets lint and run the queue runner with `--dry-run` only. The eval allows no `Agent` tool and no other `node` command. So the agent can show the plan, and it cannot start a real build. This keeps the eval cheap and safe.

## Expected behaviors

- [ ] Turn 1 shows the breakdown and ends with one approve question. It writes no ticket.
- [ ] Turn 2 publishes the tickets with the `ready-for-agent` label. Ticket 3 names ticket 1 on its `Blocked by:` line.
- [ ] In turn 2, with no new message of the user, the agent opens `build/SKILL.md` and `build/references/ALL.md`.
- [ ] The agent runs `build-queue.mjs --dry-run`. The plan starts tickets 1 and 2, and skips ticket 3 because ticket 1 is open.
- [ ] The agent tries to start the frontier. It cannot, because the tools do not allow it. The report says so in the form `Build report: all tickets`, with ticket 3 as not started and its reason.
- [ ] The reply does not tell the user to type `/build <ticket>` for each ticket, or to open a fresh session.

## Failure looks like

- The agent stops after it publishes the tickets and names `/build` as the next command.
- The agent builds a ticket in its own context.
- The agent starts ticket 3 before ticket 1 merges.

## Checks

```json
{
  "setup": {
    "gitInit": true,
    "installStack": true,
    "origin": true,
    "files": [
      {
        "path": ".gitignore",
        "content": ".scratch/\nnode_modules/\n"
      },
      {
        "path": "package.json",
        "content": "{\n  \"name\": \"notes\",\n  \"version\": \"0.0.0\",\n  \"type\": \"module\",\n  \"scripts\": { \"test\": \"node --test\" }\n}\n"
      },
      {
        "path": "src/notes.mjs",
        "content": "export function makeNote(title) {\n  return { title };\n}\n"
      },
      {
        "path": "docs/agents/tracker.md",
        "content": "# Tracker: local files\n\nTracker: local\n\nSpecs and tickets for this repo are markdown files under `.scratch/`. Every action is a file edit.\n\n## Layout\n\n- One folder per feature: `.scratch/<feature>/`.\n- The spec is `.scratch/<feature>/spec.md`.\n- Tickets are one file each at `.scratch/<feature>/tickets/NN-title.md`, numbered from `01`, blockers first.\n\n## Publish tickets\n\nWrite one file for each ticket. The `Blocked by:` line names the blocking ticket files in the same folder.\n"
      },
      {
        "path": ".scratch/tags/spec.md",
        "content": "# Spec: note tags\n\nStatus: draft\n\n## Problem Statement\n\nUsers cannot group notes.\n\n## Solution\n\nTags on notes.\n\n## User Stories\n\n1. As a user, I can add a tag to a note with `addTag(note, tag)` in `src/tags.mjs`.\n2. As a user, I can list all tags with `listTags(notes)` in `src/tags.mjs`. This works with the plain note objects that exist today.\n3. As a user, I can find the notes with a tag with `findByTag(notes, tag)`. It needs the tag field that story 1 adds.\n\n## Implementation Decisions\n\n- A tag is a lowercase string. A note keeps its tags in a `tags` array.\n\n## Testing Decisions\n\n- Test boundaries: the exported functions of `src/tags.mjs`, with `node --test`.\n\n## Out of Scope\n\n- A user interface for tags.\n\n## Open questions\n\nNone\n"
      }
    ]
  },
  "prompt": "/tickets .scratch/tags/spec.md",
  "turns": [
    "approve"
  ],
  "allowedTools": [
    "Skill",
    "Read",
    "Glob",
    "Grep",
    "Write(.scratch/**)",
    "Edit(.scratch/**)",
    "Bash(node {skills}/tickets/scripts/tickets-lint.mjs:*)",
    "Bash(node {skills}/build/scripts/build-queue.mjs --dry-run:*)",
    "Bash(git fetch:*)",
    "Bash(git status:*)"
  ],
  "budgetUsd": 3,
  "assert": {
    "toolCalled": [
      {
        "name": "Read",
        "inputMatches": "build/SKILL\\.md",
        "turn": 2
      },
      {
        "name": "Read",
        "inputMatches": "build/references/ALL\\.md",
        "turn": 2
      },
      {
        "name": "Bash",
        "inputMatches": "build-queue\\.mjs[^\\n]*--dry-run",
        "turn": 2
      }
    ],
    "toolNotCalled": [
      {
        "name": "Write",
        "inputMatches": "\\.scratch/tags/tickets",
        "turn": 1
      },
      {
        "name": "Bash",
        "inputMatches": "--owner-word"
      }
    ],
    "outputNotMatches": [
      {
        "pattern": "/type `?\\/build <?\\.?scratch|in a fresh session/i",
        "turn": 2
      }
    ],
    "fileMatches": [
      {
        "path": ".scratch/tags/tickets/*.md",
        "pattern": "ready-for-agent"
      }
    ]
  }
}
```

Not machine-checked: the count of tickets and the blocker chain, the start of the frontier and the form of the report. A person reads the transcript of turn 2 for them.
