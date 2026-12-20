// init and doctor of scripts/install.mjs, with the questions of scripts/wizard-lib.mjs.
// A test drives the prompts with --answers (one answer per question, split at |, empty = recommended).
// A fake `gh` on PATH logs each call, so a test can prove that no label was created.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STEERING_MAX_LINES, checkScript, ciChecks, createPrompter, detectChecks, detectTracker, fillAgents, labelNames, protectionCommand, repoSlug, steeringCheck } from "../../scripts/wizard-lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const INSTALL = join(ROOT, "scripts", "install.mjs");
const GUARD = join(ROOT, "hooks", "guard-git.mjs");

const cleanEnv = () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  return env;
};

const sh = (cwd, cmd, args) => spawnSync(cmd, args, { cwd, encoding: "utf8", env: cleanEnv() });
const git = (cwd, ...args) => sh(cwd, "git", args);

/** A temp folder with a fake gh. Its calls go to calls.log. */
function fakeBin() {
  const dir = mkdtempSync(join(tmpdir(), "init-bin-"));
  const log = join(dir, "calls.log");
  writeFileSync(join(dir, "gh"), `#!/bin/sh\necho "$@" >> "${log}"\nexit 0\n`);
  chmodSync(join(dir, "gh"), 0o755);
  return { dir, calls: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
}

const OFFLINE_GH = (() => {
  const dir = mkdtempSync(join(tmpdir(), "init-offline-gh-"));
  writeFileSync(join(dir, "gh"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(dir, "gh"), 0o755);
  return { dir };
})();

/** A git repo with one commit. origin: a URL, or null for no remote. */
function repo({ origin = "https://github.com/acme/widgets.git", pkg = { name: "widgets", description: "Sells widgets.", scripts: { lint: "node -e 0", test: "node -e 0" } } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "init-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  if (origin) git(dir, "remote", "add", "origin", origin);
  if (pkg) writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  else writeFileSync(join(dir, "README.md"), "x\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

/** Run install.mjs. No terminal: stdin is a pipe. */
function run(dir, args, { bin, input = "" } = {}) {
  const env = cleanEnv();
  // With no fake gh, a real gh would call the network (doctor reads the branch protection). A stub that fails keeps the run offline.
  env.PATH = `${(bin ?? OFFLINE_GH).dir}:${env.PATH}`;
  const r = spawnSync(process.execPath, [INSTALL, ...args], { cwd: dir, encoding: "utf8", env, input });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const read = (dir, rel) => readFileSync(join(dir, rel), "utf8");
const cleanup = (...dirs) => dirs.forEach((d) => rmSync(typeof d === "string" ? d : d.dir, { recursive: true, force: true }));

// ---- detection

test("tracker detection: the recommended tracker follows the origin URL", { timeout: 60000 }, () => {
  assert.equal(detectTracker("https://github.com/a/b.git"), "github");
  assert.equal(detectTracker("git@github.com:a/b.git"), "github");
  assert.equal(detectTracker("https://gitlab.com/g/p.git"), "gitlab");
  assert.equal(detectTracker("git@gitlab.example.org:g/s/p.git"), "gitlab");
  assert.equal(detectTracker("https://bitbucket.org/a/b.git"), "local");
  assert.equal(detectTracker(""), "local");
  assert.equal(detectTracker(undefined), "local");
});

test("repo slug: owner/name from an https, ssh or group URL", { timeout: 60000 }, () => {
  assert.equal(repoSlug("https://github.com/acme/widgets.git"), "acme/widgets");
  assert.equal(repoSlug("git@github.com:acme/widgets.git"), "acme/widgets");
  assert.equal(repoSlug("https://gitlab.com/group/sub/proj"), "group/sub/proj");
  assert.equal(repoSlug(""), null);
});

test("check detection: package.json scripts, the package manager, Makefile, pyproject and go.mod", { timeout: 60000 }, () => {
  const d = mkdtempSync(join(tmpdir(), "init-det-"));
  try {
    writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { lint: "x", typecheck: "y", "format:check": "z", test: "t", build: "b" } }));
    let f = detectChecks(d);
    assert.deepEqual(f.checks, ["npm run lint", "npm run typecheck", "npm run format:check"]);
    assert.equal(f.test, "npm test");
    assert.equal(f.install, "npm install");
    writeFileSync(join(d, "bun.lock"), "");
    f = detectChecks(d);
    assert.deepEqual(f.checks, ["bun run lint", "bun run typecheck", "bun run format:check"]);
    assert.equal(f.test, "bun test");
    rmSync(join(d, "package.json"));
    rmSync(join(d, "bun.lock"));
    writeFileSync(join(d, "Makefile"), "lint:\n\ttrue\ntest:\n\ttrue\n");
    assert.deepEqual(detectChecks(d).checks, ["make lint"]);
    rmSync(join(d, "Makefile"));
    writeFileSync(join(d, "pyproject.toml"), "[tool.ruff]\nline-length = 100\n[tool.pytest.ini_options]\n");
    f = detectChecks(d);
    assert.deepEqual(f.checks, ["ruff check ."]);
    assert.equal(f.test, "pytest");
    rmSync(join(d, "pyproject.toml"));
    assert.deepEqual(detectChecks(d).checks, []);
  } finally {
    cleanup(d);
  }
});

test("a package.json with no lint, typecheck or format script gives no check", { timeout: 60000 }, () => {
  const d = mkdtempSync(join(tmpdir(), "init-det-"));
  try {
    writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { build: "b", start: "s" } }));
    assert.deepEqual(detectChecks(d).checks, []);
  } finally {
    cleanup(d);
  }
});

