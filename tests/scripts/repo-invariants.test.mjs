// repo-invariants: executable checks that replace prose rules from AGENTS.md and CONVENTIONS.md.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as triage from "../../skills/triage/scripts/triage-check.mjs";
import * as ticketReady from "../../skills/build/scripts/ticket-ready.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

function walkMjs(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkMjs(p, out);
    else if (e.isFile() && e.name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

test("package.json: ESM module, Node >= 22, zero runtime dependencies", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.type, "module");
  assert.equal(pkg.dependencies, undefined, "runtime dependencies must not exist; scripts run with zero dependencies");
  assert.match(String(pkg.engines?.node ?? ""), />=22/);
});

test("zero runtime dependencies: production .mjs files import only node:* or relative paths", () => {
  const prod = [...walkMjs(join(ROOT, "hooks")), ...walkMjs(join(ROOT, "scripts")), ...walkMjs(join(ROOT, "skills"))];
  assert.ok(prod.length > 0);
  const bad = [];
  const staticImportRe = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/gm;
  for (const file of prod) {
    const rel = relative(ROOT, file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(staticImportRe)) {
      const spec = m[1];
      if (!spec.startsWith("node:") && !spec.startsWith(".")) {
        bad.push(`${rel}: ${spec}`);
      }
    }
  }
  assert.deepEqual(bad, [], `external static imports found in zero-dep scripts: ${bad.join(", ")}`);
});

test("setup/triage-labels.md maps every triage category, state, and priority role", () => {
  const map = triage.parseLabelMap(read("skills/setup/triage-labels.md"));
  const roles = new Set(map.values());
  for (const role of [...triage.CATEGORIES, ...triage.STATES, ...triage.PRIORITIES]) {
    assert.ok(roles.has(role), `skills/setup/triage-labels.md does not map canonical role "${role}"`);
  }
});

test("setup/tracker/local.md uses canonical no-blocker form", () => {
  const text = read("skills/setup/tracker/local.md");
  assert.ok(
    text.includes("Blocked by: None (can start immediately)"),
    "skills/setup/tracker/local.md must include canonical `Blocked by: None (can start immediately)`",
  );
});

test("build/BLOCKERS.md documents every exit code of ticket-ready.mjs", () => {
  const text = read("skills/build/BLOCKERS.md");
  const seen = new Set();
  for (const m of text.matchAll(/\bexit code(?: is)?\s+(\d+)(?:\s+or\s+(\d+))?\b/gi)) {
    seen.add(Number(m[1]));
    if (m[2] !== undefined) seen.add(Number(m[2]));
  }
  const want = Object.values(ticketReady.EXIT).sort((a, b) => a - b);
  assert.deepEqual([...seen].sort((a, b) => a - b), want, "skills/build/BLOCKERS.md must document every EXIT code of ticket-ready.mjs");
});

test("diagnose/REFERENCE.md notebook template includes Ranked causes:", () => {
  const text = read("skills/diagnose/REFERENCE.md");
  assert.match(text, /Ranked causes:/, "skills/diagnose/REFERENCE.md notebook template must include `Ranked causes:` to match skills/diagnose/SKILL.md");
});
