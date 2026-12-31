#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ATTACH_RE, BuildError, GIT_SAFE, gitEnv, openBuilds, readBuilds, requireCleanMain, requireOnMain,
  resolveRepo, storePath, takeMergeLock, trustPath, trustedMain, writeTrust,
} from './build.mjs';
import { installedRoot } from './deploy.mjs';
import { LOCAL_NOTES } from './fence.mjs';
import { openNoFollow, readNoFollow } from './nofollow.mjs';
import { EXPORT_SUBJECT, REPO, sameRepo } from './origin.mjs';
import { ROOT_KEY, appsPath, appsRepo, repoRole, yoloOf } from './repos.mjs';

export const MARKER = 'yolo-move.json';
export const BACKUPS = 'refs/yolo/backup/';
export const BASE_REF = 'refs/yolo/base';
const MAIN = 'refs/heads/main';
const KEEP = 'apps/.gitkeep';
const GIT_BUFFER = 512 * 1024 * 1024;
const COMMAND = 'npm run move-apps';

const IGNORE = ['.DS_Store', '*.swp', '*~', 'node_modules/', '/.claude/worktrees/', ...LOCAL_NOTES.map((n) => `/${n}`), ''].join('\n');

const RULES = `# Apps

This repo holds only the owner's yolo apps, one folder each under
\`apps/<name>/\`. yolo itself (the host, the iOS shell, the docs and the tests)
is another repo, at the path \`git config yolo.root\` prints. Read its
\`docs/BUILD-BRIEF.md\`, \`docs/DESIGN.md\` and \`docs/BRIDGES.md\` before changing
an app.

A session opened here is a build:

1. Work in a git worktree, never in this checkout.
2. From inside it, run
   \`node "$(git config yolo.root)/host/build.mjs" start --request "<the task>"\`.
   It renames the branch to \`build/<slug>\` and prints the build id.
3. Change only files under \`apps/<name>/\`, tests and changelog entries
   included, and commit as you go. A build that changes anything else is
   refused.
4. Check with \`node "$(git config yolo.root)/host/build.mjs" test\`.
5. Finish with \`node "$(git config yolo.root)/host/build.mjs" ready <id>\`.

Never commit to main, merge into it or rebase onto it. The host merges a
build when the owner taps Merge. This repo has no remote and needs none.

If an app needs something yolo does not have, say so and stop there. That
change is a build in the yolo repo.
`;

const AGENTS_TEXT = '# Apps\n\nCLAUDE.md is the rule file for this repo; read it first.\n';

const refuse = (message, code) => { throw new BuildError(message, code); };
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const look = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const some = (list, n = 5) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;
const first = (e) => String(e.stderr || e.message || e).trim().split('\n')[0];

function raw(cwd, args, { env, input } = {}) {
  return execFileSync('git', [...GIT_SAFE, ...args], {
    cwd, env: gitEnv(env), encoding: 'utf8', maxBuffer: GIT_BUFFER, input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  });
}
const git = (cwd, ...args) => raw(cwd, args).trim();
const quiet = (cwd, ...args) => { try { return git(cwd, ...args); } catch { return null; } };
const names = (cwd, ...args) => raw(cwd, args).split('\0').filter(Boolean);
const has = (cwd, object) => quiet(cwd, 'cat-file', '-e', object) !== null;
const mainOf = (repo) => quiet(repo, 'rev-parse', '--verify', '-q', `${MAIN}^{commit}`) ?? refuse(`${repo} has no main branch`);