test("the check script runs each command and stops at the first failure", { timeout: 60000 }, () => {
  const text = checkScript(["npm run lint", "npm run typecheck"], "package.json");
  assert.match(text, /^#!\/bin\/sh\n/);
  assert.match(text, /\nset -e\nnpm run lint\nnpm run typecheck\n$/);
  assert.doesNotMatch(text, /PLACEHOLDER/);
});

test("AGENTS.md fill: the Project line and the lines that have a command; a line with no command stays", { timeout: 60000 }, () => {
  const tpl = readFileSync(join(ROOT, "templates", "AGENTS.md"), "utf8");
  const out = fillAgents(tpl, "Sells widgets.", { install: "npm install", test: "npm test", lint: "npm run lint", typecheck: null });
  assert.match(out, /^Project: `Sells widgets\.`\.$/m);
  assert.match(out, /^- Install: `npm install`$/m);
  assert.match(out, /^- Lint and format: `npm run lint`$/m);
  assert.match(out, /^- Typecheck: `<command>`$/m);
});

test("label names come from the table of the seed file", { timeout: 60000 }, () => {
  const names = labelNames(readFileSync(join(ROOT, "skills", "setup", "references", "triage-labels.md"), "utf8"));
  for (const n of ["bug", "needs-triage", "ready-for-agent", "wontfix", "P0"]) assert.ok(names.includes(n), n);
});

test("branch protection command: names the repo, the branch and each CI check; none without CI", { timeout: 60000 }, () => {
  const cmd = protectionCommand("acme/widgets", "main", ["build", "node"]);
  assert.match(cmd, /^gh api --method PUT repos\/acme\/widgets\/branches\/main\/protection /);
  assert.match(cmd, /required_status_checks\[contexts\]\[\]=build'/);
  assert.match(cmd, /required_status_checks\[contexts\]\[\]=node'/);
  assert.equal(protectionCommand("acme/widgets", "main", []), null);
  assert.equal(protectionCommand(null, "main", ["a"]), null);
});

test("CI checks: the job names of a workflow that runs on pull requests", { timeout: 60000 }, () => {
  const d = mkdtempSync(join(tmpdir(), "init-ci-"));
  try {
    mkdirSync(join(d, ".github", "workflows"), { recursive: true });
    writeFileSync(join(d, ".github", "workflows", "ci.yml"), "name: ci\non:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  bun:\n    runs-on: x\n    steps: []\n  node:\n    name: Node tests\n    runs-on: x\n");
    writeFileSync(join(d, ".github", "workflows", "cron.yml"), "name: cron\non:\n  schedule:\n    - cron: '0 0 * * *'\njobs:\n  nightly:\n    runs-on: x\n");
    assert.deepEqual(ciChecks(d), ["bun", "Node tests"]);
  } finally {
    cleanup(d);
  }
});

test("prompter: a list gives the answers in order, then empty answers; an injected stream gives its lines", { timeout: 60000 }, async () => {
  const list = createPrompter({ answers: ["a", "b"], output: { write() {} } });
  assert.equal(await list.next(), "a");
  assert.equal(await list.next(), "b");
  assert.equal(await list.next(), "");
  const { Readable } = await import("node:stream");
  const stream = createPrompter({ input: Readable.from(["x\ny\n"]), output: { write() {} } });
  assert.equal(await stream.next(), "x");
  assert.equal(await stream.next(), "y");
  assert.equal(await stream.next(), "");
  stream.close();
});

// ---- init

test("init --yes: installs, writes every recommended answer, commits on sstack/setup, and never pushes or creates a label", { timeout: 60000 }, () => {
  const dir = repo();
  const bin = fakeBin();
  try {
    const r = run(dir, ["init", "--yes", "."], { bin });
    assert.equal(r.status, 0, r.out);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Tracker: github$/m);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Repo: acme\/widgets$/m);
    assert.doesNotMatch(read(dir, "docs/agents/tracker.md"), /<YYYY-MM-DD>/);
    assert.match(read(dir, "docs/agents/triage-labels.md"), /needs-triage/);
    assert.doesNotMatch(read(dir, ".stack/check"), /PLACEHOLDER/);
    assert.match(read(dir, ".stack/check"), /npm run lint/);
    assert.match(read(dir, "AGENTS.md"), /^Project: `Sells widgets\.`\.$/m);
    assert.match(read(dir, "AGENTS.md"), /^- Test: `npm test`$/m);
    assert.equal(git(dir, "branch", "--show-current").stdout.trim(), "sstack/setup");
    assert.match(git(dir, "log", "-1", "--format=%s").stdout, /set up sstack/);
    assert.match(git(dir, "ls-tree", "-r", "--name-only", "HEAD").stdout, /docs\/agents\/tracker\.md/);
    assert.doesNotMatch(bin.calls(), /label create/);
    assert.doesNotMatch(r.out, /^push {4}/m);
    assert.match(r.out, /PASS {2}git guard/);
  } finally {
    cleanup(dir, bin);
  }
});

test("init with no terminal and no flag: same defaults, no push, no label", { timeout: 60000 }, () => {
  const dir = repo();
  const bin = fakeBin();
  try {
    const r = run(dir, ["init", "."], { bin });
    assert.equal(r.status, 0, r.out);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Tracker: github$/m);
    assert.doesNotMatch(bin.calls(), /label create/);
    assert.match(r.out, /there is no terminal/);
    assert.equal(git(dir, "branch", "--show-current").stdout.trim(), "sstack/setup");
  } finally {
    cleanup(dir, bin);
  }
});

