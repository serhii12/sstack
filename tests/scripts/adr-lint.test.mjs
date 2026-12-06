import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STATUS_FORMS, checkAdr, checkImmutability, lint, main } from "../../skills/domain-memory/scripts/adr-lint.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "domain-memory", "scripts", "adr-lint.mjs");

const GOOD_ADR = [
  "# 0001: Use SQLite for local cache",
  "",
  "**Status:** accepted",
  "**Date:** 2026-11-25",
  "",
  "We use SQLite instead of Postgres for local CLI caches to keep zero external setup.",
  "",
  "## Revisit if",
  "",
  "Concurrent writers exceed one process per machine.",
  "",
].join("\n");

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "adr-lint-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("checkAdr: valid ADR passes cleanly", () => {
  const r = checkAdr("0001-use-sqlite.md", GOOD_ADR);
  assert.deepEqual(r.problems, []);
  assert.equal(r.number, "0001");
  assert.equal(r.status, "accepted");
  assert.deepEqual(STATUS_FORMS, ["proposed", "accepted", "superseded by NNNN"]);
});

test("checkAdr: rejects bad filename, frontmatter, mismatched heading number, bad status and invalid date", () => {
  const bad = [
    "---",
    "status: accepted",
    "---",
    "# 0002: Wrong number",
    "",
    "Status: accepted",
    "**Date:** 2026-02-30",
    "",
    "## Revisit if",
    "",
  ].join("\n");
  const r = checkAdr("1-Bad_Name.md", bad);
  const rules = new Set(r.problems.map((p) => p.rule));
  for (const need of ["file-name", "frontmatter", "title", "status", "date", "revisit"]) {
    assert.ok(rules.has(need), `expected rule ${need}, got ${[...rules].join(", ")}`);
  }
});

test("checkAdr: enforces half-page length limit and rejects ## Status heading", () => {
  const longText = [
    "# 0001: Too long",
    "**Status:** proposed",
    "**Date:** 2026-11-25",
    "## Status",
    ...Array.from({ length: 50 }, (_, i) => `Line ${i + 1}.`),
  ].join("\n");
  const r = checkAdr("0001-too-long.md", longText);
  const rules = r.problems.map((p) => p.rule);
  assert.ok(rules.includes("length"));
  assert.ok(rules.includes("status"));
});

test("lint: detects duplicate numbers, missing supersede target, self-supersede, and supersede cycles", () => {
  withTemp((root) => {
    const adr = join(root, "docs", "adr");
    mkdirSync(adr, { recursive: true });
    writeFileSync(join(adr, "0000-template.md"), "# NNNN: <title>\n");
    writeFileSync(join(adr, "0001-first.md"), GOOD_ADR.replace("accepted", "superseded by 0002"));
    writeFileSync(join(adr, "0001-dup.md"), GOOD_ADR);
    writeFileSync(join(adr, "0002-second.md"), GOOD_ADR.replace("# 0001:", "# 0002:").replace("accepted", "superseded by 0001"));
    writeFileSync(join(adr, "0003-missing.md"), GOOD_ADR.replace("# 0001:", "# 0003:").replace("accepted", "superseded by 0099"));
    writeFileSync(join(adr, "0004-self.md"), GOOD_ADR.replace("# 0001:", "# 0004:").replace("accepted", "superseded by 0004"));

    const r = lint([], { root });
    assert.equal(r.files, 5);
    const rules = r.problems.map((p) => p.rule);
    assert.ok(rules.includes("number"));
    assert.ok(r.problems.some((p) => p.rule === "supersede" && p.message.includes("cannot supersede itself")));
    assert.ok(r.problems.some((p) => p.rule === "supersede" && p.message.includes("names no record")));
    assert.ok(r.problems.some((p) => p.rule === "supersede" && p.message.includes("supersede cycle")));
  });
});

test("lint: discovers per-context docs/adr folders via GLOSSARY-MAP.md", () => {
  withTemp((root) => {
    mkdirSync(join(root, "billing", "docs", "adr"), { recursive: true });
    writeFileSync(join(root, "GLOSSARY-MAP.md"), "# Map\n\n## Contexts\n\n- [Billing](./billing/GLOSSARY.md): billing\n");
    writeFileSync(join(root, "billing", "docs", "adr", "0001-events.md"), GOOD_ADR);
    const r = lint([], { root });
    assert.equal(r.files, 1);
    assert.deepEqual(r.problems, []);
  });
});

test("checkImmutability and --git-base: emits immutable when an accepted ADR body changes, allows superseding", () => {
  const superseded = GOOD_ADR.replace("**Status:** accepted", "**Status:** superseded by 0002");
  assert.equal(checkImmutability(GOOD_ADR, superseded), null);
  const editedBody = GOOD_ADR.replace("SQLite", "DuckDB");
  assert.ok(checkImmutability(GOOD_ADR, editedBody));
  const proposed = GOOD_ADR.replace("**Status:** accepted", "**Status:** proposed");
  assert.equal(checkImmutability(proposed, proposed.replace("SQLite", "DuckDB")), null);

  withTemp((root) => {
    const git = (...args) => {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    git("init", "-q", "-b", "main");
    mkdirSync(join(root, "docs", "adr"), { recursive: true });
    writeFileSync(join(root, "docs", "adr", "0001-use-sqlite.md"), GOOD_ADR);
    git("add", "-A");
    git("commit", "-q", "-m", "accept adr");

    writeFileSync(join(root, "docs", "adr", "0001-use-sqlite.md"), editedBody);
    const bad = lint([], { root, gitBase: "HEAD" });
    assert.ok(bad.problems.some((p) => p.rule === "immutable"), `expected rule immutable, got ${JSON.stringify(bad.problems)}`);

    writeFileSync(join(root, "docs", "adr", "0002-use-duckdb.md"), GOOD_ADR.replace("# 0001:", "# 0002:"));
    writeFileSync(join(root, "docs", "adr", "0001-use-sqlite.md"), superseded);
    const ok = lint([], { root, gitBase: "HEAD" });
    assert.deepEqual(ok.problems, []);
  });
});

test("cli: --help exits 0 with Usage, clean exits 0, bad ADR exits 1, unknown flag exits 2", () => {
  const help = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);

  const out = [];
  const err = [];
  assert.equal(main(["--bad"], (s) => out.push(s), (s) => err.push(s)), 2);

  withTemp((root) => {
    const f = join(root, "0001-ok.md");
    writeFileSync(f, GOOD_ADR);
    assert.equal(main([f], () => {}, () => {}), 0);
    const bad = join(root, "0002-bad.md");
    writeFileSync(bad, "# 0002: Missing status\n");
    assert.equal(main([bad], () => {}, () => {}), 1);
  });
});
