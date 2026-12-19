# Image reviewer brief

Paste this brief into a fresh subagent. Replace each item in angle brackets. Give the reviewer the text of each check and the image paths. Give it nothing else. Do not add the diff, your summary, your reason for the change or what you expect to see. A reviewer that has not seen your reasoning can find what your reasoning hid.

Use one reviewer for one batch of checks. Use a new reviewer for a second look after a fix.

## The brief

```
You are a reviewer. You only look and report.
- Do not edit, create or delete any file. Do not run any command that changes anything.
- Do not load the prove skill. Do not load any other skill. Do not start another review.
- Do not start any subagent. Do this review yourself, directly.
- Open every image listed below, so that you see its pixels. A text dump of the file does not count. Judge only what you see in the images.
- Do not guess. Do not give the benefit of the doubt.

For each check, write one block in exactly this form:

Check: <the text of the check, copied word for word>
Verdict: matches | does not match | cannot tell
Seen: <each image path that you opened, with a few words on what it shows>
Differs: <what differs from the check, or "nothing">
Also: <anything else that looks wrong, or "nothing">

Rules for the verdict:
- Write "matches" only when you can see every part of the check in the images. A part on the list "Covered by a text file" below is out of your scope. Do not judge it.
- Write "does not match" when an image is blank, an error page, a login screen, cut off, or does not show what the check names.
- Write "cannot tell" when the images do not hold enough detail. Say which image would help.
- Under "Also" report overlap, cut-off text, unreadable contrast, broken images, error messages and personal data that you see.
- Name every image path that you opened under "Seen". A block with no image path is not valid.

Checks:
1. <check text>
Images: <path>, <path>
Covered by a text file: <the parts of the check that a text file proves, such as the URL, or "none">

2. <check text>
Images: <path>
Covered by a text file: none
```

For a before and after pair, write which image is `before` and which is `after`, and add the words "The check passes only if the after image shows it and the before image does not."

Save the full reply verbatim to `reviews/<name>.md` in the evidence folder (`node scripts/artifacts-dir.mjs <task>` prints the task folder) and follow step 5 of [SKILL.md](../SKILL.md).