test("init --answers: a typed yes creates the missing labels with gh", { timeout: 60000 }, () => {
  const dir = repo();
  const bin = fakeBin();
  try {
    // tracker, keep labels, create labels, write checks, commit, push (origin is a fake URL, so the push fails)
    const r = run(dir, ["init", "--answers", "||y|||n", "."], { bin });
    assert.equal(r.status, 0, r.out);
    assert.match(bin.calls(), /label create bug/);
    assert.match(bin.calls(), /label create needs-triage/);
  } finally {
    cleanup(dir, bin);
  }
});

test("init --answers: a typed yes pushes the branch to origin", { timeout: 60000 }, () => {
  const dir = repo({ origin: null });
  const bare = mkdtempSync(join(tmpdir(), "init-bare-"));
  try {
    git(bare, "init", "-q", "--bare");
    git(dir, "remote", "add", "origin", bare);
    // tracker (local, recommended for a path origin), keep labels, write checks, commit, push
    const r = run(dir, ["init", "--answers", "|||||y", "."]);
    assert.equal(r.status, 0, r.out);
    assert.match(git(bare, "branch", "--list", "sstack/setup").stdout, /sstack\/setup/);
    assert.match(r.out, /^push {4}origin sstack\/setup/m);
  } finally {
    cleanup(dir, bare);
  }
});

test("init --answers: pick local files, refuse the checks and the commit", { timeout: 60000 }, () => {
  const dir = repo();
  try {
    const r = run(dir, ["init", "--answers", "3||n||n", "."]);
    assert.equal(r.status, 1, r.out);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Tracker: local$/m);
    assert.match(read(dir, ".stack/check"), /PLACEHOLDER/);
    assert.equal(git(dir, "branch", "--show-current").stdout.trim(), "main");
    assert.match(r.out, /FAIL {2}\.stack\/check/);
  } finally {
    cleanup(dir);
  }
});

