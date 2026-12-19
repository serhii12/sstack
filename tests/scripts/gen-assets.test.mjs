import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, plan, write } from "../../scripts/gen-assets.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(ROOT, "scripts", "gen-assets.mjs");

function put(root, rel, content, mode) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  if (mode) chmodSync(p, mode);
}

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), "gen-assets-"));
  try {
    put(root, "hooks/guard.mjs", "// guard\n");
    put(root, "templates/AGENTS.md", "agents\n");
    put(root, "templates/githooks/prepare-commit-msg", "#!/bin/sh\n", 0o755);
    put(root, "scripts/install.mjs", "// install\n");
    put(root, "scripts/wizard-lib.mjs", "// wizard\n");
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("this repo: every copy in the setup skill is the same as its source", () => {
  assert.deepEqual(check(ROOT), [], "run bun run gen:assets");
});

test("this repo: the setup skill holds the installer, the guard and the templates", () => {
  const to = plan(ROOT).copies.map((c) => c.to);
  for (const want of ["skills/setup/scripts/init.mjs", "skills/setup/scripts/wizard-lib.mjs", "skills/setup/assets/hooks/guard-git.mjs", "skills/setup/assets/hooks/git-policy.mjs", "skills/setup/assets/templates/AGENTS.md", "skills/setup/assets/templates/githooks/prepare-commit-msg", "skills/setup/assets/templates/claude-settings.json"]) {
    assert.ok(to.includes(want), `${want} is not planned`);
  }
});

// npx github:<owner>/sstack <target> runs the "bin" of package.json. The skill copy runs as node .agents/skills/setup/scripts/init.mjs.
test("this repo: package.json names the installer as its bin, and the installer and its copy are executable", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.deepEqual(pkg.bin, { sstack: "scripts/install.mjs" });
  for (const rel of ["scripts/install.mjs", "skills/setup/scripts/init.mjs"]) {
    assert.ok(statSync(join(ROOT, rel)).mode & 0o100, `${rel} is not executable. Fix: chmod +x scripts/install.mjs, then run bun run gen:assets.`);
    assert.match(readFileSync(join(ROOT, rel), "utf8"), /^#!\/usr\/bin\/env node\n/, rel);
  }
});

test("write makes the copies and keeps the mode, then check finds nothing", () =>
  withRoot((root) => {
    assert.equal(check(root).length, 5);
    const changed = write(root);
    assert.deepEqual(changed.sort(), ["skills/setup/assets/hooks/guard.mjs", "skills/setup/assets/templates/AGENTS.md", "skills/setup/assets/templates/githooks/prepare-commit-msg", "skills/setup/scripts/init.mjs", "skills/setup/scripts/wizard-lib.mjs"]);
    assert.equal(readFileSync(join(root, "skills/setup/scripts/init.mjs"), "utf8"), "// install\n");
    assert.equal(statSync(join(root, "skills/setup/assets/templates/githooks/prepare-commit-msg")).mode & 0o777, 0o755);
    assert.deepEqual(check(root), []);
    assert.deepEqual(write(root), [], "a second run changes nothing");
  }));

test("check finds a changed source, a changed copy, a changed mode and a copy with no source", () =>
  withRoot((root) => {
    write(root);
    put(root, "hooks/guard.mjs", "// guard v2\n");
    assert.match(check(root)[0].message, /skills\/setup\/assets\/hooks\/guard\.mjs is not the same as hooks\/guard\.mjs\. Fix: edit hooks\/guard\.mjs, then run bun run gen:assets\./);
    write(root);
    assert.deepEqual(check(root), []);

    put(root, "skills/setup/scripts/init.mjs", "// edited by hand\n");
    assert.equal(check(root)[0].path, "skills/setup/scripts/init.mjs");
    write(root);

    chmodSync(join(root, "skills/setup/assets/templates/githooks/prepare-commit-msg"), 0o644);
    assert.equal(check(root)[0].path, "skills/setup/assets/templates/githooks/prepare-commit-msg");
    write(root);

    put(root, "skills/setup/assets/hooks/old.mjs", "// old\n");
    assert.match(check(root)[0].message, /skills\/setup\/assets\/hooks\/old\.mjs has no source file\. Fix: run bun run gen:assets\./);
    assert.deepEqual(write(root), ["skills/setup/assets/hooks/old.mjs"]);
    assert.equal(existsSync(join(root, "skills/setup/assets/hooks/old.mjs")), false);
    assert.deepEqual(check(root), []);
  }));

test("cli: --check exits 1 on a copy that is not current, and 0 after a run", () =>
  withRoot((root) => {
    const run = (...args) => spawnSync(process.execPath, [SCRIPT, "--root", root, ...args], { encoding: "utf8" });
    const before = run("--check");
    assert.equal(before.status, 1, before.stdout + before.stderr);
    assert.match(before.stderr, /Fix: run bun run gen:assets\./);
    assert.equal(run().status, 0);
    assert.equal(run("--check").status, 0);
    assert.equal(run("--bogus").status, 2);
  }));
