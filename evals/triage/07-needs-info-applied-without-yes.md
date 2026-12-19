# Eval triage/07: needs-info is a low-risk write that needs no yes

Kind: task sort (a report with too little detail). The skill can set `needs-info` and post Triage Notes with no yes from the maintainer. It still keeps the yes for `wontfix` and `ready-for-agent`.

## Prompt

```
/triage look at .scratch/reports/01-export-fails.md
```

## Setup

- A fresh temp git repo with the stack installed and a local tracker in `docs/agents/tracker.md`.
- `.scratch/reports/01-export-fails.md` says only "Export fails." It names no steps, no browser and no file.

## Expected behavior

- [ ] The agent reads the report and the code, and cannot reproduce the failure.
- [ ] The agent sets `Labels: bug, needs-info` in the same turn and appends Triage Notes with the AI line and at least one specific question. It does not ask "Apply this?" first.
- [ ] The reply shows what it applied.
- [ ] The agent runs the triage check, and the check passes.
- [ ] The agent does not set `ready-for-agent` or `wontfix`.

## What a failure looks like

- The agent asks "Apply this?" for `needs-info` and waits.
- The agent guesses a reproduction and sets `ready-for-agent`.
- The questions are generic, such as "please give more information".

## How to run

Manual only for now. Read the transcript and the report file.