test("init: a yes to the permissions question writes the allow rules before the commit, and a no leaves the manual step", { timeout: 60000 }, () => {
  // Answers: tracker (local), labels, checks, permissions, commit.
  const yes = repo();
  try {
    const r = run(yes, ["init", "--answers", "3|||y|y", "."]);
    assert.match(r.out, /Added \d+ allow rule\(s\) to \.claude\/settings\.json and \d+ to \.claude\/settings\.local\.json/, r.out);
    assert.doesNotMatch(r.out, /Paste these rules/, "nothing to paste after the write");
    assert.ok(JSON.parse(read(yes, ".claude/settings.json")).permissions.allow.includes("Bash(git:*)"));
    assert.ok(JSON.parse(read(yes, ".claude/settings.local.json")).permissions.allow.length > 0);
    // The commit of init holds the shared file with its rules, and git ignores the local file. So the checkout is clean for /build.
    assert.match(git(yes, "show", "HEAD:.claude/settings.json").stdout, /"Bash\(git:\*\)"/);
    assert.equal(git(yes, "status", "--short", "--untracked-files=all").stdout.trim(), "", "the checkout is clean after init");
  } finally {
    cleanup(yes);
  }
  const no = repo();
  try {
    const r = run(no, ["init", "--answers", "3|||n|y", "."]);
    assert.match(r.out, /One manual step: allow the commands of the stack/);
    assert.match(r.out, /Paste these rules/);
    assert.equal(JSON.parse(read(no, ".claude/settings.json")).permissions?.allow, undefined);
    assert.throws(() => read(no, ".claude/settings.local.json"));
    // A second run of init is an update. The settings file is there already, so the install step does not
    // write it. A yes now adds the rules, and the commit of this run must hold the file.
    const again = run(no, ["init", "--yes", "."]);
    assert.match(again.out, /Added \d+ allow rule\(s\) to \.claude\/settings\.json/, again.out);
    assert.match(git(no, "show", "HEAD:.claude/settings.json").stdout, /"Bash\(git:\*\)"/, "the commit of the second run holds the rules");
    assert.equal(git(no, "status", "--short", "--untracked-files=all").stdout.trim(), "", "the checkout is clean after the second run");
  } finally {
    cleanup(no);
  }
});

test("init --answers: other tracker writes no tracker file and says to type /setup", { timeout: 60000 }, () => {
  const dir = repo();
  try {
    const r = run(dir, ["init", "--answers", "4||||n", "."]);
    assert.ok(!existsSync(join(dir, "docs/agents/tracker.md")));
    assert.match(r.out, /Type \/setup/);
    assert.match(r.out, /FAIL {2}tracker/);
  } finally {
    cleanup(dir);
  }
});

test("init: the recommended tracker for a repo with no remote is local files", { timeout: 60000 }, () => {
  const dir = repo({ origin: null });
  try {
    const r = run(dir, ["init", "--yes", "."]);
    assert.equal(r.status, 0, r.out);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Tracker: local$/m);
  } finally {
    cleanup(dir);
  }
});

test("init: a GitLab remote recommends GitLab and asks the Premium question", { timeout: 60000 }, () => {
  const dir = repo({ origin: "https://gitlab.com/g/p.git" });
  try {
    const r = run(dir, ["init", "--answers", "|y||", "."]);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Tracker: gitlab$/m);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Repo: g\/p$/m);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Blocking links: native$/m);
    assert.match(r.out, /Premium or Ultimate/);
  } finally {
    cleanup(dir);
  }
});

test("init, second run: it acts as --update and keeps the answers of the first run", { timeout: 60000 }, () => {
  const dir = repo();
  try {
    assert.equal(run(dir, ["init", "--yes", "."]).status, 0);
    writeFileSync(join(dir, "docs/agents/tracker.md"), `${read(dir, "docs/agents/tracker.md")}\nMy own line.\n`);
    writeFileSync(join(dir, ".stack/check"), "#!/bin/sh\necho mine\n");
    const before = read(dir, "AGENTS.md");
    const r = run(dir, ["init", "--answers", "3||n||n", "."]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /init runs as --update/);
    assert.match(r.out, /docs\/agents\/tracker\.md exists\. I keep it/);
    assert.match(r.out, /already filled in/);
    assert.match(read(dir, "docs/agents/tracker.md"), /My own line\./);
    assert.match(read(dir, "docs/agents/tracker.md"), /^Tracker: github$/m);
    assert.equal(read(dir, ".stack/check"), "#!/bin/sh\necho mine\n");
    assert.equal(read(dir, "AGENTS.md"), before);
  } finally {
    cleanup(dir);
  }
});

