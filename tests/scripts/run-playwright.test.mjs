import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { browserCache, MANIFEST_DIR, pinnedVersion, runCapture, stepInvocation, EXIT } from "../../skills/prove/scripts/run-playwright.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "..", "skills", "prove", "scripts", "run-playwright.mjs");

/**
 * A fake npm. `npm ci` makes a fake `playwright` package and a `.bin/playwright` command in the
 * current folder. It records each call in calls.log. `mode` makes one step fail.
 */
function fakeNpm(dir, mode = "ok", { stdoutNoise = false } = {}) {
  const npm = join(dir, "npm");
  const logFile = join(dir, "calls.log");
  const shQuotedLog = "'" + logFile.replace(/'/g, "'\\''") + "'";
  writeFileSync(
    npm,
    `#!/usr/bin/env node
import { appendFileSync, mkdirSync, writeFileSync, chmodSync, existsSync } from "node:fs";
appendFileSync(${JSON.stringify(logFile)}, process.cwd() + " npm " + process.argv.slice(2).join(" ") + "\\n");
if (${JSON.stringify(stdoutNoise)}) process.stdout.write("NPM_INSTALL_NOISE\\n");
if (${JSON.stringify(mode)} === "npm-fails") process.exit(7);
if (!existsSync("package-lock.json")) process.exit(9);
mkdirSync("node_modules/playwright", { recursive: true });
writeFileSync("node_modules/playwright/package.json", JSON.stringify({ name: "playwright", type: "module", exports: "./index.mjs" }));
writeFileSync("node_modules/playwright/index.mjs", "export const chromium = { fake: true };\\n");
if (${JSON.stringify(mode)} === "no-bin") process.exit(0);
mkdirSync("node_modules/.bin", { recursive: true });
const pw = [
  "#!/bin/sh",
  'printf "%s\\\\n" "$PWD playwright $*" >> ' + ${JSON.stringify(shQuotedLog)},
  ...(${JSON.stringify(stdoutNoise)} ? ['echo "PLAYWRIGHT_DOWNLOAD_NOISE"'] : []),
  ${JSON.stringify(mode)} === "browser-fails" ? "exit 5" : "exit 0",
  "",
].join("\\n");
writeFileSync("node_modules/.bin/playwright", pw);
chmodSync("node_modules/.bin/playwright", 0o755);
`,
  );
  chmodSync(npm, 0o755);
  return npm;
}

function setup(mode) {
  const root = mkdtempSync(join(tmpdir(), "run-playwright-test-"));
  const project = join(root, "project");
  const tmpRoot = join(root, "tmp");
  mkdirSync(project);
  mkdirSync(tmpRoot);
  const capture = join(project, "capture.mjs");
  writeFileSync(
    capture,
    `import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(".artifacts/t/evidence", { recursive: true });
writeFileSync(".artifacts/t/evidence/out.txt", JSON.stringify({ chromium, args: process.argv.slice(2) }));
process.exit(Number(process.argv[2] ?? 0));
`,
  );
  return { root, project, tmpRoot, capture, npm: fakeNpm(root, mode), log: [] };
}

function go(s, args = []) {
  return runCapture({ script: "capture.mjs", args, cwd: s.project, npm: s.npm, tmpRoot: s.tmpRoot, log: (m) => s.log.push(m) });
}

test("runs the capture with playwright from the temp folder, and the paths point into the project", () => {
  const s = setup();
  try {
    const code = go(s, ["0", "x"]);
    assert.equal(code, 0, s.log.join("\n"));
    const out = JSON.parse(readFileSync(join(s.project, ".artifacts/t/evidence/out.txt"), "utf8"));
    assert.deepEqual(out, { chromium: { fake: true }, args: ["0", "x"] });
    const calls = readFileSync(join(s.root, "calls.log"), "utf8");
    assert.match(calls, /prove-playwright-[^ ]* npm ci --no-audit --no-fund --ignore-scripts/);
    assert.match(calls, /prove-playwright-[^ ]* playwright install chromium/);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("nothing goes into the project: no package.json, lockfile or node_modules", () => {
  const s = setup();
  try {
    assert.equal(go(s), 0);
    assert.deepEqual(readdirSync(s.project).sort(), [".artifacts", "capture.mjs"]);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("the temp folder is deleted after a pass and after a failure", () => {
  for (const mode of ["ok", "npm-fails", "browser-fails", "no-bin"]) {
    const s = setup(mode);
    try {
      go(s);
      assert.deepEqual(readdirSync(s.tmpRoot), [], mode);
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }
});

test("the exit code of the capture script comes through", () => {
  const s = setup();
  try {
    assert.equal(go(s, ["4"]), 4);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a failed install exits 3 and does not run the capture", () => {
  for (const mode of ["npm-fails", "browser-fails", "no-bin"]) {
    const s = setup(mode);
    try {
      assert.equal(go(s), EXIT.INSTALL, mode);
      assert.equal(existsSync(join(s.project, ".artifacts")), false, mode);
      assert.match(s.log.join("\n"), /Fix: /, mode);
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }
});

test("the first log line says what is installed and where, for the report", () => {
  const s = setup();
  try {
    go(s);
    assert.match(s.log[0], new RegExp(`playwright@${pinnedVersion().replace(/\./g, "\\.")} with npm ci in .*prove-playwright-.* \\(deleted at the end\\), and Chromium in .*ms-playwright \\(kept\\)`));
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a missing capture script exits 2 and makes no temp folder", () => {
  const s = setup();
  try {
    const code = runCapture({ script: "nope.mjs", cwd: s.project, npm: s.npm, tmpRoot: s.tmpRoot, log: (m) => s.log.push(m) });
    assert.equal(code, EXIT.USAGE);
    assert.deepEqual(readdirSync(s.tmpRoot), []);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("the pinned version is exact", () => {
  assert.match(pinnedVersion(), /^\d+\.\d+\.\d+$/);
});

test("package-lock.json pinned playwright version matches package.json", () => {
  const version = pinnedVersion(MANIFEST_DIR);
  const lock = JSON.parse(readFileSync(join(MANIFEST_DIR, "package-lock.json"), "utf8"));
  assert.equal(lock.packages[""].dependencies.playwright, version);
  assert.equal(lock.packages["node_modules/playwright"].version, version);
  assert.equal(lock.packages["node_modules/playwright-core"].version, version);
});

test("browserCache follows the Playwright defaults", () => {
  assert.equal(browserCache({ PLAYWRIGHT_BROWSERS_PATH: "/x" }, "linux", "/h"), "/x");
  assert.equal(browserCache({}, "darwin", "/h"), join("/h", "Library", "Caches", "ms-playwright"));
  assert.equal(browserCache({}, "linux", "/h"), join("/h", ".cache", "ms-playwright"));
  assert.equal(browserCache({ LOCALAPPDATA: "/local" }, "win32", "/h"), join("/local", "ms-playwright"));
  assert.equal(browserCache({}, "win32", "/h"), join("/h", "AppData", "Local", "ms-playwright"));
});

test("win32 runs npm and playwright.cmd via cmd.exe without DEP0190, quotes spaces and rejects metachars; POSIX runs direct", () => {
  const w = stepInvocation("C:\\Program Files\\nodejs\\npm.cmd", ["ci", "--no-audit"], "win32", { cwd: "/tmp/x" }, { ComSpec: "C:\\Windows\\System32\\cmd.exe" });
  assert.equal(w.file, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(w.args, ["/d", "/s", "/c", '""C:\\Program Files\\nodejs\\npm.cmd" ci --no-audit"']);
  assert.deepEqual(w.opts, { stdio: ["ignore", 2, 2], shell: false, windowsVerbatimArguments: true, cwd: "/tmp/x" });
  assert.throws(() => stepInvocation("npm&calc", ["ci"], "win32"), /unsafe Windows command token/);

  const l = stepInvocation("npm", ["ci"], "linux", { cwd: "/tmp/x" });
  assert.deepEqual(l, { file: "npm", args: ["ci"], opts: { stdio: ["ignore", 2, 2], shell: false, cwd: "/tmp/x" } });
  assert.equal(stepInvocation("npm", ["ci"], "darwin").opts.shell, false);

  for (const targetOs of ["win32", "linux"]) {
    const s = setup();
    const calls = [];
    const spySpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if ((targetOs === "linux" && cmd === "npm" && args[0] === "ci") || (targetOs === "win32" && /cmd\.exe$/i.test(cmd) && args[3]?.includes("npm ci"))) {
        const binDir = join(opts.cwd, "node_modules", ".bin");
        mkdirSync(binDir, { recursive: true });
        writeFileSync(join(binDir, targetOs === "win32" ? "playwright.cmd" : "playwright"), "");
      }
      return { status: 0 };
    };
    try {
      const code = runCapture({
        script: "capture.mjs",
        args: ["arg 1"],
        cwd: s.project,
        npm: "npm",
        tmpRoot: s.tmpRoot,
        log: (m) => s.log.push(m),
        os: targetOs,
        spawn: spySpawn,
      });
      assert.equal(code, 0, s.log.join("\n"));
      assert.equal(calls.length, 3, targetOs);
      assert.equal(calls[0].opts.shell, false, `${targetOs} npm must never use shell: true (DEP0190)`);
      assert.deepEqual(calls[0].opts.stdio, ["ignore", 2, 2]);
      assert.equal(calls[1].opts.shell, false, `${targetOs} playwright must never use shell: true`);
      assert.deepEqual(calls[1].opts.stdio, ["ignore", 2, 2]);
      if (targetOs === "win32") {
        assert.match(calls[0].file ?? calls[0].cmd, /cmd\.exe$/i);
        assert.equal(calls[0].opts.windowsVerbatimArguments, true);
        assert.match(calls[1].args[3], /playwright\.cmd install chromium/);
      } else {
        assert.equal(calls[0].cmd, "npm");
        assert.match(calls[1].cmd, /playwright$/);
      }
      assert.equal(calls[2].cmd, process.execPath);
      assert.equal(calls[2].opts.shell, undefined);
      assert.equal(calls[2].opts.stdio, "inherit");
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }
});

test("cli: install output goes to stderr, stdout keeps only capture output, and spaces in paths and args work", () => {
  const root = mkdtempSync(join(tmpdir(), "run-playwright-space-"));
  try {
    const project = join(root, "my project");
    const tmpRoot = join(root, "my tmp");
    const binDir = join(root, "fake bin");
    mkdirSync(project);
    mkdirSync(tmpRoot);
    mkdirSync(binDir);
    fakeNpm(binDir, "ok", { stdoutNoise: true });
    const capture = join(project, "my capture.mjs");
    writeFileSync(
      capture,
      `import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(".artifacts/t/evidence", { recursive: true });
writeFileSync(".artifacts/t/evidence/out.json", JSON.stringify({ chromium, args: process.argv.slice(2) }));
process.stdout.write("CAPTURE_ONLY\\n");
`,
    );
    const env = {
      ...process.env,
      PATH: [binDir, dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
      TMPDIR: tmpRoot,
      TEMP: tmpRoot,
      TMP: tmpRoot,
    };
    const r = spawnSync(process.execPath, [SCRIPT, capture, "hello world", "arg two"], {
      cwd: project,
      encoding: "utf8",
      env,
    });
    assert.equal(r.status, 0, `${r.error ? r.error.message + "\n" : ""}${r.stdout ?? ""}${r.stderr ?? ""}`);
    assert.equal(r.stdout, "CAPTURE_ONLY\n");
    assert.match(r.stderr, /NPM_INSTALL_NOISE/);
    assert.match(r.stderr, /PLAYWRIGHT_DOWNLOAD_NOISE/);
    assert.match(r.stderr, /run-playwright: installs playwright@/);
    const out = JSON.parse(readFileSync(join(project, ".artifacts/t/evidence/out.json"), "utf8"));
    assert.deepEqual(out, { chromium: { fake: true }, args: ["hello world", "arg two"] });
    assert.deepEqual(readdirSync(tmpRoot), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cli: no argument exits 2, --dry-run prints the install line and installs nothing", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 2);
  const d = spawnSync(process.execPath, [SCRIPT, "--dry-run", "capture.mjs"], { encoding: "utf8" });
  assert.equal(d.status, 0, d.stderr);
  assert.match(d.stdout, /installs playwright@\d/);
});
