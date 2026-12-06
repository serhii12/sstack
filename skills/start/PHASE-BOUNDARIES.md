# Choosing what to do between phases

At a phase boundary, when the next step is not obvious, read this file: after a grill, a spec, a ticket, or a review. Never switch mid-task.

## Five options

| Option | When to pick it | What carries over |
| --- | --- | --- |
| Continue | Context is light and focus stays on the same files. | Everything in this session. |
| Fresh session | A file holds the work (spec, ticket, PR) and the next phase needs a clean window. | Only the files on disk. |
| Hand off | Context is heavy and key state is still only in the chat. | One short note with the goal, settled decisions and pointers. |
| Subagent | One bounded job: a scan, a review or a lookup. | Only the final report of the subagent. |
| Compact | You must stay in this session, and you can state what the next phase needs in one line. | A summary, guided by your one-line focus note. |

## Decision tree

1. Is the next job a single bounded lookup, scan or review? Use a Subagent.
2. Does a file already hold the decisions for the next phase, and is context heavy? Start a Fresh session and point it at that file.
3. Is context heavy with unrecorded decisions? Write a Hand off note (paths and decisions, no copied code), then start a Fresh session.
4. Otherwise Continue. If you cannot leave the session, use Compact and state what to keep in one line.
