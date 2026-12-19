#!/usr/bin/env node
// gen-assets: copies the installer and the files that it installs into the `setup` skill.
//
// A skills installer copies only the skill folders. So the `setup` skill must hold all that a
// project needs: the installer, the guard hooks and the templates. The source of each file stays
// where it is. This script makes the copy, and `--check` finds a copy that is not current.
//
//   hooks/**             -> skills/setup/assets/hooks/**
//   templates/**         -> skills/setup/assets/templates/**
//   scripts/install.mjs  -> skills/setup/scripts/init.mjs
//   scripts/wizard-lib.mjs   -> skills/setup/scripts/wizard-lib.mjs
//
// Never edit a copy. Edit the source, then run this script.
//
// Usage: node scripts/gen-assets.mjs [--check] [--root <dir>]
// Exit 0 done or current, 1 a copy is not current (--check only), 2 usage or read error.

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "Usage: node scripts/gen-assets.mjs [--check] [--root <dir>]";
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Each source folder and the folder of its copy. The copy holds exactly the files of the source. */
export const TREES = [
  { from: "hooks", to: "skills/setup/assets/hooks" },
  { from: "templates", to: "skills/setup/assets/templates" },
];
/** Each source file and its copy. */
export const FILES = [
  { from: "scripts/install.mjs", to: "skills/setup/scripts/init.mjs" },
  { from: "scripts/wizard-lib.mjs", to: "skills/setup/scripts/wizard-lib.mjs" },
];

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === ".DS_Store") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function same(a, b) {
  try {
    return readFileSync(a).equals(readFileSync(b)) && (statSync(a).mode & 0o777) === (statSync(b).mode & 0o777);
  } catch {
    return false;
  }
}

/** The work to do under root: { copies: [{ from, to }], extra: [path] }. All paths are relative to root. */
export function plan(root) {
  const copies = [];
  const extra = [];
  for (const t of TREES) {
    const fromDir = join(root, t.from);
    const toDir = join(root, t.to);
    const want = new Set();
    for (const f of walk(fromDir)) {
      const rel = relative(fromDir, f);
      want.add(rel);
      copies.push({ from: join(t.from, rel), to: join(t.to, rel) });
    }
    for (const f of walk(toDir)) {
      const rel = relative(toDir, f);
      if (!want.has(rel)) extra.push(join(t.to, rel));
    }
  }
  for (const f of FILES) copies.push({ ...f });
  return { copies, extra };
}

/** The copies that are not current: [{ path, message }]. An empty list means that all is current. */
export function check(root) {
  const { copies, extra } = plan(root);
  const problems = [];
  for (const c of copies) {
    if (!existsSync(join(root, c.from))) problems.push({ path: c.from, message: `the source ${c.from} is missing. Fix: put the file back, or remove it from scripts/gen-assets.mjs.` });
    else if (!existsSync(join(root, c.to))) problems.push({ path: c.to, message: `${c.to} is missing. It is the copy of ${c.from}. Fix: run bun run gen:assets.` });
    else if (!same(join(root, c.from), join(root, c.to))) problems.push({ path: c.to, message: `${c.to} is not the same as ${c.from}. Fix: edit ${c.from}, then run bun run gen:assets.` });
  }
  for (const p of extra) problems.push({ path: p, message: `${p} has no source file. Fix: run bun run gen:assets.` });
  return problems;
}

/** Make every copy current and remove each copy that has no source. Returns the paths that changed. */
export function write(root) {
  const { copies, extra } = plan(root);
  const changed = [];
  for (const c of copies) {
    const from = join(root, c.from);
    const to = join(root, c.to);
    if (!existsSync(from)) throw new Error(`the source ${c.from} is missing. Fix: put the file back, or remove it from scripts/gen-assets.mjs.`);
    if (same(from, to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    chmodSync(to, statSync(from).mode & 0o777);
    changed.push(c.to);
  }
  for (const p of extra) {
    rmSync(join(root, p));
    changed.push(p);
  }
  return changed;
}

function main(argv) {
  let checkOnly = false;
  let root = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") checkOnly = true;
    else if (a === "--root" && argv[i + 1] !== undefined) root = resolve(argv[++i]);
    else {
      console.error(`gen-assets: unknown argument ${a}. Fix: use only the arguments in the usage line.\n${USAGE}`);
      return 2;
    }
  }
  try {
    if (checkOnly) {
      const problems = check(root);
      for (const p of problems) console.error(`gen-assets: ${p.message}`);
      console.log(`${plan(root).copies.length} copies checked, ${problems.length} problem(s).`);
      return problems.length > 0 ? 1 : 0;
    }
    const changed = write(root);
    for (const p of changed) console.log(`wrote  ${p}`);
    console.log(`${plan(root).copies.length} copies, ${changed.length} changed.`);
    return 0;
  } catch (e) {
    console.error(`gen-assets: ${e.message}`);
    return 2;
  }
}

/** True when this file is the script that node started. Compares real paths, so a symlink to it still runs. Pass import.meta.url of the file. */
export function isMain(url) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