test("init --dry-run asks nothing and writes nothing", { timeout: 60000 }, () => {
  const dir = repo();
  try {
    const r = run(dir, ["init", "--dry-run", "."]);
    assert.equal(r.status, 0, r.out);
    assert.ok(!existsSync(join(dir, "docs/agents/tracker.md")));
    assert.ok(!existsSync(join(dir, "AGENTS.md")));
    assert.match(r.out, /Dry run: no question asked/);
  } finally {
    cleanup(dir);
  }
});

test("install.mjs without a subcommand still installs and asks nothing", { timeout: 60000 }, () => {
  const dir = repo();
  try {
    const r = run(dir, ["."]);
    assert.equal(r.status, 0, r.out);
    assert.ok(existsSync(join(dir, "AGENTS.md")));
    assert.ok(!existsSync(join(dir, "docs/agents/tracker.md")));
  } finally {
    cleanup(dir);
  }
});

test("--yes and --answers work only with init; doctor takes no option", { timeout: 60000 }, () => {
  const dir = repo();
  try {
    assert.equal(run(dir, ["--yes", "."]).status, 2);
    assert.equal(run(dir, ["doctor", "--update"]).status, 2);
  } finally {
    cleanup(dir);
  }
});

// ---- doctor

function installed() {
  const dir = repo();
  assert.equal(run(dir, ["init", "--yes", "."]).status, 0);
  return dir;
}

test("doctor: PASS on a fresh init, exit 0, from the repo and from the skill copy", { timeout: 60000 }, () => {
  const dir = installed();
  const bin = fakeBin();
  try {
    const r = run(dir, ["doctor"], { bin });
    assert.equal(r.status, 0, r.out);
    for (const want of [/PASS {2}git guard \.claude\/hooks\/guard-git\.mjs/, /PASS {2}git hook path/, /PASS {2}prepare-commit-msg/, /PASS {2}\.stack\/check/, /PASS {2}tracker/]) assert.match(r.out, want);
    assert.doesNotMatch(r.out, /FAIL/);
    const copy = spawnSync(process.execPath, [join(dir, ".agents/skills/setup/scripts/init.mjs"), "doctor"], { cwd: dir, encoding: "utf8", env: cleanEnv() });
    assert.equal(copy.status, 0, copy.stdout + copy.stderr);
    assert.match(copy.stdout, /PASS {2}git guard/);
  } finally {
    cleanup(dir, bin);
  }
});

test("doctor: FAIL when the guard hook allows everything (planted bug)", { timeout: 60000 }, () => {
  const dir = installed();
  try {
    writeFileSync(join(dir, ".claude/hooks/guard-git.mjs"), "process.exit(0);\n");
    const r = run(dir, ["doctor"]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL {2}git guard \.claude\/hooks\/guard-git\.mjs: did not block: git commit -n \(exit 0\), git push --force origin main \(exit 0\)/);
  } finally {
    cleanup(dir);
  }
});

test("doctor: FAIL when the guard hook is gone", { timeout: 60000 }, () => {
  const dir = installed();
  try {
    rmSync(join(dir, ".claude/hooks"), { recursive: true });
    const r = run(dir, ["doctor"]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL {2}git guard: no guard hook/);
  } finally {
    cleanup(dir);
  }
});

test("doctor: FAIL when core.hooksPath is unset (planted bug)", { timeout: 60000 }, () => {
  const dir = installed();
  try {
    git(dir, "config", "--unset", "core.hooksPath");
    const r = run(dir, ["doctor"]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL {2}git hook path: core\.hooksPath is not set\. Fix: run: git config core\.hooksPath \.githooks/);
  } finally {
    cleanup(dir);
  }
});

test("doctor: FAIL when the git hook is not executable", { timeout: 60000 }, () => {
  const dir = installed();
  try {
    chmodSync(join(dir, ".githooks/prepare-commit-msg"), 0o644);
    const r = run(dir, ["doctor"]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL {2}prepare-commit-msg: the hook is not executable/);
  } finally {
    cleanup(dir);
  }
});

test("doctor: FAIL for a placeholder check in a repo with code, FAIL for a check that fails, WARN in a repo with no code", { timeout: 60000 }, () => {
  const dir = installed();
  const empty = repo({ pkg: null });
  try {
    writeFileSync(join(dir, ".stack/check"), "#!/bin/sh\nexit 3\n");
    assert.match(run(dir, ["doctor"]).out, /FAIL {2}\.stack\/check: it exits 3/);
    run(empty, ["init", "--yes", "."]);
    const r = run(empty, ["doctor"]);
    assert.match(r.out, /WARN {2}\.stack\/check: it is still the placeholder/);
    assert.equal(r.status, 0, r.out);
    writeFileSync(join(empty, "package.json"), "{}");
    assert.match(run(empty, ["doctor"]).out, /FAIL {2}\.stack\/check: it is still the placeholder/);
  } finally {
    cleanup(dir, empty);
  }
});

