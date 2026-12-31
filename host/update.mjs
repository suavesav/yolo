#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  GIT_SAFE, gitEnv, resolveRepo, openBuilds, trustedMain, trustMain, takeMergeLock,
  deployFromTerminal, hostDeploy, runTests,
} from './build.mjs';
import { installedRoot } from './deploy.mjs';
import { EXPORT_SUBJECT, REPO, sameRepo } from './origin.mjs';
import { appsInYolo, askHost, hostPort, settleApps, settleCleanTrust, trustBlocked } from './move-apps.mjs';
import { appsRepo } from './repos.mjs';
import { summary } from './app-check.mjs';
import { RELEASES_FILE, releaseOf, releasesBetween } from './version.mjs';

export const APP_PATHS = ['apps/', 'changelog/'];
export const FETCH_REFSPEC = '+refs/heads/main:refs/remotes/origin/main';
const RUNNING = ['building', 'asking'];
const FETCH_TIMEOUT = 120000;
const GIT_BUFFER = 64 * 1024 * 1024;

export function updatePlan({ branch = null, head = null, remote = null, base = null, dirty = [], files = [] } = {}) {
  const stop = (why, reason) => ({ action: 'stop', why, reason });
  if (!remote) return stop('remote', 'origin has no main branch');
  if (branch !== 'main') return stop('branch', `the checkout is on ${branch || 'no branch'}, not main`);
  if (!base) return stop('base', 'main shares no history with origin/main');
  if (remote === base) return { action: 'current' };
  if (dirty.length) return stop('dirty', `${dirty.length} tracked file${dirty.length > 1 ? 's have' : ' has'} uncommitted changes`);
  if (head === base) return { action: 'forward' };
  const outside = files.filter((f) => !APP_PATHS.some((p) => f.startsWith(p)));
  return { action: 'merge', outside };
}

export function clean(s, max = 300) {
  const t = String(s ?? '').replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g, '');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const NOTE_LINES = 200;
export function breakingNotes(updating, subjects) {
  const crossed = new Set(subjects.map((s) => EXPORT_SUBJECT.exec(s)?.[1]?.slice(0, 7)).filter(Boolean));
  const out = [];
  let cur = null;
  let left = NOTE_LINES;
  for (const raw of String(updating || '').split('\n')) {
    const line = clean(raw);
    const m = /^## Export ([0-9a-f]{7})(?:, .*)?$/.exec(line);
    if (m) { cur = crossed.has(m[1]) ? [] : null; if (cur) out.push(cur); }
    if (cur && left > 0) { cur.push(line); left--; }
  }
  return out.map((s) => s.join('\n').trim()).filter(Boolean);
}

export function validChecks(found) {
  if (!Array.isArray(found) || found.length > 500) return null;
  const out = [];
  for (const r of found) {
    if (!r || typeof r !== 'object' || typeof r.app !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(r.app)) return null;
    if (!Array.isArray(r.problems) || !r.problems.length || r.problems.length > 5000) return null;
    const problems = [];
    for (const p of r.problems) {
      if (!p || typeof p !== 'object' || typeof p.check !== 'string' || typeof p.text !== 'string') return null;
      problems.push({ check: clean(p.check, 40), ...(typeof p.rule === 'string' ? { rule: clean(p.rule, 40) } : {}), text: clean(p.text) });
    }
    out.push({ app: r.app, problems, request: `Bring ${r.app} up to the current app rules` });
  }
  return out;
}

