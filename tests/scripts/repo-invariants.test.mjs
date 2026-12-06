// repo-invariants: cross-file doc-to-script invariants that replace prose rules in skills/.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as triage from "../../skills/triage/scripts/triage-check.mjs";
import * as ticketReady from "../../skills/build/scripts/ticket-ready.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

test("setup/references/triage-labels.md maps every triage category, state, and priority role", () => {
  const map = triage.parseLabelMap(read("skills/setup/references/triage-labels.md"));
  const roles = new Set(map.values());
  for (const role of [...triage.CATEGORIES, ...triage.STATES, ...triage.PRIORITIES]) {
    assert.ok(roles.has(role), `skills/setup/references/triage-labels.md does not map canonical role "${role}"`);
  }
});

test("setup/tracker/local.md uses canonical no-blocker form", () => {
  const text = read("skills/setup/tracker/local.md");
  assert.ok(
    text.includes("Blocked by: None (can start immediately)"),
    "skills/setup/tracker/local.md must include canonical `Blocked by: None (can start immediately)`",
  );
});

test("build/references/BLOCKERS.md documents every exit code of ticket-ready.mjs", () => {
  const text = read("skills/build/references/BLOCKERS.md");
  const seen = new Set();
  for (const m of text.matchAll(/\bexit code(?: is)?\s+(\d+)(?:\s+or\s+(\d+))?\b/gi)) {
    seen.add(Number(m[1]));
    if (m[2] !== undefined) seen.add(Number(m[2]));
  }
  const want = Object.values(ticketReady.EXIT).sort((a, b) => a - b);
  assert.deepEqual([...seen].sort((a, b) => a - b), want, "skills/build/references/BLOCKERS.md must document every EXIT code of ticket-ready.mjs");
});

test("diagnose/references/REFERENCE.md notebook template includes Ranked causes:", () => {
  const text = read("skills/diagnose/references/REFERENCE.md");
  assert.match(text, /Ranked causes:/, "skills/diagnose/references/REFERENCE.md notebook template must include `Ranked causes:` to match skills/diagnose/SKILL.md");
});