function withIndex(repo, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-index-'));
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
  try { return fn((args, input) => raw(repo, args, { env, input }).trim()); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function identity(repo) {
  return [['user.name', 'yolo'], ['user.email', 'yolo@localhost']].filter(([k]) => !quiet(repo, 'config', '--get', k));
}

function commitTree(repo, tree, parents, message) {
  return git(repo, ...identity(repo).flatMap(([k, v]) => ['-c', `${k}=${v}`]), 'commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message);
}

export function hostPort(repoDir) {
  try { return Number(new URL(JSON.parse(fs.readFileSync(path.join(repoDir, 'yolo.config.json'), 'utf8')).server).port) || undefined; } catch { return undefined; }
}

export function trustBlocked(home, command = COMMAND) {
  for (const [p, mode] of [[path.dirname(trustPath(home)), fs.constants.W_OK], [trustPath(home), fs.constants.R_OK | fs.constants.W_OK]]) {
    try { fs.accessSync(p, mode); } catch (e) {
      if (e.code !== 'ENOENT') return `this session cannot write ${p}; run \`${command}\` in your own terminal`;
    }
  }
  return null;
}

const freshClone = (repo) => {
  const moves = (quiet(repo, 'reflog', 'show', '--format=%gs', MAIN) || '').split('\n').filter(Boolean);
  return moves.length === 1 && moves[0].startsWith('clone: from ');
};

const staleTrust = (repo, home) => {
  const known = trustedMain(repo, home);
  return Boolean(known) && (!has(repo, `${known}^{commit}`) || (known !== mainOf(repo) && freshClone(repo)));
};

export function repairTrust(repo, home) {
  if (!staleTrust(repo, home)) return false;
  writeTrust(repo, mainOf(repo), home);
  return true;
}

function requireTrusted(repo, home) {
  const known = trustedMain(repo, home);
  const main = mainOf(repo);
  if (known && known !== main) refuse('main moved outside a merge; run `node host/build.mjs trust-main` after checking `git log`');
  return main;
}

const appFiles = (repo, rev) => names(repo, 'ls-tree', '-r', '-z', '--name-only', rev, '--', 'apps/').filter((f) => f !== KEEP);

function appEntries(repo, rev) {
  return new Map(names(repo, 'ls-tree', '-z', rev, '--', 'apps/').map((l) => {
    const [, meta, file] = /^([^\t]+)\t([\s\S]+)$/.exec(l);
    return [file, meta];
  }).filter(([f]) => f !== KEEP));
}

const appNames = (repo, rev) => [...appEntries(repo, rev)].filter(([, meta]) => meta.includes(' tree ')).map(([f]) => path.posix.basename(f));

export function appsInYolo(repoDir) {
  return appFiles(repoDir, mainOf(repoDir)).length > 0;
}

const hadApps = (repo, range) => Boolean(git(repo, 'log', '-1', '--format=%H', range, '--', 'apps/', `:(exclude)${KEEP}`));

const movable = (repo) => appsInYolo(repo) || hadApps(repo, mainOf(repo));

const isEntry = (f) => f.startsWith('changelog/') && f !== 'changelog/README.md';

function publicBase(repo, from) {
  const origin = quiet(repo, 'remote', 'get-url', 'origin');
  if (!origin || !sameRepo(origin, quiet(repo, 'config', '--get', 'yolo.template') || REPO)) return null;
  const remote = quiet(repo, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/main^{commit}');
  const base = remote && quiet(repo, 'merge-base', from, remote);
  if (!base || !git(repo, 'log', '--format=%s', base).split('\n').some((s) => EXPORT_SUBJECT.test(s))) return null;
  if (appFiles(repo, base).length) return null;
  const changed = names(repo, 'diff', '--name-only', '--no-renames', '-z', base, from);
  return changed.every((f) => f.startsWith('apps/') || isEntry(f)) ? base : null;
}

function owesCleaning(repo, from) {
  if (appFiles(repo, from).length) return true;
  const base = publicBase(repo, from);
  return Boolean(base) && base !== from && hadApps(repo, `${base}..${from}`);
}

function cleanedTree(repo, from) {
  return withIndex(repo, (g) => {
    g(['read-tree', from]);
    g(['update-index', '-z', '--force-remove', '--stdin'], appFiles(repo, from).map((f) => `${f}\0`).join(''));
    if (!has(repo, `${from}:${KEEP}`)) g(['update-index', '--add', '--cacheinfo', `100644,${g(['hash-object', '-w', '--stdin'], '')},${KEEP}`]);
    return g(['write-tree']);
  });
}

export function settleCleanTrust(repoDir, home) {
  const known = trustedMain(repoDir, home);
  const main = mainOf(repoDir);
  if (!known || known === main || !appsRepo(repoDir) || !has(repoDir, `${known}^{commit}`) || !owesCleaning(repoDir, known)) return false;
  const own = publicBase(repoDir, known) === main
    || (git(repoDir, 'log', '-1', '--format=%P', main) === known && git(repoDir, 'rev-parse', `${main}^{tree}`) === cleanedTree(repoDir, known));
  if (own) writeTrust(repoDir, main, home);
  return own;
}

function stagingOf(target, repoDir) {
  const dir = `${target}.moving`;
  const clear = () => {
    const st = look(dir);
    if (!st) return;
    const unknown = () => refuse(`${dir} exists and is not a move this command left behind; look at it and move it away`);
    if (!st.isDirectory()) unknown();
    const inside = fs.readdirSync(dir);
    if (inside.some((n) => n !== MARKER)) {
      let owner = null;
      try { owner = JSON.parse(readNoFollow(path.join(dir, MARKER))).yolo; } catch {}
      if (owner !== repoDir) unknown();
    }
    for (const n of inside.filter((x) => x !== MARKER)) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const open = () => {
    clear();
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, MARKER), `${JSON.stringify({ yolo: repoDir })}\n`, { flag: 'wx' });
    return path.join(dir, 'repo');
  };
  return { clear, open };
}

function ownCommit(repo, { parent = null, message }) {
  const files = { [KEEP]: '', '.gitignore': IGNORE, 'CLAUDE.md': RULES, 'AGENTS.md': AGENTS_TEXT };
  const tree = withIndex(repo, (g) => {
    g(['read-tree', '--empty']);
    if (parent && has(repo, `${parent}:apps`)) g(['read-tree', '--prefix=apps/', `${parent}:apps`]);
    for (const [file, text] of Object.entries(files)) {
      g(['update-index', '--add', '--cacheinfo', `100644,${g(['hash-object', '-w', '--stdin'], text)},${file}`]);
    }
    return g(['write-tree']);
  });
  git(repo, 'update-ref', MAIN, commitTree(repo, tree, parent ? [parent] : [], message));
  git(repo, 'reset', '-q', '--hard');
}

function configure(repo, repoDir) {
  git(repo, 'config', ROOT_KEY, repoDir);
  for (const k of ['user.name', 'user.email']) {
    const own = quiet(repoDir, 'config', '--local', '--get', k);
    if (own) git(repo, 'config', k, own);
  }
  for (const [k, v] of identity(repo)) git(repo, 'config', k, v);
}

function refuseOpen(repoDir) {
  const open = openBuilds(repoDir);
  if (open.length) refuse(`${open.length > 1 ? 'builds are' : 'a build is'} open in yolo (${some(open.map((b) => b.id))}); merge or drop ${open.length > 1 ? 'them' : 'it'} first`);
}

function land(repo, target, repoDir, home, step) {
  if (look(target)) refuse(`${target} appeared during the move; nothing was changed`);
  const main = mainOf(repo);
  writeTrust(target, main, home);
  step('trusted');
  refuseOpen(repoDir);
  fs.renameSync(repo, target);
  step('renamed');
  if (trustedMain(target, home) !== main) writeTrust(target, main, home);
  if (appsRepo(repoDir) !== target) refuse(`${target} is in place but does not read as this yolo's apps repo`);
}

function create({ repoDir, home, step }) {
  const target = appsPath(repoDir);
  if (look(target)) {
    const owner = yoloOf(target);
    if (!owner) refuse(`${target} exists and is not a yolo apps repo; move it away`);
    if (look(owner)) refuse(`${target} holds the apps of the yolo at ${owner}; if they belong to this one, run \`git -C ${target} config ${ROOT_KEY} ${repoDir}\``);
    const apps = real(target);
    mainOf(apps);
    refuseOpen(repoDir);
    git(apps, 'config', ROOT_KEY, repoDir);
    if (!trustedMain(apps, home)) writeTrust(apps, mainOf(apps), home); else repairTrust(apps, home);
    return { state: 'repointed', apps };
  }
  refuseOpen(repoDir);
  const staging = stagingOf(target, repoDir);
  const repo = staging.open();
  step('marked');
  git(path.dirname(repo), 'init', '-q', '--template=', '--initial-branch=main', repo);
  configure(repo, repoDir);
  ownCommit(repo, { message: 'Start the apps repo' });
  step('committed');
  land(repo, target, repoDir, home, step);
  staging.clear();
  return { state: 'created', apps: target };
}

function copyFile(from, to, mode) {
  const fd = openNoFollow(from, fs.constants.O_RDONLY);
  try {
    const { atime, mtime } = fs.fstatSync(fd);
    fs.writeFileSync(to, fs.readFileSync(fd), { flag: 'wx', mode });
    fs.utimesSync(to, atime, mtime);
  } finally { fs.closeSync(fd); }
}

function copyRecords(repoDir, repo) {
  const from = path.dirname(storePath(repoDir));
  const to = path.join(repo, '.git');
  const records = [...readBuilds(repoDir).values()].filter((r) => ['merged', 'dropped'].includes(r.state) && (r.app || r.apps?.length));
  if (!records.length) return;
  fs.writeFileSync(path.join(to, 'builds.jsonl'), records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const copy = (dir, mode, wanted) => {
    if (!look(path.join(from, dir))?.isDirectory()) return;
    fs.mkdirSync(path.join(to, dir), { mode: mode === 0o600 ? 0o700 : 0o755 });
    for (const n of fs.readdirSync(path.join(from, dir)).filter(wanted)) copyFile(path.join(from, dir, n), path.join(to, dir, n), mode);
  };
  const ids = new Set(records.map((r) => r.id));
  copy('builds', 0o644, (n) => ids.has(n.split('.')[0]));
  const attached = new Set(records.flatMap((r) => [r.attach, ...r.changes.map((c) => c?.attach)]).flat().filter((x) => typeof x === 'string' && ATTACH_RE.test(x)));
  copy('attach', 0o600, (n) => attached.has(n));
}

function verify(repoDir, from, repo) {
  const was = appEntries(repoDir, from);
  const now = appEntries(repo, MAIN);
  const wrong = [...new Set([...was.keys(), ...now.keys()])].filter((f) => was.get(f) !== now.get(f));
  if (wrong.length) refuse(`the copy differs from yolo's main in ${some(wrong)}`);
  if (git(repo, 'status', '--porcelain')) refuse(`the copy in ${repo} did not check out clean`);
  if (look(path.join(repo, '.git', 'objects', 'info', 'alternates'))) refuse(`the copy in ${repo} borrows objects from another repo`);
}

async function moveOut({ repoDir, home, step, ready }) {
  const target = appsPath(repoDir);
  if (look(target)) refuse(`${target} already exists and this yolo has apps of its own; move one of them away`);
  await requireOnMain(repoDir);
  const from = requireTrusted(repoDir, home);
  refuseOpen(repoDir);
  await requireCleanMain(repoDir);
  const staging = stagingOf(target, repoDir);
  const repo = staging.open();
  step('marked');
  raw(path.dirname(repo), ['clone', '-q', '--no-local', '--no-checkout', '--single-branch', '--no-tags', '--template=', '-o', 'origin', '--branch=main', repoDir, repo]);
  step('cloned');
  git(repo, 'remote', 'remove', 'origin');
  for (const ref of git(repo, 'for-each-ref', '--format=%(refname)').split('\n').filter((r) => r && r !== MAIN)) git(repo, 'update-ref', '--no-deref', '-d', ref);
  if (mainOf(repo) !== from) refuse('main moved while it was copied; run it again');
  configure(repo, repoDir);
  ownCommit(repo, { parent: from, message: 'Keep only the apps' });
  step('committed');
  copyRecords(repoDir, repo);
  step('records');
  verify(repoDir, from, repo);
  await requireOnMain(repoDir);
  await requireCleanMain(repoDir);
  if (requireTrusted(repoDir, home) !== from) refuse('main moved while the apps were copied; run it again');
  await ready();
  land(repo, target, repoDir, home, step);
  staging.clear();
  return { apps: target, names: appNames(target, MAIN) };
}

function interrupted(repoDir, to) {
  const dirty = names(repoDir, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=no');
  return dirty.length > 0 && dirty.every((l) => l.startsWith(' D ') && !has(repoDir, `${to}:${l.slice(3)}`));
}

function makeRoom(repoDir, from, to) {
  const same = [];
  for (const f of names(repoDir, 'diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', from, to)) {
    const at = path.join(repoDir, f);
    const st = look(at);
    if (!st) continue;
    if (!st.isFile() || git(repoDir, 'hash-object', '--no-filters', '--', at) !== git(repoDir, 'rev-parse', `${to}:${f}`)) refuse(`${f} is in the way and git does not track it; move it away`);
    same.push(at);
  }
  for (const at of same) fs.rmSync(at);
}

function backUp(repoDir, from) {
  const kept = git(repoDir, 'for-each-ref', '--format=%(refname)', '--points-at', from, BACKUPS).split('\n')[0];
  if (kept) return kept;
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  for (let n = 1; ; n++) {
    const ref = `${BACKUPS}${stamp}${n > 1 ? `-${n}` : ''}`;
    if (quiet(repoDir, 'rev-parse', '--verify', '-q', ref)) continue;
    git(repoDir, 'update-ref', ref, from, '');
    return ref;
  }
}

async function cleanYolo({ repoDir, apps, home, step }) {
  settleCleanTrust(repoDir, home);
  const from = requireTrusted(repoDir, home);
  if (!owesCleaning(repoDir, from)) return null;
  await requireOnMain(repoDir);
  refuseOpen(repoDir);
  const lost = [...appEntries(repoDir, from)].filter(([, meta]) => !has(apps, meta.split(' ')[2])).map(([f]) => f);
  if (lost.length) refuse(`${some(lost)} in yolo ${lost.length > 1 ? 'are' : 'is'} not in ${apps}, so ${lost.length > 1 ? 'they stay' : 'it stays'}; bring ${lost.length > 1 ? 'them' : 'it'} there in a build first`);
  const base = publicBase(repoDir, from);
  const to = base ?? commitTree(repoDir, cleanedTree(repoDir, from), [from], 'Move the apps to their own repo');
  if (!interrupted(repoDir, to)) await requireCleanMain(repoDir);
  const backup = backUp(repoDir, from);
  step('backup');
  if (!base) git(repoDir, 'update-ref', BASE_REF, to);
  step('base');
  try {
    if (mainOf(repoDir) !== from) refuse('main moved during the cleaning; run it again');
    makeRoom(repoDir, from, to);
    git(repoDir, 'reset', '-q', '--keep', to);
  } catch (e) {
    if (!base && mainOf(repoDir) !== to) quiet(repoDir, 'update-ref', '-d', BASE_REF);
    throw e;
  }
  step('reset');
  writeTrust(repoDir, to, home);
  step('retrusted');
  const left = names(repoDir, 'ls-files', '--others', '-z', '--', 'apps/').filter((f) => path.posix.basename(f) !== '.DS_Store');
  return { how: base ? 'public' : 'commit', backup, left };
}

export async function askHost(repoDir, { ports = [hostPort(repoDir), Number(process.env.PORT) || 4790], wait = 5000, tries = 3 } = {}) {
  for (const port of new Set(ports.filter(Boolean))) {
    for (let n = 1; ; n++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/deploy`, { signal: AbortSignal.timeout(wait) });
        const text = await r.text();
        let answer = null;
        try { answer = JSON.parse(text); } catch {}
        if (answer && typeof answer.busy === 'boolean') return answer;
        break;
      } catch (e) {
        if (e.cause?.code === 'ECONNREFUSED') break;
        if (n >= tries) refuse(`the host on port ${port} did not answer; check that it is running well, then try again`);
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  return null;
}

async function locked({ yoloDir, home, busy }, fn) {
  const { repoDir, linked } = resolveRepo(yoloDir);
  if (linked) refuse(`this is a linked worktree; the main checkout is ${repoDir}`);
  if (repoRole(repoDir).kind === 'apps') refuse(`${repoDir} is an apps repo; run this in ${repoRole(repoDir).yoloDir}`);
  const blocked = trustBlocked(home);
  if (blocked) refuse(blocked);
  const ready = async () => {
    const host = busy ? await busy() : real(installedRoot(home) || '/') === repoDir && await askHost(repoDir);
    if (host?.busy) refuse('the host is in a build, a merge or an install');
    if (host && host.twoRepos !== true) refuse('the running host is older than this yolo and would show no apps; restart it first');
  };
  await ready();
  const release = await takeMergeLock(repoDir, home, { id: 'move-apps', cap: 1000, check: () => {} })
    .catch((e) => refuse(e.code === 'locked' ? 'a merge is running' : e.message));
  try { return await fn(repoDir, ready); } finally { release(); }
}

const noStep = () => {};

export async function createAppsRepo({ yoloDir, home = os.homedir(), step = noStep, busy } = {}) {
  return locked({ yoloDir, home, busy }, (repoDir) => {
    const apps = appsRepo(repoDir);
    if (apps) { repairTrust(apps, home); return { state: 'live', apps }; }
    if (movable(repoDir)) refuse(`this yolo has apps in its own repo; move them with \`${COMMAND}\``);
    return create({ repoDir, home, step });
  });
}

export async function moveApps({ yoloDir, home = os.homedir(), step = noStep, busy } = {}) {
  return locked({ yoloDir, home, busy }, async (repoDir, ready) => {
    const live = appsRepo(repoDir);
    if (!live && !movable(repoDir)) refuse('this yolo has no apps to move');
    const moved = live ? null : await moveOut({ repoDir, home, step, ready });
    const apps = live ?? moved.apps;
    if (live) {
      try { stagingOf(appsPath(repoDir), repoDir).clear(); } catch {}
      if (!trustedMain(live, home)) writeTrust(live, mainOf(live), home); else repairTrust(live, home);
    }
    try {
      const cleaned = await cleanYolo({ repoDir, apps, home, step });
      return { state: moved ? 'moved' : cleaned ? 'cleaned' : 'live', apps, names: moved?.names, cleaned };
    } catch (e) {
      if (!moved) throw e;
      return { state: 'moved', apps, names: moved.names, cleaned: null, owed: first(e) };
    }
  });
}

export async function settleApps({ yoloDir, home = os.homedir(), say = console.log, create: mayCreate = true, step = noStep, busy } = {}) {
  let what = 'apps not moved';
  try {
    const { repoDir, linked } = resolveRepo(yoloDir);
    if (!linked && repoRole(repoDir).kind === 'yolo') {
      if (staleTrust(repoDir, home)) {
        const blocked = trustBlocked(home);
        if (blocked) refuse(blocked);
        repairTrust(repoDir, home);
      }
      const live = appsRepo(repoDir);
      const inYolo = live ? owesCleaning(repoDir, mainOf(repoDir)) : movable(repoDir);
      if (live) {
        what = "yolo's old copies of the apps are not removed";
        const known = trustedMain(repoDir, home);
        const unsettled = known && known !== mainOf(repoDir);
        if (!inYolo && !unsettled && !staleTrust(live, home) && trustedMain(live, home) && !look(`${appsPath(repoDir)}.moving`)) return { state: 'live', apps: live };
      } else if (!inYolo) {
        if (!mayCreate) return { state: 'none' };
        what = 'no apps repo made';
        const r = await createAppsRepo({ yoloDir: repoDir, home, step, busy });
        if (r.state === 'created') say(`your apps go in ${r.apps}, a git repo of their own`);
        if (r.state === 'repointed') say(`found your apps in ${r.apps} and connected them to this yolo`);
        return r;
      }
    }
    const r = await moveApps({ yoloDir, home, step, busy });
    if (r.state === 'moved') say(`your apps are now in ${r.apps}, a git repo of their own${r.names.length ? `: ${r.names.join(', ')}` : ''}`);
    if (r.cleaned) {
      say(`${r.cleaned.how === 'public' ? "yolo's main is back on the public export" : "yolo's main no longer has the apps"}; the main from before is kept as ${r.cleaned.backup}`);
      if (r.cleaned.left.length) say(`kept in yolo, because git does not track ${r.cleaned.left.length > 1 ? 'them' : 'it'}: ${some(r.cleaned.left, 10)}`);
    }
    if (r.owed) say(`yolo's old copies of the apps are not removed: ${r.owed}. When that is settled, run \`${COMMAND}\` again`);
    return r;
  } catch (e) {
    const reason = first(e);
    say(`${what}: ${reason}${reason.includes(COMMAND) ? '' : `. When that is settled, run \`${COMMAND}\` in ${path.resolve(yoloDir)}`}`);
    return { state: 'refused', reason };
  }
}

export function appsLine(yoloDir, home = os.homedir()) {
  try {
    const { repoDir } = resolveRepo(yoloDir);
    const live = appsRepo(repoDir);
    const inYolo = appNames(repoDir, mainOf(repoDir));
    const count = (n) => `${n} app${n === 1 ? '' : 's'}`;
    if (!live) return inYolo.length ? `apps: ${count(inYolo.length)} still in yolo's own repo, run ${COMMAND}` : `apps: no apps repo yet, run ${COMMAND}`;
    const known = trustedMain(live, home);
    return `apps: ${live}, ${count(appNames(live, MAIN).length)}${known && known !== mainOf(live) ? ', main moved outside a merge' : ''}${inYolo.length ? `; old copies still in yolo, run ${COMMAND}` : ''}`;
  } catch (e) { return `apps: ${first(e)}`; }
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 2) { console.error('usage: node host/move-apps.mjs'); process.exit(2); }
  settleApps({ yoloDir: fileURLToPath(new URL('..', import.meta.url)) }).then((r) => {
    if (r.state === 'live') console.log(`nothing to move: your apps are in ${r.apps}`);
    if (r.state === 'refused' || r.owed) process.exitCode = 1;
  });
}