const INCOMING_TIMEOUT = 30000;
export function incomingChecks(repoDir, remote, { timeout = INCOMING_TIMEOUT, appsDir = path.join(appsRepo(repoDir) ?? repoDir, 'apps') } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-incoming-')));
  const g = (...args) => execFileSync('git', [...GIT_SAFE, ...args], { cwd: repoDir, env: gitEnv(), maxBuffer: GIT_BUFFER, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    let entry;
    try { entry = g('ls-tree', remote, '--', 'host/app-check.mjs').toString(); } catch { return []; }
    if (!entry.trim()) return [];
    if (!/^100(644|755) blob /.test(entry)) return null;
    const tar = g('archive', '--format=tar', remote, '--', 'host', 'scripts', 'docs/DESIGN.md', 'package.json');
    if (spawnSync('/usr/bin/tar', ['-xf', '-', '-C', tmp, '--no-same-owner', '--no-same-permissions'], { input: tar }).status !== 0) return null;
    const walk = (dir) => {
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if (d.isSymbolicLink() || !(d.isDirectory() || d.isFile())) return false;
        if (d.isDirectory() && !walk(path.join(dir, d.name))) return false;
      }
      return true;
    };
    if (!walk(tmp)) return null;
    const r = spawnSync(process.execPath, [path.join(tmp, 'host', 'app-check.mjs'), '--json', '--apps', appsDir], {
      cwd: tmp, encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: tmp, TMPDIR: tmp },
    });
    return validChecks(JSON.parse(r.stdout));
  } catch { return null; } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export function exportName(subject) {
  return EXPORT_SUBJECT.exec(subject || '')?.[1]?.slice(0, 7) ?? subject;
}

const RELEASE = /^v\d+\.\d+(?:\.\d+)?$/;
const MERGE_SUBJECT = /^Update from \S+ to \S+/;
export function mergeSubject(oldSubject, newSubject, newSha = '') {
  const to = EXPORT_SUBJECT.test(newSubject || '') || RELEASE.test(newSubject || '') ? exportName(newSubject) : newSha;
  return `Update from ${exportName(oldSubject)} to ${to}`;
}

