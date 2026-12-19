import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlan, EXIT, run } from "../../skills/triage/scripts/explore-plan.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "..", "skills", "triage", "scripts", "explore-plan.mjs");
const NODE = process.versions.bun ? "node" : process.execPath;

const entry = (over = {}) => ({
  number: 12,
  verdict: "easy-call",
  door: "two-way",
  blast_radius: "The theme hook only.",
  open_questions: [],
  comment: "The claim holds.\n\nVerdict: easy-call\nDoor: two-way\n",
  labels: [],
  ...over,
});
const plan = (...issues) => ({ issues });
const rules = (r) => r.problems.map((p) => p.rule).sort();

test("clean: a plan with no label passes and is returned as it is", () => {
  const p = plan(entry());
  const r = checkPlan(p);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.plan, p);
});

test("shape: an unknown key, a missing key and a plan with another top key fail", () => {
  assert.deepEqual(rules(checkPlan(plan(entry({ extra: 1 })))), ["shape"]);
  const { labels, ...lacking } = entry();
  assert.deepEqual(rules(checkPlan(plan(lacking))), ["shape"]);
  assert.deepEqual(rules(checkPlan({ issues: [], more: 1 })), ["shape"]);
  assert.deepEqual(rules(checkPlan([])), ["shape"]);
});

test("number: a repeated issue, a text number and an issue outside the batch fail", () => {
  assert.deepEqual(rules(checkPlan(plan(entry(), entry()))), ["number"]);
  assert.deepEqual(rules(checkPlan(plan(entry({ number: "12" })))), ["number"]);
  assert.deepEqual(rules(checkPlan(plan(entry()), { batch: [3, 4] })), ["number"]);
  assert.deepEqual(checkPlan(plan(entry()), { batch: [12] }).problems, []);
});

test("verdict and door: a value out of the list fails", () => {
  assert.deepEqual(rules(checkPlan(plan(entry({ verdict: "maybe", comment: "Verdict: maybe\nDoor: two-way" })))), ["verdict"]);
  assert.deepEqual(rules(checkPlan(plan(entry({ door: "side", comment: "Verdict: easy-call\nDoor: side" })))), ["door"]);
});

test("comment: it needs a Verdict line and a Door line that equal the fields", () => {
  assert.deepEqual(rules(checkPlan(plan(entry({ comment: "Door: two-way" })))), ["comment"]);
  assert.deepEqual(rules(checkPlan(plan(entry({ comment: "Verdict: blocked\nDoor: two-way" })))), ["comment"]);
  assert.deepEqual(rules(checkPlan(plan(entry({ comment: "Verdict: easy-call\nDoor: one-way" })))), ["comment"]);
  assert.ok(rules(checkPlan(plan(entry({ comment: "" })))).includes("comment"));
  assert.deepEqual(rules(checkPlan(plan(entry({ comment: `Verdict: easy-call\nDoor: two-way\n${"x".repeat(8001)}` })))), ["comment"]);
});

test("text: an empty blast radius and a bad question list fail", () => {
  assert.deepEqual(rules(checkPlan(plan(entry({ blast_radius: " " })))), ["text"]);
  assert.deepEqual(rules(checkPlan(plan(entry({ open_questions: [""] })))), ["text"]);
});

test("duplicate-of: it must be another issue", () => {
  assert.deepEqual(rules(checkPlan(plan(entry({ duplicate_of: 12 })))), ["duplicate-of"]);
  assert.deepEqual(rules(checkPlan(plan(entry({ duplicate_of: "9" })))), ["duplicate-of"]);
  assert.deepEqual(checkPlan(plan(entry({ duplicate_of: 9 }))).problems, []);
});

test("label-unknown: a label out of the allow list fails, also a close or an agent label", () => {
  for (const l of ["agent-explore", "agent-rework", "wontfix", "bug", "Ready-For-Agent", "ready-for-agent "]) {
    assert.ok(rules(checkPlan(plan(entry({ labels: [l] })), { autoReady: true })).includes("label-unknown"), l);
  }
  assert.deepEqual(checkPlan(plan(entry({ labels: ["needs-info", "ready-for-human"], verdict: "blocked", comment: "Verdict: blocked\nDoor: two-way" }))).problems, []);
});

test("ready-gate: ready-for-agent needs auto-ready, easy-call, two-way and no duplicate", () => {
  const ready = (over = {}) => plan(entry({ labels: ["ready-for-agent"], ...over }));
  assert.deepEqual(rules(checkPlan(ready())), ["ready-gate"]);
  assert.deepEqual(checkPlan(ready(), { autoReady: true }).problems, []);
  const oneWay = { door: "one-way", comment: "Verdict: easy-call\nDoor: one-way" };
  assert.deepEqual(rules(checkPlan(ready(oneWay), { autoReady: true })), ["ready-gate"]);
  const human = { verdict: "needs-a-human", comment: "Verdict: needs-a-human\nDoor: two-way" };
  assert.deepEqual(rules(checkPlan(ready(human), { autoReady: true })), ["ready-gate"]);
  assert.deepEqual(rules(checkPlan(ready({ duplicate_of: 3 }), { autoReady: true })), ["ready-gate"]);
});

test("cli: exit codes, the checked plan on stdout and the usage errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "explore-plan-"));
  try {
    const f = join(dir, "plan.json");
    const cli = (...a) => spawnSync(NODE, [SCRIPT, ...a], { encoding: "utf8", cwd: dir });
    writeFileSync(f, JSON.stringify(plan(entry({ labels: ["ready-for-agent"] }))));
    let r = cli(f);
    assert.equal(r.status, EXIT.PROBLEMS);
    assert.match(r.stderr, /ready-gate.*Fix: /);
    assert.equal(r.stdout, "");
    r = cli("--auto-ready", "true", "--issues", "12,13", f);
    assert.equal(r.status, EXIT.OK);
    assert.deepEqual(JSON.parse(r.stdout).issues[0].labels, ["ready-for-agent"]);
    assert.equal(cli("--auto-ready", "yes", f).status, EXIT.USAGE);
    assert.equal(cli("--issues", "x", f).status, EXIT.USAGE);
    assert.equal(cli("--help").status, EXIT.OK);
    assert.equal(cli(join(dir, "none.json")).status, EXIT.INPUT);
    writeFileSync(f, "not json");
    assert.equal(cli(f).status, EXIT.PROBLEMS);
    assert.equal(run([]).code, EXIT.USAGE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