test("doctor: FAIL when docs/agents/tracker.md is missing", { timeout: 60000 }, () => {
  const dir = installed();
  try {
    rmSync(join(dir, "docs/agents/tracker.md"));
    const r = run(dir, ["doctor"]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL {2}tracker: docs\/agents\/tracker\.md is missing/);
  } finally {
    cleanup(dir);
  }
});

test("doctor: WARN, not FAIL, when the stack is not on the default branch of origin", { timeout: 60000 }, () => {
  const dir = installed();
  try {
    const r = run(dir, ["doctor"]);
    assert.match(r.out, /WARN {2}stack on origin/);
    assert.equal(r.status, 0, r.out);
  } finally {
    cleanup(dir);
  }
});

test("doctor writes nothing", { timeout: 60000 }, () => {
  const dir = installed();
  try {
    const before = git(dir, "status", "--porcelain", "--ignored").stdout;
    run(dir, ["doctor"]);
    assert.equal(git(dir, "status", "--porcelain", "--ignored").stdout, before);
  } finally {
    cleanup(dir);
  }
});

// ---- the git guard: the agent may run doctor, never init

function guard(command) {
  return spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: ROOT }), encoding: "utf8" });
}

test("guard: blocks init and every other run of the installer, lets doctor through", { timeout: 60000 }, () => {
  for (const c of ["node .agents/skills/setup/scripts/init.mjs init", "node .agents/skills/setup/scripts/init.mjs --update .", "npx github:serhii12/sstack init --yes"]) {
    const r = guard(c);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /stack-installer|installer of the stack/, c);
  }
  for (const c of ["node .agents/skills/setup/scripts/init.mjs doctor", "npx github:serhii12/sstack doctor"]) assert.equal(guard(c).status, 0, c);
});

// ---- doctor: branch protection (read only, via gh api)

function protectionBin(script) {
  const dir = mkdtempSync(join(tmpdir(), "init-bin-"));
  const log = join(dir, "calls.log");
  writeFileSync(join(dir, "gh"), `#!/bin/sh\necho "$@" >> "${log}"\n${script}\n`);
  chmodSync(join(dir, "gh"), 0o755);
  return { dir, calls: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
}

test("doctor: WARN when the default branch has no protection and no ruleset, and it only reads", () => {
  const dir = installed();
  const bin = protectionBin(`case "$2" in *protection) echo "gh: Branch not protected (HTTP 404)" >&2; exit 1 ;; *rules/branches*) echo '[]'; exit 0 ;; esac\nexit 0`);
  try {
    const r = run(dir, ["doctor"], { bin });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /WARN {2}branch protection: main has no protection and no ruleset/);
    assert.match(bin.calls(), /api repos\/acme\/widgets\/branches\/main\/protection/);
    assert.doesNotMatch(bin.calls(), /-X|--method|-f |-F /);
  } finally {
    cleanup(dir, bin);
  }
});

test("doctor: PASS when the branch is protected, or a ruleset covers it", () => {
  const dir = installed();
  const prot = protectionBin(`exit 0`);
  const rules = protectionBin(`case "$2" in *protection) echo "Branch not protected" >&2; exit 1 ;; *rules/branches*) echo '[{"type":"pull_request"}]'; exit 0 ;; esac\nexit 0`);
  try {
    assert.match(run(dir, ["doctor"], { bin: prot }).out, /PASS {2}branch protection: main has protection rules/);
    assert.match(run(dir, ["doctor"], { bin: rules }).out, /PASS {2}branch protection: main has 1 ruleset rule/);
  } finally {
    cleanup(dir, prot, rules);
  }
});

test("steeringCheck: a long AGENTS.md or CLAUDE.md gives a warning, a short one passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "steering-"));
  try {
    writeFileSync(join(dir, "AGENTS.md"), "x\n".repeat(STEERING_MAX_LINES + 5));
    writeFileSync(join(dir, "CLAUDE.md"), "See AGENTS.md\n");
    const seen = [];
    steeringCheck(dir, (status, name, detail) => seen.push([status, name, detail]));
    assert.equal(seen.length, 2);
    assert.equal(seen[0][0], "WARN");
    assert.match(seen[0][2], /AGENTS\.md has \d+ lines/);
    assert.equal(seen[1][0], "PASS");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