export function blocking(repoDir, added, tracked, untracked = () => false) {
  const entry = (dir, want) => {
    let names;
    try { names = fs.readdirSync(dir); } catch { return null; }
    if (names.includes(want)) return want;
    try { fs.lstatSync(path.join(dir, want)); } catch { return null; }
    const fold = (s) => s.normalize('NFC').toLowerCase();
    return names.find((n) => fold(n) === fold(want)) ?? null;
  };
  const found = new Map();
  for (const p of added) {
    const parts = p.split('/');
    let dir = repoDir;
    let rel = '';
    for (let i = 0; i < parts.length; i++) {
      const name = entry(dir, parts[i]);
      if (name === null) break;
      rel = rel ? `${rel}/${name}` : name;
      dir = path.join(dir, name);
      let st;
      try { st = fs.lstatSync(dir); } catch { break; }
      const last = i === parts.length - 1;
      if (st.isDirectory() && !last) continue;
      found.set(rel, st.isDirectory());
      break;
    }
  }
  if (!found.size) return [];
  const known = tracked([...found.keys()]);
  const under = (rel) => [...known].some((f) => f === rel || f.startsWith(`${rel}/`));
  return [...found.keys()].filter((rel) => !under(rel) || (found.get(rel) && untracked(rel))).sort();
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

const COPY = /^update-copy-(\d+)$/;
const copyMark = (repoDir, name) => path.join(resolveRepo(repoDir).commonDir, 'worktrees', name, 'yolo-update');

function removeCopy(repoDir, dir) {
  const g = (...args) => { try { execFileSync('git', [...GIT_SAFE, ...args], { cwd: repoDir, env: gitEnv(), stdio: 'ignore' }); } catch {} };
  g('worktree', 'remove', '--force', '--force', dir);
  fs.rmSync(dir, { recursive: true, force: true });
  g('worktree', 'prune');
}

export function clearCopies(repoDir) {
  const root = `${repoDir}-worktrees`;
  let names = [];
  try { names = fs.readdirSync(root); } catch {}
  for (const n of names) {
    const pid = Number(COPY.exec(n)?.[1]);
    if (pid && (pid === process.pid || !alive(pid)) && fs.existsSync(copyMark(repoDir, n))) removeCopy(repoDir, path.join(root, n));
  }
}

export async function testMerged(repoDir, sha, { test = runTests } = {}) {
  const root = `${repoDir}-worktrees`;
  const name = `update-copy-${process.pid}`;
  const worktree = path.join(root, name);
  let made = false;
  try {
    fs.mkdirSync(root, { recursive: true });
    if (fs.existsSync(worktree)) throw new Error(`${worktree} exists`);
    execFileSync('git', [...GIT_SAFE, 'worktree', 'add', '-q', '--detach', worktree, sha], { cwd: repoDir, env: gitEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
    made = true;
    fs.writeFileSync(copyMark(repoDir, name), '');
    await test(repoDir, worktree, { apps: [], appOnly: false });
    return null;
  } catch (e) {
    const text = e.code === 'tests' ? e.message : first(e);
    return { ran: e.code === 'tests', lines: text.replaceAll(` in ${worktree}`, '').split('\n').map((l) => clean(l)) };
  } finally {
    if (made) removeCopy(repoDir, worktree);
    try { fs.rmdirSync(root); } catch {}
  }
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const first = (e) => String(e.stderr || e.stdout || e.message || '').trim().split('\n')[0];

export async function update({
  dir = process.cwd(), home = os.homedir(), say = console.log,
  hostRoot = installedRoot(home), busy = hostDeploy, deploy = deployFromTerminal, fetch = true,
  template = null, confirm = null, check = incomingChecks, move = settleApps, testing = testMerged,
} = {}) {
  const skipped = (reason) => { say(`not updated: ${reason}`); return { state: 'skipped', reason }; };
  const refused = (reason, extra = {}) => { say(`not updated: ${reason}`); return { state: 'refused', reason, ...extra }; };

  let repo;
  try { repo = resolveRepo(dir); } catch { return skipped(`${dir} is not a git clone`); }
  if (repo.linked) return skipped(`this is a linked worktree; the main checkout is ${repo.repoDir}`);
  const { repoDir } = repo;
  const git = (...args) => execFileSync('git', [...GIT_SAFE, ...args], { cwd: repoDir, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: FETCH_TIMEOUT, maxBuffer: GIT_BUFFER }).trim();
  const quiet = (...args) => { try { return git(...args); } catch { return null; } };
  const subject = (sha) => git('log', '-1', '--format=%s', sha);

  const lines = (s) => (s ? s.split('\n').filter(Boolean) : []);
  const origin = quiet('remote', 'get-url', 'origin');
  if (origin === null) return skipped('the checkout has no origin to update from');
  const from = template ?? (quiet('config', '--get', 'yolo.template') || REPO);
  if (!sameRepo(origin, from)) return skipped(`origin is ${origin}, not ${from}; to update from it, run \`git config yolo.template ${origin}\``);
  if (fs.existsSync(path.join(repo.commonDir, 'info', 'grafts'))) return refused(`${path.join(repo.commonDir, 'info', 'grafts')} changes this checkout's history as git reads it; remove it and update again`);
  if (fs.existsSync(path.join(repo.commonDir, 'MERGE_HEAD'))) {
    let msg = '';
    try { msg = fs.readFileSync(path.join(repo.commonDir, 'MERGE_MSG'), 'utf8'); } catch {}
    return refused(`${MERGE_SUBJECT.test(msg) ? 'an earlier update was interrupted inside its merge' : 'a merge is open in this checkout'}; run \`git merge --abort\` in ${repoDir}, then update again`);
  }
  if (fetch) {
    try { git('fetch', '-q', '--no-tags', 'origin', FETCH_REFSPEC); } catch (e) { return refused(`could not fetch from origin: ${first(e)}`); }
  }
  const head = git('rev-parse', 'HEAD');
  const remote = quiet('rev-parse', '--verify', '-q', 'refs/remotes/origin/main');
  const base = remote ? quiet('merge-base', head, remote) : null;
  if (remote && base && !lines(git('log', '--format=%s', base)).some((s) => EXPORT_SUBJECT.test(s))) {
    return skipped('origin is not an export of the public template');
  }
  const releaseAt = (sha) => releaseOf(quiet('show', `${sha}:package.json`));
  const label = (sha) => { const s = subject(sha); const v = EXPORT_SUBJECT.test(s) ? releaseAt(sha) : null; return v ? `v${v}` : s; };
  const name = (sha) => { const s = label(sha); return RELEASE.test(s) || EXPORT_SUBJECT.test(s) ? s : `${git('rev-parse', '--short', sha)} (${s})`; };
  try { settleCleanTrust(repoDir, home); } catch {}
  try { clearCopies(repoDir); } catch {}
  const trusted = trustedMain(repoDir, home);
  const mine = Boolean(hostRoot) && real(hostRoot) === repoDir;
  const repos = () => [repoDir, appsRepo(repoDir)].filter(Boolean);
  const moveApps = async () => {
    if (!move) return {};
    const r = await move({ yoloDir: repoDir, home, say, create: mine, busy: async () => (!mine ? null : busy === hostDeploy ? askHost(repoDir) : busy(hostPort(repoDir))) });
    return ['none', 'live'].includes(r.state) ? {} : { apps: r };
  };
  const settle = async (touched) => {
    let installed = null;
    let stopped = false;
    if (mine) {
      try { ({ installed } = await deploy({ touched, id: 'update' }, repoDir)); } catch (e) {
        stopped = true;
        say(`the update is in place, but the restart or install stopped: ${first(e)}. Run \`npm run setup -- --check\``);
        process.exitCode = 1;
      }
      if (installed === false) say('install owed: with the phone on USB or the same Wi-Fi, run `npm run install-phone`');
    } else if (touched.includes('host') || touched.includes('Shell')) {
      say('the host is not installed from this checkout, so nothing was restarted or installed');
    }
    return { installed, stopped };
  };
  const topLevel = (a, b) => [...new Set(git('diff', '--name-only', '-z', a, b).split('\0').filter(Boolean).map((f) => f.split('/')[0]))];
  const takeLock = async () => {
    const held = [];
    const release = () => { for (const r of held.splice(0)) r(); };
    try {
      for (const dir of repos()) held.push(await takeMergeLock(dir, home, { id: 'update', cap: 1000, check: () => {} }));
      return release;
    } catch (e) {
      release();
      return e.code === 'locked' ? 'a merge is running; update when it has finished' : `could not take the merge lock: ${e.message}`;
    }
  };
  const cannotWrite = () => trustBlocked(home, 'npm run update');

  if (remote && base && remote !== base && lines(git('log', '--format=%s', `${base}..${head}`)).some((s) => EXPORT_SUBJECT.test(s))) {
    return refused('origin no longer has the export this checkout is on (its main was rewritten). Nothing was changed');
  }
  const files = remote && base ? git('diff', '--name-only', '--no-renames', '-z', base, head).split('\0').filter(Boolean) : [];
  const branchOf = () => { const r = quiet('symbolic-ref', '-q', 'HEAD'); return r && r.startsWith('refs/heads/') ? r.slice('refs/heads/'.length) : null; };
  const dirtyNow = () => lines(git('status', '--porcelain', '--untracked-files=no'));
  const plan = updatePlan({ branch: branchOf(), head, remote, base, files, dirty: dirtyNow() });
  if (trusted && trusted !== head && !(plan.action === 'stop' && ['remote', 'branch', 'base'].includes(plan.why))) {
    if (MERGE_SUBJECT.test(subject(head)) && quiet('rev-parse', '--verify', '-q', `${head}^1`) === trusted) {
      say('this looks like an update that was interrupted; if `git log -1` is what you expect, run `node host/build.mjs trust-main`, then `npm run update`');
    }
    return refused('main moved outside a merge; run `node host/build.mjs trust-main` after checking `git log`, then update again');
  }
  if (plan.action === 'current') {
    const at = name(remote);
    const ahead = remote !== head && lines(git('log', '--format=%s', `${remote}..${head}`)).some((s) => EXPORT_SUBJECT.test(s));
    say(ahead ? `nothing to update: this checkout is ahead of origin, which is at ${at}` : `up to date at ${at}`);
    return { state: 'current', at, ...(ahead ? { ahead: true } : {}), ...await moveApps() };
  }
  if (plan.action === 'stop') {
    return { ...skipped(plan.reason), why: plan.why };
  }

  if (cannotWrite()) return refused(cannotWrite());
  const runningNow = () => {
    const running = repos().flatMap((dir) => openBuilds(dir)).filter((b) => RUNNING.includes(b.state));
    return running.length ? `${running.length > 1 ? 'builds are' : 'a build is'} running (${running.map((b) => b.id).join(', ')}); update when ${running.length > 1 ? 'they have' : 'it has'} finished` : null;
  };
  if (runningNow()) return refused(runningNow());
  if (mine && (await busy(hostPort(repoDir)))?.busy) return refused('the host is in a merge or an install; update when it has finished');
  const inTheWay = (from, to) => {
    const added = git('diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', from, to).split('\0').filter(Boolean);
    const found = blocking(repoDir, added, (paths) => {
      const out = new Set();
      for (let i = 0; i < paths.length; i += 100) {
        for (const f of git('ls-files', '-z', '--', ...paths.slice(i, i + 100).map((p) => `:(literal)${p}`)).split('\0').filter(Boolean)) out.add(f);
      }
      return out;
    }, (rel) => git('ls-files', '-o', '-z', '--', `:(literal)${rel}`) !== '');
    if (!found.length) return null;
    for (const f of found.slice(0, 20)) say(`  ${clean(f)}`);
    return refused(`the new export adds ${added.length > 1 ? 'files' : 'a file'} where you have ${found.length > 1 ? 'files' : 'one'} that git does not track, listed above; move ${found.length > 1 ? 'them' : 'it'} away and update again. Nothing was changed`, { inTheWay: found });
  };
  const early = inTheWay(base, remote);
  if (early) return early;
  const outside = plan.outside ?? [];
  let tree = null;
  if (plan.action === 'merge') {
    try { tree = lines(git('merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', head, remote).replaceAll('\0', '\n'))[0]; } catch (e) {
      if (e.status === 1) {
        const conflicts = [...new Set(String(e.stdout).split('\0').slice(1).filter(Boolean).map((f) => [head, remote].reduce((n, sha) => (n.endsWith(`~${sha}`) ? n.slice(0, -sha.length - 1) : n), f)))];
        const commits = conflicts.length ? lines(git('log', '--no-renames', '--format=%h %s', `${base}..${head}`, '--', ...conflicts.map((f) => `:(literal)${f}`))) : [];
        for (const c of commits) say(`  ${c}`);
        return refused(`the new export conflicts with local commits in ${conflicts.map((f) => clean(f)).join(', ') || 'some files'}. Nothing was changed`, { conflicts, commits });
      }
      if (outside.length) return refused(`git could not combine the new export with your changes to yolo: ${first(e)}. Nothing was changed`);
    }
  }

  const old = name(base);
  const next = name(remote);
  const news = releasesBetween(quiet('show', `${remote}:${RELEASES_FILE}`), releaseAt(base), releaseAt(remote));
  if (news.length) {
    say('new in this update:');
    for (const l of news.flatMap((r) => [`v${r.version}`, ...r.body.split('\n').filter(Boolean)]).slice(0, NOTE_LINES)) say(`  ${clean(l)}`);
  }
  const notes = breakingNotes(quiet('show', `${remote}:UPDATING.md`), lines(git('log', '--format=%s', `${base}..${remote}`)));
  if (notes.length) {
    say('breaking changes in this update:');
    for (const n of notes) for (const l of n.split('\n')) say(`  ${l}`);
  }
  if (confirm && !await confirm({ old, next })) return skipped('you said no');
  const failing = validChecks(await check(repoDir, remote));
  if (failing === null) say("could not run the new export's app checks here; `npm run check-apps` after the update shows what each app needs");
  else if (failing.length) {
    say(`${failing.length} app${failing.length > 1 ? 's' : ''} will need changes after this update:`);
    for (const r of failing) say(`  ${r.app}: ${clean(summary(r.problems))}`);
    if (confirm && !await confirm({ old, next, apps: failing.map((r) => r.app) })) return skipped('you said no');
  }
  const who = quiet('config', 'user.email') ? [] : ['-c', 'user.name=yolo', '-c', 'user.email=yolo@localhost'];
  const message = mergeSubject(label(base), label(remote), git('rev-parse', '--short', remote));
  let tested = null;
  if (outside.length) {
    tested = git(...who, 'commit-tree', tree, '-p', head, '-p', remote, '-m', message);
    say("running yolo's tests on your changes together with the new export; this can take a few minutes");
    const failed = await testing(repoDir, tested);
    if (failed) {
      for (const l of failed.lines.slice(0, 26)) say(`  ${l}`);
      return refused(`yolo's tests ${failed.ran ? 'did not pass' : 'could not run'} on your changes together with the new export; the reason is above. Nothing was changed`, { outside, tests: failed.lines });
    }
  }
  const release = await takeLock();
  if (typeof release === 'string') return refused(release);
  let trustNote = null;
  try {
    if (quiet('rev-parse', 'HEAD') !== head || trustedMain(repoDir, home) !== trusted || branchOf() !== 'main') return refused('main moved while the update was starting; run it again');
    if (dirtyNow().length) return refused('tracked files changed while the update was starting; run it again');
    if (runningNow()) return refused(runningNow());
    const late = tree ? inTheWay(head, tested ?? tree) : inTheWay(base, remote);
    if (late) return late;
    try {
      if (plan.action === 'forward' || tested) git('merge', '-q', '--ff-only', tested ?? remote);
      else git(...who, 'merge', '-q', '--no-ff', '--no-verify', '-m', message, remote);
    } catch (e) {
      quiet('merge', '--abort');
      const back = quiet('rev-parse', 'HEAD') === head && !git('status', '--porcelain', '--untracked-files=no');
      return refused(back ? `git could not apply the update: ${first(e)}. Nothing was changed` : `git stopped part way: ${first(e)}. Look at \`git status\` in ${repoDir}; main was ${head}`);
    }
    if (trusted) {
      try { await trustMain({ cwd: repoDir, home }); } catch (e) { trustNote = `the trusted-main record could not be written (${first(e)}): run \`node host/build.mjs trust-main\` in ${repoDir}, or the next merge refuses`; }
    }
  } finally { release(); }

  const touched = topLevel(base, remote);
  const carried = [...new Set(files.filter((f) => f.startsWith('apps/')).map((f) => f.split('/')[1]).filter(Boolean))];
  say(`updated from ${old} to ${next}`);
  if (carried.length) say(`kept your apps: ${carried.join(', ')}`);
  if (outside.length) say(`kept your changes to yolo: ${outside.slice(0, 10).map((f) => clean(f)).join(', ')}${outside.length > 10 ? ` and ${outside.length - 10} more` : ''}`);
  if (failing?.length) {
    say(`${failing.length > 1 ? 'these apps need' : 'this app needs'} changes for the current app rules; in the launcher, ask for:`);
    for (const r of failing) say(`  ${r.request || `Bring ${r.app} up to the current app rules`}`);
  }
  if (trustNote) say(trustNote);
  const { installed, stopped } = await settle(touched);
  let moved = {};
  if (!stopped) moved = await moveApps();
  else if (!appsRepo(repoDir) && appsInYolo(repoDir)) say('apps not moved: the host was not restarted. When it runs again, run `npm run move-apps`');
  return { state: 'updated', old, new: next, how: plan.action, carried, outside, touched, installed, failing: failing ?? null, notes, ...moved };
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a.startsWith('-') && a !== '--yes' && a !== '-y');
  const dirs = args.filter((a) => !a.startsWith('-'));
  if (unknown.length || dirs.length > 1) { console.error(`usage: node host/update.mjs [dir] [--yes]${unknown.length ? `; unknown ${unknown.join(' ')}` : ''}`); process.exit(2); }
  const yes = args.includes('--yes') || args.includes('-y');
  const confirm = async ({ next, apps }) => {
    if (yes) return true;
    const q = apps ? `${apps.length} app${apps.length > 1 ? 's' : ''} will need changes after this update, listed above. Go on?` : `Update this checkout to ${next}?`;
    if (!process.stdin.isTTY) { console.log(`${q} Not a terminal, so not answered: run it again with --yes to go on.`); return false; }
    const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
    try { return /^y(es)?$/i.test((await rl.question(`${q} [y/N] `)).trim()); } finally { rl.close(); }
  };
  update({ dir: dirs[0] ? path.resolve(dirs[0]) : process.cwd(), confirm })
    .then((r) => { if (r.state === 'refused') process.exitCode = 1; })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
