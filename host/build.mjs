#!/usr/bin/env node

import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { gitPath } from './gitpath.mjs';
import { fencePath, checkCwd, codexFenceArgs, testProfile, agentPath } from './fence.mjs';
import { AGENTS, AGENT_NAMES, DEFAULT_AGENT, EFFORTS, agentArgv, claudeFlags, claudeTooOld, configuredAgent, lostSession, newSession, sessionOf, currentModel, modelsRead } from './agents.mjs';
import { summarize, milestone, lastMessage, parseQuestion } from './buildlog.mjs';
import { deployFor, installPhone, kickstartHost, HOST_LABEL, REINSTALL_LABEL } from './deploy.mjs';
import { GRANT_AREAS, REBASE_TEXT, STOPPED, TAP_ONLY, askText, autoMerges, needsRebase, strictManifest, widened } from './launcher/model.js';
import { appendNoFollow, openAppend, openNoFollow, readNoFollow } from './nofollow.mjs';
import { AVAILABLE, REVIEW_TIMEOUT, checkLevel, hasReviewer, readLevel, reviewPrompt, runReviewer } from './review.mjs';
import { FILES_SHOWN } from './approvals.mjs';
import { summary } from './app-check.mjs';
import { readable, stripComments } from './comments.mjs';
import { buildBrief, readBrief, CORE_FILE } from './brief.mjs';
import { appsRepoRules, fromAppsRepo, repoRole } from './repos.mjs';
import { CONSENT_DUE, consented } from './consent.mjs';

const exec = promisify(execFile);

export const STATES = ['requested', 'building', 'asking', 'pending', 'needs-rebase', 'laptop-only', 'failed', 'merged', 'dropped'];
export const OPEN_STATES = ['requested', 'building', 'asking', 'pending', 'needs-rebase', 'laptop-only', 'failed'];
export const BY = ['launcher', 'solo', 'laptop'];
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG = 40;
const TEST_TIMEOUT = 10 * 60 * 1000;
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const RUN_TIMEOUT = 60 * 60 * 1000;
const NOTE_MAX = 2000;
const PHASE_WRITE = 15000;
const QUESTION_MAX = 500;
const OPTION_MAX = 80;
const OPTIONS_MAX = 4;
const GONE_CAP = 60 * 1000;
const ENV_KEEP = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'];
export const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false'];

export class BuildError extends Error {
  constructor(message, code = 'refused') {
    super(message);
    this.code = code;
  }
}

export function gitEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  if (env.PATH) env.PATH = gitPath(env.PATH);
  return { ...env, GIT_NO_REPLACE_OBJECTS: '1', ...extra };
}

function gitCall(at, args) {
  if (typeof at === 'string') return [[...GIT_SAFE, ...args], { cwd: at, env: gitEnv() }];
  const named = at.gitDir ? [`--git-dir=${at.gitDir}`, `--work-tree=${at.cwd}`] : [];
  const env = gitEnv({ ...(at.commonDir ? { GIT_COMMON_DIR: at.commonDir } : {}), ...(at.env || {}) });
  return [[...GIT_SAFE, ...named, ...args], { cwd: at.cwd, env }];
}

async function git(at, ...args) {
  const [argv, opts] = gitCall(at, args);
  try {
    const { stdout } = await exec('git', argv, { ...opts, maxBuffer: 16 * 1024 * 1024 });
    return stdout.trim();
  } catch (e) {
    const err = (e.stderr || e.stdout || e.message || '').toString().trim();
    throw new BuildError(`git ${args[0]}: ${err}`, 'git');
  }
}

async function gitOk(at, ...args) {
  const [argv, opts] = gitCall(at, args);
  try { await exec('git', argv, opts); return true; } catch { return false; }
}

async function conflictFiles(g) {
  try {
    const out = await g('diff', '--name-only', '--diff-filter=U');
    return out ? out.split('\n').filter(Boolean) : [];
  } catch (e) {
    if (e.code === 'tampered') throw e;
    return [];
  }
}

function gitSync(cwd, ...args) {
  return execFileSync('git', [...GIT_SAFE, ...args], { cwd, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export function resolveRepo(cwd = process.cwd()) {
  let out;
  try {
    out = gitSync(cwd, 'rev-parse', '--git-common-dir', '--show-toplevel', '--git-dir');
  } catch (e) {
    throw new BuildError(`not a git checkout: ${cwd}`, 'repo');
  }
  const [common, top, gitDir] = out.split('\n');
  const commonDir = real(path.resolve(cwd, common));
  const repoDir = path.dirname(commonDir);
  const toplevel = real(top);
  const linked = toplevel !== repoDir;
  if (!linked && real(path.resolve(cwd, gitDir)) !== commonDir) throw new BuildError(`git metadata was changed: ${gitDir} names common dir ${commonDir}`, 'tampered');
  return { repoDir, commonDir, top: toplevel, linked };
}

const commons = new Map();
export function checkWorktree(repoDir, worktree) {
  if (!commons.has(repoDir)) commons.set(repoDir, resolveRepo(repoDir).commonDir);
  const commonDir = commons.get(repoDir);
  const bad = (what) => { throw new BuildError(`worktree git metadata was changed: ${what}`, 'tampered'); };
  if (fs.existsSync(path.join(commonDir, 'commondir'))) bad(`${path.join(commonDir, 'commondir')} exists`);
  const read = (file) => { try { return readNoFollow(file).trim(); } catch (e) { return bad(`${file}: ${e.code || e.message}`); } };
  const kind = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
  const dotGit = path.join(worktree, '.git');
  if (!kind(dotGit)?.isFile()) bad(`${dotGit} is not a file`);
  const m = /^gitdir: (.+)$/.exec(read(dotGit));
  if (!m) bad(`${dotGit} names no gitdir`);
  const admin = path.resolve(worktree, m[1]);
  const root = path.join(commonDir, 'worktrees');
  if (!kind(root)?.isDirectory() || !kind(admin)?.isDirectory() || real(path.dirname(admin)) !== root) bad(`${dotGit} names ${admin}`);
  const common = real(path.resolve(admin, read(path.join(admin, 'commondir'))));
  if (common !== commonDir) bad(`${path.join(admin, 'commondir')} names ${common}`);
  const back = real(path.resolve(admin, read(path.join(admin, 'gitdir'))));
  if (back !== real(dotGit)) bad(`${path.join(admin, 'gitdir')} names ${back}`);
  if (kind(path.join(admin, 'config.worktree'))) bad(`${path.join(admin, 'config.worktree')} exists`);
  return { cwd: worktree, gitDir: real(admin), commonDir };
}

function worktreeGit(repoDir, worktree) {
  const g = async (...args) => git(checkWorktree(repoDir, worktree), ...args);
  g.ok = async (...args) => gitOk(checkWorktree(repoDir, worktree), ...args);
  return g;
}

async function refSha(repoDir, branch) {
  return git(repoDir, 'rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`).catch(() => {
    throw new BuildError(`no branch ${branch}`);
  });
}

export function worktrees(cwd = process.cwd()) {
  let out;
  try { out = gitSync(cwd, 'worktree', 'list', '--porcelain'); } catch { return []; }
  return [...out.matchAll(/^worktree (.+)$/gm)].map((m) => real(m[1]));
}

const stores = new Map();
export function storePath(repoDir) {
  if (!stores.has(repoDir)) stores.set(repoDir, path.join(resolveRepo(repoDir).commonDir, 'builds.jsonl'));
  return stores.get(repoDir);
}

function worktreesRoot(repoDir) {
  return path.join(path.dirname(repoDir), `${path.basename(repoDir)}-worktrees`);
}

export function slugify(text) {
  let s = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > MAX_SLUG) s = s.slice(0, MAX_SLUG).replace(/-+$/, '');
  return s;
}

export function readBuilds(repoDir) {
  const file = storePath(repoDir);
  let text = '';
  try { text = readNoFollow(file); } catch (e) {
    if (e.code === 'ENOENT') return new Map();
    throw new BuildError(`${file}: ${e.code || e.message}`, 'store');
  }
  const builds = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec && typeof rec.id === 'string') builds.set(rec.id, withDefaults(rec));
  }
  return builds;
}

function withDefaults(rec) {
  return {
    ...rec,
    app: rec.app ?? null,
    changes: Array.isArray(rec.changes) ? rec.changes : [],
    started: rec.started ?? null,
    built: rec.built ?? null,
    commit: rec.commit ?? null,
    restore: rec.restore ?? null,
    tested: rec.tested ?? null,
    testedOn: rec.testedOn ?? null,
    rebased: rec.rebased ?? null,
    asksAt: rec.asksAt ?? rec.tested ?? null,
    phases: rec.phases && typeof rec.phases === 'object' ? rec.phases : {},
    testSecs: rec.testSecs ?? null,
    rules: rec.rules ?? null,
    taken: Array.isArray(rec.taken) ? rec.taken : [],
    checks: Array.isArray(rec.checks) ? rec.checks : [],
  };
}

export function getBuild(repoDir, id) {
  const rec = readBuilds(repoDir).get(id);
  if (!rec) throw new BuildError(`no build ${id}`, 'unknown');
  return rec;
}

function append(repoDir, rec) {
  const file = storePath(repoDir);
  try { appendNoFollow(file, JSON.stringify(rec) + '\n'); } catch (e) { throw new BuildError(`${file}: ${e.code || e.message}`, 'store'); }
  return rec;
}

export function transition(repoDir, rec, patch) {
  return append(repoDir, { ...rec, ...patch, at: new Date().toISOString() });
}

function withPreview(rec) {
  return { ...rec, preview: (rec.apps || []).map((a) => `/preview/${rec.id}/a/${a}/`) };
}

export function openBuilds(repoDir) {
  return [...readBuilds(repoDir).values()].filter((r) => OPEN_STATES.includes(r.state)).map(withPreview);
}

export function historyBuilds(repoDir, { limit = 300 } = {}) {
  return [...readBuilds(repoDir).values()]
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
    .slice(0, Math.max(0, limit))
    .map(withPreview);
}

export function logPath(repoDir, id) {
  if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id)) throw new BuildError(`bad build id: ${id}`);
  return path.join(path.dirname(storePath(repoDir)), 'builds', `${id}.log`);
}

export const ATTACH_RE = /^[a-f0-9]{16}\.(jpg|png|heic|webp)$/;
export const ATTACH_MAX = 4;
export const ATTACH_AGE = 7 * 24 * 60 * 60 * 1000;

export function attachDir(repoDir, { create = false } = {}) {
  const dir = path.join(path.dirname(storePath(repoDir)), 'attach');
  const look = () => { try { return fs.lstatSync(dir); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
  let st = look();
  if (!st && create) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    st = look();
  }
  if (st && !st.isDirectory()) throw new BuildError(`${dir} is not a directory`);
  return dir;
}

export function saveAttach(repoDir, ext, buf, { id = `${crypto.randomBytes(8).toString('hex')}.${ext}` } = {}) {
  if (!ATTACH_RE.test(id)) throw new BuildError('bad attach');
  const file = path.join(attachDir(repoDir, { create: true }), id);
  const fd = openNoFollow(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try {
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
  } catch (e) {
    try { fs.unlinkSync(file); } catch {}
    throw e;
  } finally { fs.closeSync(fd); }
  return id;
}

export function attachFiles(repoDir, ids, { drop = false } = {}) {
  if (ids === undefined || ids === null) return [];
  if (!Array.isArray(ids) || ids.length > ATTACH_MAX || !ids.every((x) => typeof x === 'string' && ATTACH_RE.test(x))) throw new BuildError('bad attach');
  if (!ids.length) return [];
  let dir;
  try { dir = attachDir(repoDir); } catch { if (drop) return []; throw new BuildError('bad attach'); }
  const out = [];
  for (const id of new Set(ids)) {
    const file = path.join(dir, id);
    try {
      fs.closeSync(openNoFollow(file, fs.constants.O_RDONLY));
      out.push({ id, file });
    } catch { if (!drop) throw new BuildError('bad attach'); }
  }
  return out;
}

export function cleanAttach(repoDir, { maxAge = ATTACH_AGE, now = Date.now() } = {}) {
  let dir;
  try { dir = attachDir(repoDir); } catch { return []; }
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const removed = [];
  for (const n of names) {
    const file = path.join(dir, n);
    try {
      const st = fs.lstatSync(file);
      if (st.isDirectory() || now - st.mtimeMs < maxAge) continue;
      fs.unlinkSync(file);
      removed.push(n);
    } catch {}
  }
  return removed;
}

const attachLines = (files) => (files.length ? [...files.map((f) => `Attached file (read it): ${f}`), ''] : []);

async function touchedBetween(repoDir, base, head) {
  const out = await git(repoDir, 'diff', '--name-only', '--no-renames', '-z', base, head);
  const files = out.split('\0').filter(Boolean);
  const touched = [...new Set(files.map((f) => f.split('/')[0]))].sort();
  const apps = [...new Set(files.map((f) => /^apps\/([a-z0-9-]+)\//.exec(f)?.[1]).filter(Boolean))].sort();
  return { touched, apps, files };
}

const needsApproval = (repoDir, { touched, files }) => files.length > 0 && repoRole(repoDir).kind === 'yolo' && !autoMerges(touched, files);

export async function approvalScope(repoDir, id) {
  const rec = getBuild(repoDir, id);
  if (!['pending', 'needs-rebase', 'laptop-only'].includes(rec.state)) throw new BuildError(`build ${id} is ${rec.state}`);
  if (!rec.tested) throw new BuildError(`build ${id} has no tested head; run ready again`);
  const [head, mainHead] = await Promise.all([refSha(repoDir, rec.branch), refSha(repoDir, 'main')]);
  if (head !== rec.tested && head !== rec.rebased) throw new BuildError(`${rec.branch} moved since ready: ${head}`);
  const base = await git(repoDir, 'merge-base', mainHead, head);
  const scope = await touchedBetween(repoDir, base, head);
  if (!needsApproval(repoDir, scope)) return { needed: false };
  const lines = (await git(repoDir, 'diff', '--numstat', '--no-renames', '-z', base, head)).split('\0').filter(Boolean);
  const own = [];
  const rest = [];
  for (const l of lines) {
    const [add, del, ...name] = l.split('\t');
    const file = name.join('\t');
    (autoMerges([file.split('/')[0]], [file]) ? rest : own).push(add === '-' ? { path: file, add: 0, del: 0, binary: true } : { path: file, add: Number(add), del: Number(del) });
  }
  if (own.length > FILES_SHOWN) throw new BuildError(`Too many files to approve on the phone. On the Mac: node host/build.mjs merge ${id}`);
  const files = [...own, ...rest];
  return { needed: true, head, request: rec.request, files };
}

export const approvalText = (id) => `This changes yolo. Merge it on the phone with Face ID, or on the Mac: node host/build.mjs merge ${id}`;

function requireApproval(repoDir, id, scope, before, approval) {
  if (approval === undefined || !needsApproval(repoDir, scope)) return;
  if (!approval) throw new BuildError(approvalText(id), 'approval');
  if (approval.head !== before || scope.files.some((f) => !approval.files.includes(f))) throw new BuildError(`build ${id} changed after it was approved`);
}

const APP_PATH = /^apps\/([a-z0-9-]+)\//;

const ALLOWS_MAX = 20;
const ALLOW_LINE = /app-lint:\s*allow\b/;
async function blobText(repoDir, rev, file, { optional = false } = {}) {
  try { return await git(repoDir, 'show', `${rev}:${file}`); } catch (e) { if (optional) return ''; throw e; }
}
export async function allowLines(repoDir, base, head) {
  const mb = await git(repoDir, 'merge-base', base, head);
  const out = await git(repoDir, 'diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', '-a', `${base}...${head}`);
  const found = [];
  for (const file of out.split('\0').filter((f) => f.startsWith('apps/'))) {
    const was = new Map();
    for (const l of (await blobText(repoDir, mb, file, { optional: true })).split(/\r?\n/)) {
      const t = l.trim();
      if (ALLOW_LINE.test(t)) was.set(t, (was.get(t) || 0) + 1);
    }
    for (const l of (await blobText(repoDir, head, file)).split(/\r?\n/)) {
      const t = l.trim();
      if (!ALLOW_LINE.test(t)) continue;
      if (was.get(t)) { was.set(t, was.get(t) - 1); continue; }
      found.push({ file, text: t.slice(0, 200) });
      if (found.length >= ALLOWS_MAX) return found;
    }
  }
  return found;
}

const MANIFEST_PATH = /^apps\/([^/]+)\/manifest\.json$/i;
export async function grantAsks(repoDir, base, head) {
  const mb = await git(repoDir, 'merge-base', base, head);
  const out = await git(repoDir, 'diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', '-a', `${base}...${head}`);
  const asks = [];
  for (const file of out.split('\0')) {
    const app = MANIFEST_PATH.exec(file)?.[1];
    if (!app) continue;
    const before = await gitOk(repoDir, 'cat-file', '-e', `${mb}:${file}`) ? strictManifest(await blobText(repoDir, mb, file)) || {} : null;
    const after = strictManifest(await blobText(repoDir, head, file)) || { bridges: GRANT_AREAS };
    const w = widened(before, after);
    if (w) asks.push({ app, name: typeof after.name === 'string' && after.name ? after.name : app, ...w });
  }
  return asks.sort((a, b) => (a.app < b.app ? -1 : a.app > b.app ? 1 : 0));
}

export function testScope(files) {
  const apps = [...new Set(files.map((f) => APP_PATH.exec(f)?.[1]).filter(Boolean))].sort();
  return {
    apps,
    appOnly: files.length > 0 && files.every((f) => APP_PATH.test(f)),
    whole: files.some((f) => f.startsWith('apps/') && !APP_PATH.test(f)),
  };
}

const APP_CONTRACT = ['test/app-worlds.test.mjs', 'test/changelog.test.mjs', 'test/app-security.test.mjs', 'test/app-style.test.mjs', 'test/comments.test.mjs'];

export function appScripts(worktree, { apps }, yoloDir) {
  const live = apps.filter((a) => fs.existsSync(path.join(worktree, 'apps', a)));
  if (!live.length) return [];
  const own = live.filter((a) => fs.existsSync(path.join(worktree, 'apps', a, 'test'))).map((a) => `apps/${a}/test/*.test.mjs`);
  const paths = [...own, ...APP_CONTRACT.map((f) => path.join(yoloDir, f)).filter((f) => fs.existsSync(f))];
  return paths.length ? [`YOLO_APPS_DIR="$PWD/apps" YOLO_TEST_APPS="${live.join(' ')}" node --test --test-reporter=spec ${paths.map((p) => `"${p}"`).join(' ')}`] : [];
}

const outsideApps = (files) => files.filter((f) => !APP_PATH.test(f));

function requirePlace(repoDir, files) {
  const { kind, appsRepoDir } = repoRole(repoDir);
  if (kind === 'apps') {
    const out = outsideApps(files);
    if (out.length) throw new BuildError(`an app build changes only apps/<name>/, and this one changes ${out.slice(0, 5).join(', ')}`);
  } else if (appsRepoDir) {
    const apps = files.filter((f) => APP_PATH.test(f));
    if (apps.length) throw new BuildError(`apps are in ${appsRepoDir}, and this yolo build changes ${apps.slice(0, 5).join(', ')}`);
  }
}

async function rulesNow(repoDir) {
  const { kind, yoloDir } = repoRole(repoDir);
  if (kind !== 'apps') return null;
  try { return (await git(yoloDir, 'ls-tree', '--format=%(path) %(objectname)', 'HEAD', 'host', 'test', 'docs', 'scripts')).split('\n').join(' ') || null; } catch { return null; }
}

async function takenApps(repoDir, rec, base, apps) {
  if (repoRole(repoDir).kind !== 'apps') return [];
  const missing = async (rev, app) => !await gitOk(repoDir, 'cat-file', '-e', `${rev}:apps/${app}`);
  const taken = [];
  for (const app of apps) {
    if (!await missing(base, app)) continue;
    const holder = openBuilds(repoDir).find((b) => b.id !== rec.id && (b.apps || []).includes(app) && ['pending', 'needs-rebase', 'laptop-only'].includes(b.state));
    if (holder || !await missing('refs/heads/main', app)) taken.push({ app, by: holder ? holder.id : null });
  }
  return taken;
}

function refuseTaken(taken, scope) {
  if (!taken.length) return;
  const e = new BuildError(taken.map((t) => `apps/${t.app} is taken by ${t.by ? `build ${t.by}` : 'an app on main'}`).join('; '), 'taken');
  e.taken = taken.map((t) => t.app);
  e.scope = scope;
  throw e;
}

const FAILED_AT = /^test at (.+):\d+:\d+\n✖ (.+?)(?: \([\d.]+ms\))?$/gm;
export function failedChecks(output) {
  const text = String(output || '');
  const from = text.lastIndexOf('✖ failing tests:');
  if (from < 0) return [];
  const failed = [...text.slice(from).matchAll(FAILED_AT)];
  if (!failed.every(([, file]) => !file.startsWith('apps/') && APP_CONTRACT.some((f) => file.endsWith(`/${f}`)))) return [];
  return [...new Set(failed.map(([, , name]) => name.slice(0, 200)))].slice(0, 20);
}

export const checksText = (rec) => [
  `yolo's own checks failed on this app after you finished: ${rec.checks.map((c) => JSON.stringify(c)).join(', ')}.`,
  'Run `npm run test:build` to see what each one wants, change the app until all of it passes, and commit. Change nothing else.',
].join(' ');

export const takenText = (rec) => `The folder name ${rec.taken.map((a) => `apps/${a}`).join(', ')} went to another build while this one ran. Leave that app alone: rename this build's new app to a free folder name, change its display name if the two would read the same, and update every place that uses the folder name, its store names included.`;

export function testScripts(worktree, { apps, appOnly, whole = false }) {
  let scripts;
  try { scripts = JSON.parse(fs.readFileSync(path.join(worktree, 'package.json'), 'utf8')).scripts; } catch {}
  if (!scripts?.test) throw new BuildError('no test script in package.json');
  const platform = scripts['test:platform'];
  if (!platform || whole) return [scripts.test];
  const has = (rel) => fs.existsSync(path.join(worktree, rel));
  const run = (paths) => `node --test ${paths.map((p) => `"${p}"`).join(' ')}`;
  const own = apps.filter((a) => has(`apps/${a}/test`)).map((a) => `apps/${a}/test/*.test.mjs`);
  if (!appOnly) return own.length ? [platform, run(own)] : [platform];
  const live = apps.filter((a) => has(`apps/${a}`));
  if (!live.length) return [];
  const paths = [...own, ...APP_CONTRACT.filter(has)];
  return paths.length ? [`YOLO_TEST_APPS="${live.join(' ')}" ${run(paths)}`] : [];
}

export async function testBuild({ cwd = process.cwd(), say = console.log, spawn = spawnSync } = {}) {
  const top = gitSync(cwd, 'rev-parse', '--show-toplevel');
  const base = gitSync(top, 'merge-base', 'refs/heads/main', 'HEAD');
  const split = (s) => s.split('\0').filter(Boolean);
  const read = (...args) => execFileSync('git', [...GIT_SAFE, ...args], { cwd: top, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const files = [...new Set([...split(read('diff', '--name-only', '--no-renames', '-z', base)), ...split(read('ls-files', '-o', '--exclude-standard', '-z'))])];
  const scope = testScope(files);
  const { kind, yoloDir } = repoRole(resolveRepo(cwd).repoDir);
  if (kind === 'apps' && outsideApps(files).length) {
    say(`an app build changes only apps/<name>/, and this one changes ${outsideApps(files).slice(0, 5).join(', ')}`);
    return 1;
  }
  const scripts = !files.length ? [] : kind === 'apps' ? appScripts(top, scope, yoloDir) : testScripts(top, scope);
  if (!scripts.length) {
    say(!files.length ? 'nothing to test: no changes against main'
      : scope.appOnly && !scope.apps.some((a) => fs.existsSync(path.join(top, 'apps', a))) ? `nothing to test: ${scope.apps.join(', ')} removed, and nothing of an app is left to check`
        : 'nothing to test: the changed apps have no tests and this tree has no app checks');
    return 0;
  }
  for (const script of scripts) {
    say(`$ ${script}`);
    const r = spawn('/bin/sh', ['-c', script], { cwd: top, stdio: 'inherit', env: { ...process.env, PATH: gitPath(process.env.PATH) } });
    if (r.status !== 0) return r.status ?? 1;
  }
  return 0;
}

async function testedAsIs(repoDir, rec, { apps, appOnly }, files, head) {
  if (!appOnly || !rec.tested || await rulesNow(repoDir) !== rec.rules) return false;
  let moved;
  try { moved = (await git(repoDir, 'diff', '--name-only', '--no-renames', '-z', rec.tested, head)).split('\0').filter(Boolean); } catch { return false; }
  return moved.every((f) => {
    const app = APP_PATH.exec(f)?.[1];
    if (!app) return false;
    if (!apps.includes(app)) return true;
    return f.startsWith(`apps/${app}/changelog/`) && !files.includes(f);
  });
}

async function refuseLinks(repoDir, base, head) {
  const parts = (await git(repoDir, 'diff', '--raw', '--no-renames', '-z', base, head)).split('\0');
  const links = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i].replace(/^:/, '').split(' ')[1] === '120000') links.push(parts[i + 1]);
  }
  if (links.length) throw new BuildError(`branch adds a symlink: ${links.slice(0, 5).join(', ')}`);
}

const PATCH_MAX = 64 * 1024 * 1024;
const PATCH_FLAGS = ['--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];

function gitPipe(at, input, ...args) {
  const [argv, opts] = gitCall(at, args);
  return new Promise((resolve, reject) => {
    const refuse = (why) => reject(new BuildError(`git ${args[0]}: ${why}`, 'git'));
    let broken = null;
    const child = execFile('git', argv, { ...opts, encoding: 'buffer', maxBuffer: PATCH_MAX }, (e, stdout, stderr) => {
      if (e) refuse(String(stderr || '').trim() || e.message);
      else if (input !== null && (broken || !child.stdin.writableFinished)) refuse(broken?.message || 'exited before it read its input');
      else resolve(stdout);
    });
    child.stdin?.on('error', (e) => { broken = e; });
    if (input === null) child.stdin?.end();
    else child.stdin?.end(input);
  });
}

async function patches(repoDir, range) {
  const [list, log] = await Promise.all([git(repoDir, 'rev-list', '--parents', range), gitPipe(repoDir, null, 'log', '--reverse', '--topo-order', '-p', ...PATCH_FLAGS, '--format=commit %H', range)]);
  const commits = list.split('\n').filter(Boolean);
  const changing = [...log.toString('latin1').matchAll(/(?<![^\n])commit ([0-9a-f]+)\n\ndiff --git /g)].map((m) => m[1]);
  const read = async (how) => {
    const ids = String(await gitPipe(repoDir, log, 'patch-id', how)).split('\n').filter(Boolean).map((l) => l.split(' '));
    if (ids.map(([, commit]) => commit).join(' ') !== changing.join(' ')) throw new BuildError(`git patch-id: read ${ids.length} of ${changing.length} commits`, 'git');
    return ids.map(([id]) => id);
  };
  const [exact, spaceless] = await Promise.all([read('--verbatim'), read('--stable')]);
  return { count: commits.length, merges: commits.filter((l) => l.split(' ').length > 2).length, exact, spaceless, changing };
}

async function filePatches(repoDir, from, to) {
  const [{ files }, diff] = await Promise.all([touchedBetween(repoDir, from, to), gitPipe(repoDir, null, 'diff', ...PATCH_FLAGS, from, to)]);
  const parts = diff.toString('latin1').split(/(?<![^\n])(?=diff --git )/);
  return new Map(files.map((f, i) => [f, String(parts[i]).replace(/(?<![^\n])index [^\n]*\n/, '').replace(/(?<![^\n])@@ [^\n]*/g, '@@')]));
}

const BESIDE = "main changed lines next to this build's";

async function replayed(repoDir, { base, before, mainHead, was, upstream }) {
  const commits = (await git(repoDir, 'rev-list', '--reverse', '--topo-order', `${base}..${before}`)).split('\n').filter(Boolean);
  const trees = [];
  let tree = await git(repoDir, 'rev-parse', '--verify', '-q', `${mainHead}^{tree}`);
  for (const c of commits) {
    const at = was.changing.indexOf(c);
    if (at >= 0 && upstream.has(was.spaceless[at])) continue;
    const onto = await git(repoDir, '-c', 'user.name=yolo', '-c', 'user.email=yolo@localhost', 'commit-tree', tree, '-p', `${c}^`, '-m', 'replay');
    const next = await git(repoDir, 'merge-tree', '--write-tree', '--no-messages', onto, c);
    if (next === tree && at >= 0) continue;
    trees.push(tree = next);
  }
  return trees;
}

async function besideMain(repoDir, { base, before, mainHead, head, was, upstream }) {
  const [own, made] = await Promise.all([
    replayed(repoDir, { base, before, mainHead, was, upstream }).catch(() => null),
    git(repoDir, 'rev-list', '--reverse', '--topo-order', '--no-commit-header', '--format=%T', `${mainHead}..${head}`),
  ]);
  if (own?.join('\n') !== made) return null;
  const [tested, result] = await Promise.all([filePatches(repoDir, base, before), filePatches(repoDir, mainHead, head)]);
  const files = [...new Set([...tested.keys(), ...result.keys()])].filter((f) => tested.get(f) !== result.get(f)).sort();
  return files.length ? `${BESIDE} in ${files.join(', ')}` : BESIDE;
}

async function sameCommits(repoDir, before, mainHead, head) {
  const fail = () => { throw new BuildError('rebase result does not match the tested commits'); };
  const [descends, base] = await Promise.all([gitOk(repoDir, 'merge-base', '--is-ancestor', mainHead, head), git(repoDir, 'merge-base', before, mainHead)]);
  if (!descends) fail();
  const [was, now] = await Promise.all([patches(repoDir, `${base}..${before}`), patches(repoDir, `${mainHead}..${head}`)]);
  if (now.merges) fail();
  if (now.count === was.count && now.exact.join(' ') === was.exact.join(' ')) return;
  const upstream = new Set((await patches(repoDir, `${base}..${mainHead}`)).spaceless);
  const want = was.exact.filter((_, i) => !upstream.has(was.spaceless[i]));
  if (now.count === was.count - (was.exact.length - want.length) && now.exact.join(' ') === want.join(' ')) return;
  if (was.merges) throw new BuildError('this build has a merge commit');
  const note = await besideMain(repoDir, { base, before, mainHead, head, was, upstream });
  if (!note) fail();
  throw new BuildError(note, 'needs-rebase');
}

async function requireClean(at, what, { untracked = true } = {}) {
  const args = ['status', '--porcelain', ...(untracked ? [] : ['--untracked-files=no'])];
  const out = typeof at === 'function' ? await at(...args) : await git(at, ...args);
  if (out) throw new BuildError(`${what} has uncommitted changes`);
}

const STOPPED_OPS = [['rebase-merge', 'a rebase'], ['rebase-apply', 'a rebase'], ['MERGE_HEAD', 'a merge'], ['CHERRY_PICK_HEAD', 'a cherry-pick'], ['REVERT_HEAD', 'a revert'], ['sequencer', 'a cherry-pick or revert']];
async function requireNoStoppedOp(at, what) {
  const [paths, unmerged] = await Promise.all([
    git(at(), 'rev-parse', '--path-format=absolute', ...STOPPED_OPS.flatMap(([p]) => ['--git-path', p])),
    git(at(), 'ls-files', '-u', '-z'),
  ]);
  const here = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
  const op = paths.split('\n').findIndex(here);
  if (op >= 0) throw new BuildError(`${what} has ${STOPPED_OPS[op][1]} in progress`);
  const files = [...new Set(unmerged.split('\0').filter(Boolean).map((l) => l.slice(l.indexOf('\t') + 1)))];
  if (files.length) throw new BuildError(`${what} has unmerged files: ${files.slice(0, 5).join(', ')}`);
}

async function requireTree(at, commit, what, than, { untracked = false } = {}) {
  await requireNoStoppedOp(at, what);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-index-'));
  const fresh = () => {
    const a = at();
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
    return typeof a === 'string' ? { cwd: a, env } : { ...a, env: { ...(a.env || {}), ...env } };
  };
  try {
    const [status, listed] = await Promise.all([
      git(at(), 'status', '--porcelain', ...(untracked ? [] : ['--untracked-files=no'])),
      git(at(), 'ls-files', '-v', '-z'),
      git(fresh(), 'read-tree', commit),
    ]);
    if (status) throw new BuildError(`${what} has uncommitted changes`);
    const flagged = listed.split('\0').filter((l) => /^[a-zS] /.test(l));
    if (flagged.length) throw new BuildError(`${what} has entries git skips: ${flagged.slice(0, 5).map((l) => l.slice(2)).join(', ')}`);
    await gitOk(fresh(), 'update-index', '-q', '--really-refresh');
    const [same, others] = await Promise.all([
      gitOk(fresh(), 'diff-files', '--quiet'),
      untracked ? git(fresh(), 'ls-files', '-z', '--others', '--exclude-standard') : '',
    ]);
    if (!same) throw new BuildError(`${what} differs from ${than}`);
    const extra = others.split('\0').filter(Boolean);
    if (extra.length) throw new BuildError(`${what} has untracked files: ${extra.slice(0, 5).join(', ')}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function requireCleanMain(repoDir) {
  await requireTree(() => repoDir, 'HEAD', 'main checkout', 'main');
}

async function requireCleanWorktree(repoDir, rec, commit) {
  await requireTree(() => checkWorktree(repoDir, rec.worktree), commit, 'worktree', rec.branch, { untracked: true });
}

export async function requireOnMain(repoDir) {
  const ref = await git(repoDir, 'symbolic-ref', '-q', 'HEAD').catch(() => '');
  if (ref !== 'refs/heads/main') throw new BuildError(`main checkout is on ${ref.replace(/^refs\/heads\//, '') || 'a detached HEAD'}, not main`);
}

async function requireBranch(g, rec) {
  const current = await g('symbolic-ref', '-q', 'HEAD').catch((e) => { if (e.code === 'tampered') throw e; return ''; });
  if (current !== `refs/heads/${rec.branch}`) throw new BuildError(`worktree is on ${current.replace(/^refs\/heads\//, '') || 'a detached HEAD'}, not ${rec.branch}`);
}

async function failOnTamper(repoDir, rec, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e.code === 'tampered') transition(repoDir, getBuild(repoDir, rec.id), { state: 'failed', pid: null, agentPid: null, note: e.message.slice(0, NOTE_MAX) });
    throw e;
  }
}

export const trustPath = (home = os.homedir()) => process.env.YOLO_TRUST_FILE || path.join(home, '.config', 'yolo', 'trusted-main.json');

function readTrust(home) {
  let text;
  try { text = fs.readFileSync(trustPath(home), 'utf8'); } catch (e) {
    if (['ENOENT', 'EPERM', 'EACCES'].includes(e.code)) return {};
    throw e;
  }
  let map;
  try { map = JSON.parse(text); } catch (e) { throw new BuildError(`${trustPath(home)}: ${e.message}`); }
  return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
}

export function trustedMain(repoDir, home) {
  return readTrust(home)[repoDir] ?? null;
}

export function writeTrust(repoDir, sha, home) {
  const file = trustPath(home);
  const map = Object.fromEntries(Object.entries(readTrust(home)).filter(([dir]) => fs.existsSync(dir)));
  map[repoDir] = sha;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export const MERGE_LOCK_WAIT = 30 * 60 * 1000;
const LOCK_POLL = 250;
const LOCK_EMPTY_GRACE = 10 * 1000;
const LOCK_MAX_AGE = 60 * 60 * 1000;
export const mergeLockPath = (repoDir, home = os.homedir()) =>
  path.join(path.dirname(trustPath(home)), `merge-${crypto.createHash('sha256').update(repoDir).digest('hex').slice(0, 12)}.lock`);

function staleLock(file) {
  let text;
  let mtime;
  try { text = fs.readFileSync(file, 'utf8'); mtime = fs.statSync(file).mtimeMs; } catch { return false; }
  let pid = null;
  try { pid = JSON.parse(text).pid; } catch {}
  if (Number.isInteger(pid) && pid > 0) return !alive(pid) || Date.now() - mtime > LOCK_MAX_AGE;
  return Date.now() - mtime > LOCK_EMPTY_GRACE;
}

function clearStale(file) {
  const guard = `${file}.takeover`;
  try { fs.writeFileSync(guard, String(process.pid), { flag: 'wx', mode: 0o600 }); } catch {
    try { if (Date.now() - fs.statSync(guard).mtimeMs > LOCK_EMPTY_GRACE) fs.rmSync(guard, { force: true }); } catch {}
    return;
  }
  try { if (staleLock(file)) fs.rmSync(file, { force: true }); } finally { fs.rmSync(guard, { force: true }); }
}

export async function takeMergeLock(repoDir, home, { id, cap, check, paused }) {
  const file = mergeLockPath(repoDir, home);
  const body = JSON.stringify({ pid: process.pid, id, at: new Date().toISOString() });
  const end = Date.now() + cap;
  for (;;) {
    check();
    if (!paused?.()) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
        return () => {
          try { if (fs.readFileSync(file, 'utf8') === body) fs.rmSync(file, { force: true }); } catch {}
        };
      } catch (e) {
        if (['EPERM', 'EACCES'].includes(e.code)) return () => {};
        if (e.code !== 'EEXIST') throw new BuildError(`merge lock: ${e.message}`);
      }
      if (staleLock(file)) clearStale(file);
    }
    if (Date.now() >= end) throw new BuildError('another merge is still running', 'locked');
    await new Promise((r) => setTimeout(r, LOCK_POLL));
  }
}

export async function trustMain({ cwd = process.cwd(), home = os.homedir() } = {}) {
  const { repoDir } = resolveRepo(cwd);
  const sha = await refSha(repoDir, 'main');
  writeTrust(repoDir, sha, home);
  return sha;
}

let nestedSandbox = null;
function insideSandbox() {
  if (nestedSandbox === null) {
    try { execFileSync(SANDBOX_EXEC, ['-p', '(version 1)(allow default)', '/usr/bin/true'], { stdio: 'ignore' }); nestedSandbox = false; }
    catch (e) { nestedSandbox = e.status === 71; if (!nestedSandbox) throw new BuildError(`sandbox-exec unusable: ${e.message}`); }
  }
  return nestedSandbox;
}

const fenceRoots = (repoDir) => {
  const { yoloDir, appsRepoDir } = repoRole(repoDir);
  return { yoloRoot: yoloDir, appsRoot: appsRepoDir };
};

export function testCommand(repoDir, worktree, script) {
  if (insideSandbox()) return ['/bin/sh', ['-c', script]];
  let profile;
  try { profile = testProfile({ worktree, repoRoot: repoDir, commonDir: resolveRepo(repoDir).commonDir, ...fenceRoots(repoDir) }); }
  catch (e) { throw new BuildError(e.message); }
  return [SANDBOX_EXEC, ['-p', profile, '/bin/sh', '-c', script]];
}

export async function runTests(repoDir, worktree, scope) {
  const { kind, yoloDir } = repoRole(repoDir);
  const scripts = kind === 'apps' ? appScripts(worktree, scope, yoloDir) : testScripts(worktree, scope);
  const keep = ['HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG'];
  const env = Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  env.PATH = gitPath(`${path.dirname(process.execPath)}:${process.env.PATH || '/usr/bin:/bin'}`);
  Object.assign(env, npmEnv(checkWorktree(repoDir, worktree).gitDir));
  const commands = scripts.map((script) => testCommand(repoDir, worktree, script));
  const from = Date.now();
  try {
    for (const [cmd, argv] of commands) {
      await exec(cmd, argv, { cwd: worktree, env, maxBuffer: 16 * 1024 * 1024, timeout: TEST_TIMEOUT, killSignal: 'SIGKILL' });
    }
    return Math.round((Date.now() - from) / 1000);
  } catch (e) {
    const why = e.killed ? `tests ran past ${TEST_TIMEOUT / 60000} minutes in ${worktree}` : `tests failed in ${worktree}`;
    const others = e.killed ? [] : untouchedFailing(worktree, scope);
    const failed = new BuildError(testNote([why, ...others].join('\n'), `${e.stdout || ''}${e.stderr || ''}`), 'tests');
    if (kind === 'apps' && !e.killed) failed.checks = failedChecks(e.stdout);
    throw failed;
  }
}

export function testNote(why, output, max = NOTE_MAX) {
  const text = String(output || '').trim();
  const lines = text ? text.split('\n') : [];
  const failed = [...new Set(lines.filter((l) => /^\s*✖ /.test(l) && !/✖ failing tests:/.test(l)).map((l) => l.trim()))].slice(0, 20);
  const head = [why, ...failed].join('\n').slice(0, max);
  const rest = [];
  let room = max - head.length - 1;
  for (const l of lines.slice(-40).reverse()) {
    if (l.length + 1 > room) break;
    rest.unshift(l);
    room -= l.length + 1;
  }
  return rest.length ? `${head}\n${rest.join('\n')}` : head;
}

const UNTOUCHED_TIMEOUT = 20000;
export function untouchedFailing(worktree, scope, { timeout = UNTOUCHED_TIMEOUT } = {}) {
  if (scope.appOnly) return [];
  const args = [fileURLToPath(new URL('./app-check.mjs', import.meta.url)), '--json', '--apps', path.join(worktree, 'apps')];
  if (fs.existsSync(path.join(worktree, 'docs', 'DESIGN.md'))) args.push('--design', path.join(worktree, 'docs', 'DESIGN.md'));
  let found;
  try {
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], env: gitEnv() });
    found = JSON.parse(r.stdout);
  } catch { return []; }
  if (!Array.isArray(found)) return [];
  return found.filter((r) => !scope.apps.includes(r.app))
    .map((r) => `apps/${r.app} fails the app checks and this build did not change it: ${summary(r.problems)}`.slice(0, 300));
}

export function clearResidue(dir) {
  const empty = (d) => fs.readdirSync(d, { withFileTypes: true }).every((e) => e.isDirectory() && empty(path.join(d, e.name)));
  try {
    if (!fs.lstatSync(dir).isDirectory() || !empty(dir)) return false;
  } catch { return false; }
  fs.rmSync(dir, { recursive: true });
  return true;
}

async function ensureWorktree(repoDir, rec) {
  if (fs.existsSync(rec.worktree) && !clearResidue(rec.worktree)) return;
  await gitOk(repoDir, 'worktree', 'unlock', rec.worktree);
  await git(repoDir, 'worktree', 'prune');
  await git(repoDir, 'worktree', 'add', rec.worktree, rec.branch);
}

async function removeWorktree(repoDir, rec) {
  await git(repoDir, 'worktree', 'prune');
  const registered = worktrees(repoDir).includes(real(rec.worktree));
  if (registered && real(rec.worktree) !== repoDir) await git(repoDir, 'worktree', 'remove', '--force', '--force', rec.worktree);
  clearResidue(rec.worktree);
  if (await gitOk(repoDir, 'rev-parse', '--verify', '-q', `refs/heads/${rec.branch}`)) await git(repoDir, 'branch', '-D', rec.branch);
}

export async function start({ cwd = process.cwd(), request, app, by = 'laptop', session = null, restore = null } = {}) {
  request = String(request || '').trim();
  if (!request) throw new BuildError('start needs --request');
  if (!BY.includes(by)) throw new BuildError(`--by must be one of ${BY.join(', ')}`);
  const { repoDir, top, linked } = resolveRepo(cwd);
  const { kind, appsRepoDir } = repoRole(repoDir);
  if (app && kind === 'yolo' && appsRepoDir) throw new BuildError(`apps are in ${appsRepoDir}; start ${app} there`);
  const slug = app ? String(app) : slugify(request.split(/\s+/).slice(0, 4).join(' '));
  if (!SLUG_RE.test(slug)) throw new BuildError(`bad app slug: ${slug}`);
  const branch = `build/${slug}`;
  for (const r of openBuilds(repoDir)) {
    if (r.slug === slug) throw new BuildError(`build ${r.id} (${r.state}) already uses ${slug}`);
    if (app && (r.app === app || (r.apps || []).includes(app))) throw new BuildError(`build ${r.id} (${r.state}) already changes ${app}`);
    if (linked && r.worktree === top) throw new BuildError(`this worktree is already build ${r.id}`);
  }
  const branchExists = await gitOk(repoDir, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`);

  let worktree;
  if (linked) {
    const ref = await git(top, 'symbolic-ref', '-q', 'HEAD').catch(() => '');
    if (!ref.startsWith('refs/heads/')) throw new BuildError('worktree is on a detached HEAD');
    const current = ref.slice('refs/heads/'.length);
    if (current === 'main') throw new BuildError('worktree is on main; start from a session branch');
    if (current !== branch) {
      if (branchExists) throw new BuildError(`branch ${branch} exists`);
      await git(top, 'update-ref', `refs/heads/${branch}`, await git(top, 'rev-parse', 'HEAD'));
      await git(top, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
      await git(top, 'update-ref', '-d', `refs/heads/${current}`);
    }
    worktree = top;
  } else {
    if (branchExists) throw new BuildError(`branch ${branch} exists`);
    worktree = path.join(worktreesRoot(repoDir), `build-${slug}`);
    if (fs.existsSync(worktree) && !clearResidue(worktree)) throw new BuildError(`${worktree} exists`);
    fs.mkdirSync(path.dirname(worktree), { recursive: true });
    await git(repoDir, 'worktree', 'add', '-b', branch, worktree, await refSha(repoDir, 'main'));
  }
  const id = `${slug}-${crypto.randomBytes(2).toString('hex')}`;
  if (kind === 'yolo' && !appsRepoDir && repoRole(repoDir).appsRepoDir) {
    if (!linked) await removeWorktree(repoDir, { worktree, branch });
    throw new BuildError('the apps moved to their own repo just now; send it again');
  }
  return append(repoDir, {
    id, slug, app: app ? slug : null, request, state: 'requested', branch, worktree, session,
    touched: [], apps: [], changes: [], started: null, built: null, commit: null, restore, tested: null, asksAt: null, testedOn: null, rebased: null, phases: {}, testSecs: null, at: new Date().toISOString(), by, note: null,
  });
}

async function askedAtKept(repoDir, prev, head) {
  if (typeof prev !== 'string' || !/^[0-9a-f]{40,64}$/.test(prev) || prev === head) return head;
  try {
    await git(repoDir, 'cat-file', '-e', `${prev}^{commit}`);
    const changed = (await git(repoDir, 'diff', '--name-only', '--no-renames', '-z', prev, head, '--')).split('\0');
    return changed.some((p) => MANIFEST_PATH.test(p)) ? head : prev;
  } catch { return head; }
}

export async function ready({ cwd = process.cwd(), id, by, session } = {}) {
  const { repoDir } = resolveRepo(cwd);
  const rec = getBuild(repoDir, id);
  if (!OPEN_STATES.includes(rec.state)) throw new BuildError(`build ${id} is ${rec.state}`);
  if (!fs.existsSync(rec.worktree)) throw new BuildError(`worktree missing: ${rec.worktree}`);
  return failOnTamper(repoDir, rec, async () => {
    const g = worktreeGit(repoDir, rec.worktree);
    await requireNoStoppedOp(() => checkWorktree(repoDir, rec.worktree), 'worktree');
    await requireBranch(g, rec);
    const head = await refSha(repoDir, rec.branch);
    await requireCleanWorktree(repoDir, rec, head);
    const testedOn = await refSha(repoDir, 'main');
    const base = await git(repoDir, 'merge-base', testedOn, head);
    if (base === head) throw new BuildError(`no commits on ${rec.branch}`);
    await refuseLinks(repoDir, base, head);
    const { touched, apps, files } = await touchedBetween(repoDir, base, head);
    requirePlace(repoDir, files);
    refuseTaken(await takenApps(repoDir, rec, base, apps), { touched, apps });
    const rules = await rulesNow(repoDir);
    const allows = await allowLines(repoDir, base, head);
    const asks = await grantAsks(repoDir, base, head);
    let testSecs;
    try { testSecs = await runTests(repoDir, rec.worktree, testScope(files)); } catch (e) {
      if (e instanceof BuildError) e.scope = { touched, apps };
      throw e;
    }
    if (await refSha(repoDir, rec.branch) !== head) throw new BuildError(`${rec.branch} moved during the tests`);
    const asksAt = await askedAtKept(repoDir, rec.asksAt, head);
    refuseTaken(await takenApps(repoDir, rec, base, apps), { touched, apps });
    const now = getBuild(repoDir, id);
    if (now.state !== rec.state || now.started !== rec.started) throw new BuildError(`build ${id} changed while its tests ran (${now.state})`);
    return transition(repoDir, now, {
      state: 'pending', touched, apps, allows, asks, tapOnly: files.filter((f) => TAP_ONLY.includes(f)), by: by || rec.by, session: session || rec.session, pid: null, note: null,
      built: new Date().toISOString(), tested: head, asksAt, testedOn, rebased: null, testSecs, rules, taken: [], checks: [],
    });
  });
}

export function agentBrief(repoDir, home) {
  const { kind, yoloDir } = repoRole(repoDir);
  const brief = buildBrief({ repoDir: yoloDir, home });
  if (kind !== 'apps') return brief;
  return { ...brief, text: `${appsRepoRules(yoloDir)}\n\n${fromAppsRepo(brief.text, yoloDir)}` };
}

const inRepo = (repoDir, prompt) => {
  const { kind, yoloDir } = repoRole(repoDir);
  return kind === 'apps' ? fromAppsRepo(prompt, yoloDir) : prompt;
};

export function composePrompt(rec, { ask = false, attach = [], repoDir, home, brief } = {}) {
  if (!brief) {
    if (!repoDir) throw new BuildError('composePrompt needs the main checkout');
    brief = agentBrief(repoDir, home);
  }
  const asking = ask
    ? 'If the request leaves a choice only the owner can make, ask once: end your turn with a final message that is one line `QUESTION: <question>` and then up to four lines `OPTION: <choice>`, nothing else. The answer arrives as your next message. Ask only when a wrong guess would waste the build.'
    : 'Do not ask the owner questions. Decide, and say what you decided in the changelog.';
  return [
    rec.request,
    '',
    ...attachLines(attach),
    `This is yolo build ${rec.id} on branch ${rec.branch}, already started; do not run build.mjs start.`,
    asking,
    '',
    brief.text,
  ].join('\n');
}

const npmEnv = (gitDir) => ({ npm_config_cache: path.join(gitDir, 'npm'), npm_config_update_notifier: 'false' });

export function runEnv(repoDir, worktree) {
  return { ...childEnv(), ...npmEnv(checkWorktree(repoDir, worktree).gitDir) };
}

export function childEnv() {
  const env = {};
  for (const k of ENV_KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
  const local = path.join(os.homedir(), '.local', 'bin');
  const dirs = [path.dirname(process.execPath), ...(env.PATH || '/usr/bin:/bin').split(':')];
  if (!dirs.includes(local)) dirs.push(local);
  env.PATH = [...new Set(dirs)].join(':');
  env.NODE_USE_ENV_PROXY = '1';
  return env;
}

function openLog(commonDir, name) {
  const dir = path.join(commonDir, 'builds');
  const file = path.join(dir, name);
  try {
    fs.mkdirSync(dir, { recursive: true });
    return openAppend(file);
  } catch (e) {
    throw new BuildError(`run log ${file}: ${e.code || e.message}`);
  }
}

const tail = (text, n = 20) => text.trim().split('\n').slice(-n).join('\n').slice(-NOTE_MAX);

const RUNNER = fileURLToPath(new URL('./runner.mjs', import.meta.url));
const WAIT_POLL = 250;
const SAMPLE_EVERY = 5000;
const PID_GRACE = 30000;

export function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export async function runChild({ repoDir, commonDir, id, args, argv: whole = null, by, claude, timeout = RUN_TIMEOUT, settings, resumes = false, fresh = null, watch = null, sample = SAMPLE_EVERY, review = null }) {
  let rec = getBuild(repoDir, id);
  if (rec.state !== 'building' || rec.pid) return rec;
  rec = transition(repoDir, rec, { pid: process.pid });
  const log = openLog(commonDir, `${rec.id}.log`);
  const first = whole || [...args, ...claudeFlags(settings)];
  const fail = (note, patch = {}) => {
    const current = getBuild(repoDir, rec.id);
    if (current.started !== rec.started || current.state !== 'building') return current;
    return transition(repoDir, current, { state: 'failed', by, pid: null, agentPid: null, note: note.slice(0, NOTE_MAX), ...patch });
  };
  const attempt = async (argv, resumes, again) => {
    fs.writeSync(log, `\n--- ${new Date().toISOString()} ${claude} ${argv.join(' ')}\n`);
    let child;
    try {
      child = spawn(claude, argv, { cwd: rec.worktree, env: runEnv(repoDir, rec.worktree), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      fs.closeSync(log);
      return fail(`spawn ${claude}: ${e.message}`, resumes ? {} : { session: null });
    }
    let sampler = null;
    if (watch) {
      const take = () => { try { watch.sample(); } catch {} };
      child.on('exit', take);
      child.stdout?.on('close', take);
      sampler = setInterval(take, Number.isInteger(sample) && sample >= 10 ? sample : SAMPLE_EVERY);
      sampler.unref();
    }
    transition(repoDir, getBuild(repoDir, rec.id), { agentPid: child.pid || null });
    return new Promise((resolve) => {
      let out = '';
      let err = '';
      let settled = false;
      const logWrite = (c) => { if (!settled) fs.writeSync(log, c); };
      let line = '';
      let wrote = 0;
      let named = null;
      const stamps = {};
      const mark = (chunk) => {
        line += chunk;
        const lines = line.split('\n');
        line = lines.pop();
        let fresh = false;
        let changed = false;
        for (const l of lines) {
          const tooOld = claudeTooOld(l);
          if (tooOld) {
            child.kill('SIGKILL');
            settle(() => resolve(fail(tooOld)));
            return;
          }
          if (!rec.session && !named && l.trim()) {
            named = sessionOf(l, null);
            if (named) { fresh = true; changed = true; }
          }
          const m = l.trim() ? milestone(l) : null;
          if (!m || (m === 'testing' && review)) continue;
          fresh = fresh || !stamps[m];
          stamps[m] = new Date().toISOString();
          changed = true;
        }
        if (!changed || (!fresh && Date.now() - wrote < PHASE_WRITE)) return;
        const current = getBuild(repoDir, rec.id);
        if (current.state !== 'building' || current.started !== rec.started) return;
        wrote = Date.now();
        transition(repoDir, current, { phases: { ...current.phases, ...stamps }, ...(named && !current.session ? { session: named } : {}) });
      };
      const marked = (c) => { try { mark(String(c)); } catch {} };
      child.stdout.on('data', (c) => { out += c; logWrite(c); marked(c); });
      child.stderr.on('data', (c) => { err += c; logWrite(c); });
      const settle = async (fn, keep = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!keep) fs.closeSync(log);
        const close = () => {
          clearInterval(sampler);
          if (!keep && /^agent-settings-[a-z0-9-]+\.json$/.test(path.basename(settings || ''))) { try { fs.rmSync(settings, { force: true }); } catch {} }
        };
        if (!review) close();
        try {
          await fn();
        } catch (e) {
          try { resolve(fail(`run: ${e.stack || e}`)); } catch { resolve({ ...rec, state: 'failed', note: String(e) }); }
        } finally { if (review) close(); }
      };
      const killed = () => resolve(fail(`agent killed after ${Math.round(timeout / 60000)} minutes`));
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        setTimeout(() => settle(killed), 2000);
      }, timeout);
      child.on('error', (e) => settle(() => resolve(fail(`spawn ${claude}: ${e.message}`, resumes ? {} : { session: null }))));
      child.on('close', (code, signal) => {
        if (resumes && again && !signal && code !== 0 && lostSession(err, out)) {
          return settle(async () => {
            const current = getBuild(repoDir, rec.id);
            if (current.started !== rec.started || current.state !== 'building') return resolve(current);
            rec = transition(repoDir, current, { session: again.session, agentPid: null, ...(again.brief ? { brief: again.brief } : {}) });
            resolve(await attempt(again.argv, false, null));
          }, true);
        }
        return settle(async () => {
          marked('\n');
          const session = sessionOf(out, rec.session);
          const current = getBuild(repoDir, rec.id);
          if (current.started !== rec.started || current.state !== 'building') return resolve(current);
          if (session !== current.session) transition(repoDir, current, { session, agentPid: null });
          if (signal) return killed();
          if (code !== 0) return resolve(fail(`agent exited ${code}\n${[tail(err), tail(summarize(out, { limit: 12 }).lines.map((l) => l.text).join('\n'))].filter(Boolean).join('\n')}`));
          const asked = question(parseQuestion(lastMessage(out)));
          if (asked && current.ask === true) return resolve(transition(repoDir, getBuild(repoDir, rec.id), { state: 'asking', by, pid: null, agentPid: null, question: asked }));
          const unasked = asked ? `the agent asked: ${asked.q}; ask is off` : null;
          if (review) {
            const sweep = watch ? () => endOthers(process.pid, { remembered: watch.strays() }) : null;
            const after = await reviewBuild({ repoDir, commonDir, rec, review, bin: claude, sweep });
            if (after.started !== rec.started || after.state !== 'building') return resolve(after);
          }
          try {
            const made = await ready({ cwd: repoDir, id: rec.id, by, session });
            resolve(unasked && made.state === 'pending' ? transition(repoDir, made, { note: unasked.slice(0, NOTE_MAX) }) : made);
          } catch (e) {
            const why = e instanceof BuildError ? e.message : e.stack || String(e);
            const scope = { ...(e?.scope ? { touched: e.scope.touched, apps: e.scope.apps } : {}), ...(e?.taken ? { taken: e.taken } : {}), ...(e?.checks ? { checks: e.checks } : {}) };
            resolve(fail(unasked ? `${why.slice(0, NOTE_MAX - unasked.length - 1)}\n${unasked}` : why, scope));
          }
        });
      });
    });
  };
  return attempt(first, resumes, fresh && Array.isArray(fresh.argv) && fresh.session ? fresh : null);
}

const REVIEW_COMMITS_MAX = 20;
const INSTRUCTION_FILE = /(^|\/)(AGENTS(\.override)?\.md|CLAUDE(\.local)?\.md)$|^\.(claude|codex)\/|^docs\/BUILD-BRIEF\.md$/;
const FLAG_CHUNK = 100;

async function reviewBuild({ repoDir, commonDir, rec, review, bin, sweep = null }) {
  const tidy = () => { try { if (sweep) sweep(); } catch {} };
  const mine = (r) => r.started === rec.started && r.state === 'building';
  const read = () => { try { return getBuild(repoDir, rec.id); } catch { return { ...rec, state: 'failed' }; } };
  const write = (patch) => {
    const cur = read();
    if (!mine(cur)) return cur;
    try { return transition(repoDir, cur, { ...patch, review: { ...(cur.review || {}), ...(patch.review || {}) } }); } catch { return cur; }
  };
  const g = worktreeGit(repoDir, rec.worktree);
  const now = () => new Date().toISOString();
  const end = (state, note, extra = {}) => {
    const cur = read();
    return write({ agentPid: null, phases: { ...(cur.phases || {}), testing: now() }, review: { state, note: note ? String(note).slice(0, NOTE_MAX) : null, ended: now(), ...extra } });
  };
  let before;
  try {
    before = await refSha(repoDir, rec.branch);
    await requireBranch(g, rec);
    if (await g('status', '--porcelain')) return end('skipped', 'the build left uncommitted changes');
    const changed = (await git(repoDir, 'diff', '--name-only', '--no-renames', '-z', `refs/heads/main...${before}`)).split('\0').filter((f) => INSTRUCTION_FILE.test(f));
    if (changed.length) return end('failed', `not reviewed: the build changed agent instructions (${changed.slice(0, 3).join(', ')})`);
  } catch (e) {
    return end('skipped', e.message || e);
  }
  let cur = read();
  cur = write({ phases: { ...(cur.phases || {}), reviewing: now() }, review: { state: 'running', started: now(), ended: null, commits: [], note: null } });
  if (!mine(cur)) return cur;
  tidy();
  let log = null;
  let result;
  try {
    log = openLog(commonDir, `${rec.id}.log`);
    fs.writeSync(log, `\n--- ${now()} review (${review.level}) ${bin} ${review.argv.map((a) => (a.includes('\n') ? '<review prompt>' : a)).join(' ')}\n`);
    result = await runReviewer({
      bin, argv: review.argv, cwd: rec.worktree, env: runEnv(repoDir, rec.worktree), timeout: review.timeout || REVIEW_TIMEOUT,
      write: (c) => fs.writeSync(log, c),
      onSpawn: (pid) => write({ agentPid: pid }),
    });
  } catch (e) {
    result = { ok: false, reason: e.message || String(e) };
  } finally {
    if (log !== null) { try { fs.closeSync(log); } catch {} }
  }
  tidy();
  if (!mine(read())) return read();
  let reason = result.ok ? null : `review ${result.reason}`;
  let commits = [];
  if (!reason) {
    try {
      await requireNoStoppedOp(() => checkWorktree(repoDir, rec.worktree), 'worktree');
      await requireBranch(g, rec);
      const after = await refSha(repoDir, rec.branch);
      if (!(await gitOk(repoDir, 'merge-base', '--is-ancestor', before, after))) throw new BuildError('the reviewer rewrote the build\'s commits');
      await requireCleanWorktree(repoDir, rec, after);
      const out = after === before ? '' : await git(repoDir, 'rev-list', '--reverse', `${before}..${after}`);
      commits = out ? out.split('\n').slice(0, REVIEW_COMMITS_MAX) : [];
    } catch (e) {
      reason = `review failed: ${e.message || e}`;
    }
  }
  if (!reason) return end('done', null, { commits });
  try {
    await g.ok('rebase', '--abort');
    await g.ok('merge', '--abort');
    await g('symbolic-ref', 'HEAD', `refs/heads/${rec.branch}`);
    const flagged = (await g('ls-files', '-v', '-z')).split('\0').filter((l) => /^[a-zS] /.test(l)).map((l) => l.slice(2));
    for (let i = 0; i < flagged.length; i += FLAG_CHUNK) {
      for (const flag of ['--no-skip-worktree', '--no-assume-unchanged']) await g('update-index', flag, '--', ...flagged.slice(i, i + FLAG_CHUNK));
    }
    await g('reset', '-q', '--hard', before);
    await g('clean', '-q', '-fd');
    await requireCleanWorktree(repoDir, rec, before);
  } catch (e) {
    reason = `${reason}; the worktree was not put back: ${e.message || e}`;
  }
  return end('failed', reason);
}

export function failBuild(repoDir, id, note) {
  const rec = getBuild(repoDir, id);
  if (rec.state !== 'building') return rec;
  return transition(repoDir, rec, { state: 'failed', pid: null, agentPid: null, note: String(note).slice(0, NOTE_MAX) });
}

const runnerFile = (id, home = os.homedir()) => path.join(home, '.config', 'yolo', 'runners', id);

export function bootedAt() {
  try { return Date.now() - os.uptime() * 1000; } catch { return 0; }
}

function runnerPid(id, home) {
  const file = runnerFile(id, home);
  let pid;
  try {
    if (fs.statSync(file).mtimeMs < bootedAt()) return null;
    pid = Number(fs.readFileSync(file, 'utf8').trim());
  } catch { return null; }
  return Number.isInteger(pid) && pid > 1 ? pid : null;
}

const groupAlive = (pid) => { try { process.kill(-pid, 0); return true; } catch { return false; } };

const PS_TIMEOUT = 3000;
const psTable = () => execFileSync('ps', ['-axo', 'pid=,ppid=,pgid=,lstart=,command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: PS_TIMEOUT, maxBuffer: 16 * 1024 * 1024 });

function readTable(list = psTable) {
  let text;
  try { text = String(list()); } catch { return null; }
  const rows = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)(?:\s+(.*?))?)?\s*$/.exec(line);
    if (!m) continue;
    const row = { pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]) };
    if (m[4]) row.start = m[4];
    if (m[5]) row.command = m[5];
    rows.push(row);
  }
  return rows;
}

function below(pid, rows, roots = []) {
  const children = new Map();
  for (const r of rows) {
    if (!children.has(r.ppid)) children.set(r.ppid, []);
    children.get(r.ppid).push(r);
  }
  const seen = new Set([pid]);
  const queue = [pid, ...roots].filter((p) => p > 1);
  const out = [];
  const take = (r) => {
    seen.add(r.pid);
    if (r.pid <= 1) return;
    out.push(r.start ? { pid: r.pid, pgid: r.pgid, start: r.start } : { pid: r.pid, pgid: r.pgid });
    queue.push(r.pid);
  };
  for (const r of rows) if (r.pgid === pid && !seen.has(r.pid)) take(r);
  while (queue.length) {
    for (const c of children.get(queue.shift()) || []) if (!seen.has(c.pid)) take(c);
  }
  return out;
}

export function descendants(pid, { list } = {}) {
  return below(pid, readTable(list) || []);
}

export function strayWatch(root, { list } = {}) {
  const seen = new Map();
  return {
    sample() {
      try {
        const rows = readTable(list);
        if (!rows) return;
        const now = new Map(rows.map((r) => [r.pid, r]));
        const roots = [...seen.values()].filter((s) => now.get(s.pid)?.start === s.start).map((s) => s.pid);
        for (const p of below(root, rows, roots)) {
          if (p.pgid === root || p.pid <= 1 || p.pid === root || !p.start) continue;
          seen.set(p.pid, { pid: p.pid, pgid: p.pgid, start: p.start });
        }
      } catch {}
    },
    strays: () => [...seen.values()],
  };
}

export function strayTargets(remembered, rows, { self = process.pid } = {}) {
  const now = new Map((rows || []).map((r) => [r.pid, r]));
  const out = [];
  for (const s of remembered || []) {
    if (!Number.isInteger(s?.pid) || s.pid <= 1 || s.pid === self || !s.start) continue;
    const row = now.get(s.pid);
    if (!row || !row.start || row.start !== s.start) continue;
    const target = row.pgid === s.pid ? -s.pid : s.pid;
    if (!out.includes(target)) out.push(target);
  }
  return out;
}

function isRunner(pid, rows) {
  const row = rows.find((r) => r.pid === pid);
  if (row) return /runner\.mjs/.test(row.command || '');
  return rows.some((r) => r.pgid === pid);
}

export function endRun(pid, { list, kill = (p, s) => process.kill(p, s), self = false, remembered = [] } = {}) {
  if (!Number.isInteger(pid) || pid <= 1) return [];
  if (self !== (pid === process.pid)) return [];
  const rows = readTable(list) || [];
  const targets = self ? strayTargets(remembered, rows, { self: pid }) : [];
  const walk = self || isRunner(pid, rows);
  const strays = walk
    ? below(pid, rows, targets.map(Math.abs)).filter((p) => p.pgid !== pid && p.pid > 1 && p.pid !== process.pid).map((p) => p.pid)
    : [];
  for (const t of targets) {
    if (t === -pid || Math.abs(t) === process.pid || strays.some((s) => Math.abs(s) === Math.abs(t))) continue;
    strays.push(t);
  }
  const group = () => { try { kill(-pid, 'SIGKILL'); } catch {} };
  if (!self) group();
  for (const p of strays) { try { kill(p, 'SIGKILL'); } catch {} }
  if (self) group();
  return strays;
}

export function endOthers(pid, { list, kill = (p, s) => process.kill(p, s), remembered = [] } = {}) {
  if (!Number.isInteger(pid) || pid <= 1) return [];
  const rows = readTable(list);
  if (!rows || rows.find((r) => r.pid === pid)?.pgid !== pid) return [];
  const targets = strayTargets(remembered, rows, { self: pid });
  const out = below(pid, rows, targets.map(Math.abs)).map((p) => p.pid).filter((p) => p !== pid && p !== process.pid && p > 1);
  for (const t of targets) if (!out.includes(Math.abs(t))) out.push(t);
  for (const p of out) { try { kill(p, 'SIGKILL'); } catch {} }
  return out;
}

function forgetRunner(id, pid, home) {
  try { if (runnerPid(id, home) === pid) fs.unlinkSync(runnerFile(id, home)); } catch {}
}

export function runGroup(id, { home } = {}) {
  const pid = runnerPid(id, home);
  return pid && groupAlive(pid) ? pid : null;
}

export function stopRun(repoDir, id, note = 'stopped', { home, list } = {}) {
  const rec = getBuild(repoDir, id);
  const pid = runnerPid(rec.id, home);
  if (pid) {
    if (groupAlive(pid)) endRun(pid, { list });
    forgetRunner(rec.id, pid, home);
  }
  return failBuild(repoDir, id, note);
}

export async function waitGone(repoDir, id, { cap = GONE_CAP, poll = 250, home, list } = {}) {
  const pid = runnerPid(id, home);
  if (!pid) return true;
  const end = Date.now() + cap;
  let exited = true;
  while (alive(pid) && groupAlive(pid)) {
    if (Date.now() >= end) { exited = false; break; }
    await new Promise((r) => setTimeout(r, poll));
  }
  if (groupAlive(pid)) {
    endRun(pid, { list });
    for (let i = 0; i < 20 && groupAlive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  }
  forgetRunner(id, pid, home);
  return exited;
}

function checkEffort(effort) {
  if (effort != null && !EFFORTS.includes(effort)) throw new BuildError(`--effort must be one of ${EFFORTS.join(', ')}`);
}

export function question(parsed) {
  if (!parsed) return null;
  const fit = (t, max) => {
    const s = String(t ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
  };
  const q = fit(parsed.q, QUESTION_MAX);
  if (!q) return null;
  const options = (Array.isArray(parsed.options) ? parsed.options : []).map((o) => fit(o, OPTION_MAX)).filter(Boolean).slice(0, OPTIONS_MAX);
  return { q, options, at: new Date().toISOString() };
}

export function waitDone(repoDir, id, { poll = WAIT_POLL, grace = PID_GRACE } = {}) {
  return new Promise((resolve) => {
    const since = Date.now();
    const tick = () => {
      let rec;
      try { rec = getBuild(repoDir, id); } catch (e) { return resolve({ id, state: 'failed', note: e.message }); }
      if (rec.state !== 'building') return resolve(rec);
      const dead = rec.pid ? !alive(rec.pid) : Date.now() - since > grace;
      if (!dead) return setTimeout(tick, poll);
      setTimeout(() => {
        try {
          const again = getBuild(repoDir, id);
          if (again.state !== 'building') return resolve(again);
          resolve(transition(repoDir, again, { state: 'failed', pid: null, agentPid: null, note: 'the runner died' }));
        } catch (e) { resolve({ id, state: 'failed', note: e.message }); }
      }, poll);
    };
    tick();
  });
}

function requireConsent(home) {
  if (!consented({ home })) throw new BuildError(CONSENT_DUE);
}

async function runAgent({ repoDir, commonDir, rec, agent, prompt, model, effort, by, bin, timeout, home = os.homedir(), resumes = false, freshPrompt = null, freshBrief = null, patch = {}, sample, sampleMark, review = null, reviewTimeout }) {
  requireConsent(home);
  if (agent === 'codex' && model) await modelsRead();
  model = currentModel(agent, model);
  await ensureWorktree(repoDir, rec);
  await failOnTamper(repoDir, rec, () => requireBranch(worktreeGit(repoDir, rec.worktree), rec));
  if (!trustedMain(repoDir, home)) { try { writeTrust(repoDir, await refSha(repoDir, 'main'), home); } catch {} }
  const env = childEnv();
  const roots = fenceRoots(repoDir);
  prompt = inRepo(repoDir, prompt);
  if (freshPrompt) freshPrompt = inRepo(repoDir, freshPrompt);
  const fence = { ...roots, home, repoRoot: repoDir, commonDir, worktree: rec.worktree, agent: 'claude', agentBin: agent === 'claude' ? bin : 'claude', env };
  let settings;
  let argv;
  let fresh = null;
  let reviewer = null;
  try {
    settings = fencePath({ ...fence, id: rec.id });
    checkCwd(rec.worktree, fence);
    let codex = [];
    if (agent === 'codex') {
      const { gitDir } = checkWorktree(repoDir, rec.worktree);
      codex = codexFenceArgs({ ...roots, cwd: rec.worktree, gitDir, commonDir, home, repoRoot: repoDir, env, agentBin: bin });
    }
    argv = agentArgv(agent, { prompt, session: rec.session, resume: resumes, model, effort, settings, fence: codex });
    if (resumes && freshPrompt && agent === 'claude') {
      const session = newSession(agent);
      fresh = { session, argv: agentArgv(agent, { prompt: freshPrompt, session, model, effort, settings }), ...(freshBrief ? { brief: freshBrief } : {}) };
    }
    if (review && hasReviewer(review.level)) {
      const asked = { ...rec, changes: patch.changes || rec.changes };
      reviewer = {
        level: review.level,
        argv: agentArgv(agent, { prompt: inRepo(repoDir, reviewPrompt(asked, reviewRules(repoDir, home))), session: newSession(agent), model, effort, settings, fence: codex, docs: false }),
        ...(reviewTimeout ? { timeout: reviewTimeout } : {}),
      };
    }
  } catch (e) { throw new BuildError(e.message); }
  let cmd = bin;
  if (agent === 'codex') {
    const hit = agentPath(bin, env);
    if (hit) { try { cmd = fs.realpathSync(hit); } catch {} }
  }
  const pidFile = runnerFile(rec.id, home);
  try { fs.mkdirSync(path.dirname(pidFile), { recursive: true, mode: 0o700 }); } catch (e) { throw new BuildError(`runners: ${e.message}`); }
  const build = transition(repoDir, rec, {
    state: 'building', agent, by, pid: null, agentPid: null, note: null, started: new Date().toISOString(), built: null, tested: null, testedOn: null, rebased: null, phases: {},
    model: model || null, effort: effort || null, question: null, taken: [], checks: [], ...patch,
    ...(review ? { review: { level: review.level, by: review.by, state: null, started: null, ended: null, commits: [], note: null } } : {}),
  });
  const job = JSON.stringify({ repoDir, commonDir, id: rec.id, argv, by, claude: cmd, timeout, settings, resumes, ...(fresh ? { fresh } : {}), pidFile, leads: true, ...(sample ? { sample } : {}), ...(sampleMark ? { sampleMark } : {}), ...(reviewer ? { review: reviewer } : {}) });
  let log = null;
  let child;
  try {
    log = openLog(commonDir, `${rec.id}.log`);
    child = spawn(process.execPath, [RUNNER, job], { cwd: repoDir, detached: true, stdio: ['ignore', 'ignore', log] });
  } catch (e) {
    const why = e instanceof BuildError ? e.message : `spawn runner: ${e.message}`;
    try { failBuild(repoDir, rec.id, why); } catch {}
    throw Object.assign(new BuildError(why), { stored: true });
  } finally { if (log !== null) fs.closeSync(log); }
  if (child.pid) { try { fs.writeFileSync(pidFile, String(child.pid)); } catch {} }
  child.on('error', (e) => { try { failBuild(repoDir, rec.id, `spawn runner: ${e.message}`); } catch {} });
  child.unref();
  return { build, done: waitDone(repoDir, rec.id) };
}

export function reviewRules(repoDir, home = os.homedir()) {
  const { kind, yoloDir } = repoRole(repoDir);
  const { core, body } = readBrief(yoloDir, { home });
  return { core: kind === 'apps' && core ? `${appsRepoRules(yoloDir)}\n\n${core}` : core, owner: body };
}

function reviewFor(named, home) {
  if (named == null) return { level: readLevel({ home }), by: 'setting' };
  try { return { level: checkLevel(named), by: 'chip' }; } catch (e) { throw new BuildError(e.message); }
}

function keptReview(rec, home) {
  return rec.review && AVAILABLE.includes(rec.review.level) ? { level: rec.review.level, by: rec.review.by || 'setting' } : reviewFor(null, home);
}

function pickAgent(repoDir, agent) {
  if (agent && !AGENT_NAMES.includes(agent)) throw new BuildError(`--agent must be one of ${AGENT_NAMES.join(', ')}`);
  try { return agent || configuredAgent(repoRole(repoDir).yoloDir); } catch (e) { throw new BuildError(e.message); }
}

function requireCore(repoDir, brief) {
  if (!brief.core.trim()) throw new BuildError(`no build brief: ${path.join(repoRole(repoDir).yoloDir, CORE_FILE)} is missing or unreadable`);
  return brief;
}

export function binFor(agent, { bin, claude } = {}) {
  return bin || claude || process.env.YOLO_AGENT_BIN || (agent === 'claude' && process.env.YOLO_CLAUDE) || AGENTS[agent].bin;
}

export async function run({ cwd = process.cwd(), id, model, effort, ask = false, agent, attach, by = 'laptop', bin, claude, timeout = RUN_TIMEOUT, home, sample, sampleMark, review, reviewTimeout } = {}) {
  const { repoDir, commonDir } = resolveRepo(cwd);
  if (!BY.includes(by)) throw new BuildError(`--by must be one of ${BY.join(', ')}`);
  checkEffort(effort);
  requireConsent(home);
  const level = reviewFor(review, home);
  const rec = getBuild(repoDir, id);
  if (rec.state !== 'requested') throw new BuildError(`build ${id} is ${rec.state}; run needs requested`);
  const name = pickAgent(repoDir, agent);
  ask = ask === true;
  const files = attachFiles(repoDir, attach, { drop: true });
  const brief = agentBrief(repoDir, home);
  const patch = { ask, brief: brief.hash, ...(files.length ? { attach: files.map((f) => f.id) } : {}) };
  try {
    requireCore(repoDir, brief);
    return await runAgent({ repoDir, commonDir, rec: { ...rec, session: newSession(name) }, agent: name, prompt: composePrompt(rec, { ask, attach: files.map((f) => f.file), brief }), model, effort, by, bin: binFor(name, { bin, claude }), timeout, home, patch, sample, sampleMark, review: level, reviewTimeout });
  } catch (e) {
    transition(repoDir, rec, { state: 'failed', by, note: String(e.message || e).slice(0, NOTE_MAX) });
    throw e;
  }
}

export async function continueBuild({ cwd = process.cwd(), id, text, auto = null, model, effort, attach, by = 'laptop', bin, claude, timeout = RUN_TIMEOUT, home, waitCap = GONE_CAP, reviewTimeout } = {}) {
  text = String(text || '').trim();
  if (!text) throw new BuildError('continue needs a follow-up');
  const { repoDir, commonDir } = resolveRepo(cwd);
  if (!BY.includes(by)) throw new BuildError(`--by must be one of ${BY.join(', ')}`);
  checkEffort(effort);
  const files = attachFiles(repoDir, attach, { drop: true });
  let rec = getBuild(repoDir, id);
  const check = (r) => {
    if (!OPEN_STATES.includes(r.state)) throw new BuildError(`build ${id} is ${r.state}`);
    if (r.state === 'building') throw new BuildError(`build ${id} is building`);
    if (!r.session && r.state !== 'failed') throw new BuildError(`build ${id} has no session to resume`);
  };
  check(rec);
  const brief = requireCore(repoDir, agentBrief(repoDir, home));
  await waitGone(repoDir, id, { cap: waitCap, home });
  rec = getBuild(repoDir, id);
  check(rec);
  const changes = [...(rec.changes || []), { text, at: new Date().toISOString(), ...(auto ? { auto } : {}), ...(files.length ? { attach: files.map((f) => f.id) } : {}) }];
  const sentFiles = [...allAttach(repoDir, rec), ...files.map((f) => f.file)];
  const kept = keptReview(rec, home);
  if (!rec.session) {
    const name = rec.agent && AGENT_NAMES.includes(rec.agent) ? rec.agent : pickAgent(repoDir);
    const prompt = restartPrompt(rec, { text, attach: sentFiles, brief });
    return runAgent({ repoDir, commonDir, rec: { ...rec, session: newSession(name) }, agent: name, prompt, model, effort, by, bin: binFor(name, { bin, claude }), timeout, home, patch: { changes, brief: brief.hash }, review: kept, reviewTimeout });
  }
  const answers = rec.state === 'asking';
  const prompt = [`${answers ? 'Answer to your question: ' : ''}${text}`, '', ...attachLines(files.map((f) => f.file)), 'Commit as you go. Before you finish, run `npm run test:build`, fix what fails and commit everything. Do not rebase or merge main in: the merge on the host brings it in. If a rebase or merge is in progress, abort it first (`git rebase --abort` or `git merge --abort`). Do not run host/build.mjs yourself: the host records the build when you exit.'].join('\n');
  const agent = rec.agent || DEFAULT_AGENT;
  const freshPrompt = restartPrompt(rec, { text, answers, attach: sentFiles, brief });
  return runAgent({ repoDir, commonDir, rec, agent, prompt, model, effort, by, bin: binFor(agent, { bin, claude }), timeout, home, resumes: true, freshPrompt, freshBrief: brief.hash, patch: { changes }, review: kept, reviewTimeout });
}

function allAttach(repoDir, rec) {
  return [rec.attach, ...(rec.changes || []).map((c) => c.attach)].flatMap((ids) => attachFiles(repoDir, ids, { drop: true })).map((f) => f.file);
}

export function restartPrompt(rec, { text = null, answers = false, attach = [], brief, repoDir, home } = {}) {
  const asked = answers && rec.question && rec.question.q ? `Answer to your question "${rec.question.q}": ` : '';
  const sent = [...(rec.changes || []).map((c) => c.text), ...(text ? [`${asked}${text}`] : [])].filter((t) => t && t !== REBASE_TEXT);
  return [
    composePrompt(rec, { ask: rec.ask === true, attach, brief, repoDir, home }),
    '',
    'An earlier run of this build left no session to resume, so this run starts the build again. The worktree may hold its work: read `git status` and `git log refs/heads/main..HEAD` first and build on what is there.',
    ...(sent.length ? [
      'Since the request the owner sent, oldest first:',
      ...sent.map((t) => `- ${t}`),
      'Where these differ from the request or from each other, the latest stands.',
    ] : []),
  ].join('\n');
}

export { REBASE_TEXT };

export function rebasePrompt(rec, { brief = null } = {}) {
  const note = rec.note || '';
  const where = /^conflicts with main in /.test(note) ? ` (${note})` : '';
  return [
    ...(note.startsWith(BESIDE) ? [
      `main moved, and ${note}.`,
      'The rebase may finish without a conflict. That does not show that the two changes work together, so read what main changed there and what this branch changed, and fix what no longer holds.',
    ] : [`main moved and this branch no longer rebases onto it cleanly${where}.`]),
    'Run `git rebase refs/heads/main` and resolve every conflict. Where main already carries the same change, keep main\'s side; a commit that is wholly on main already is skipped with `git rebase --skip`. Where the two sides changed different things, keep both. Do not touch main and do not force anything.',
    'When the rebase is done, run `npm run test:build`, fix what the rebase broke and commit it.',
    'Do not run host/build.mjs: the host records the build when you exit.',
    ...(brief ? ['', brief.text] : []),
  ].join('\n');
}

async function requireLeftAlone(repoDir, rec) {
  const head = await refSha(repoDir, rec.branch);
  if (head !== rec.tested && head !== rec.rebased) throw new BuildError(`${rec.branch} moved since ready: ${head}`);
  if (!fs.existsSync(path.join(rec.worktree, '.git'))) return;
  await failOnTamper(repoDir, rec, () => requireClean(worktreeGit(repoDir, rec.worktree), 'worktree'));
}

export async function rebaseBuild({ cwd = process.cwd(), id, model, effort, agent, by = 'laptop', bin, claude, timeout = RUN_TIMEOUT, home, waitCap = GONE_CAP } = {}) {
  const { repoDir, commonDir } = resolveRepo(cwd);
  if (!BY.includes(by)) throw new BuildError(`--by must be one of ${BY.join(', ')}`);
  checkEffort(effort);
  if (!needsRebase(getBuild(repoDir, id))) throw new BuildError(`build ${id} is ${getBuild(repoDir, id).state}; rebase needs needs-rebase`);
  const brief = requireCore(repoDir, agentBrief(repoDir, home));
  await waitGone(repoDir, id, { cap: waitCap, home });
  const rec = getBuild(repoDir, id);
  if (!needsRebase(rec)) throw new BuildError(`build ${id} is ${rec.state}; rebase needs needs-rebase`);
  if (rec.state === 'needs-rebase') await requireLeftAlone(repoDir, rec);
  const freshPrompt = rebasePrompt(rec, { brief });
  const name = rec.session ? rec.agent || DEFAULT_AGENT : pickAgent(repoDir, agent);
  const changes = [...(rec.changes || []), { text: REBASE_TEXT, at: new Date().toISOString() }];
  if (rec.session) {
    return runAgent({ repoDir, commonDir, rec, agent: name, prompt: rebasePrompt(rec), model, effort, by, bin: binFor(name, { bin, claude }), timeout, home, resumes: true, freshPrompt, freshBrief: brief.hash, patch: { changes } });
  }
  return runAgent({ repoDir, commonDir, rec: { ...rec, session: newSession(name) }, agent: name, prompt: freshPrompt, model, effort, by, bin: binFor(name, { bin, claude }), timeout, home, patch: { changes, brief: brief.hash } });
}

export async function retryBuild({ cwd = process.cwd(), id, model, effort, agent, by = 'laptop', bin, claude, timeout = RUN_TIMEOUT, home, waitCap = GONE_CAP, reviewTimeout } = {}) {
  const { repoDir, commonDir } = resolveRepo(cwd);
  if (!BY.includes(by)) throw new BuildError(`--by must be one of ${BY.join(', ')}`);
  checkEffort(effort);
  const check = (r) => { if (r.state !== 'failed') throw new BuildError(`build ${id} is ${r.state}; retry needs failed`); };
  check(getBuild(repoDir, id));
  if (needsRebase(getBuild(repoDir, id))) return rebaseBuild({ cwd, id, model, effort, agent, by, bin, claude, timeout, home, waitCap });
  await waitGone(repoDir, id, { cap: waitCap, home });
  const rec = getBuild(repoDir, id);
  check(rec);
  const brief = requireCore(repoDir, agentBrief(repoDir, home));
  const last = (rec.changes || []).at(-1) || null;
  const attach = attachFiles(repoDir, last ? last.attach : rec.attach, { drop: true }).map((f) => f.file);
  const freshPrompt = restartPrompt(rec, { attach: allAttach(repoDir, rec), brief });
  if (rec.session) {
    const name = rec.agent || DEFAULT_AGENT;
    const prompt = retryPrompt(rec, { attach });
    return runAgent({ repoDir, commonDir, rec, agent: name, prompt, model, effort, by, bin: binFor(name, { bin, claude }), timeout, home, resumes: true, freshPrompt, freshBrief: brief.hash, review: keptReview(rec, home), reviewTimeout });
  }
  const name = rec.agent && AGENT_NAMES.includes(rec.agent) && !agent ? rec.agent : pickAgent(repoDir, agent);
  return runAgent({ repoDir, commonDir, rec: { ...rec, session: newSession(name) }, agent: name, prompt: freshPrompt, model, effort, by, bin: binFor(name, { bin, claude }), timeout, home, patch: { brief: brief.hash }, review: keptReview(rec, home), reviewTimeout });
}

export function retryPrompt(rec, { attach = [] } = {}) {
  const last = (rec.changes || []).at(-1) || null;
  const why = rec.note === STOPPED ? 'The owner stopped the last run before it finished.' : `The last run failed:\n${String(rec.note || 'no reason recorded').trim()}`;
  const what = last ? `Retry the last message: ${last.text}` : 'Retry the request this build started with.';
  return [why, '', what, 'Read `git status` and `git log refs/heads/main..HEAD` first and build on what the last run left.', '', ...attachLines(attach),
    'Commit as you go. Before you finish, run `npm run test:build`, fix what fails and commit everything. Do not rebase or merge main in: the merge on the host brings it in. Do not run host/build.mjs yourself: the host records the build when you exit.'].join('\n');
}

export function adoptBuilds(repoDir, { by = 'launcher' } = {}) {
  const adopted = [];
  const failed = [];
  for (const r of readBuilds(repoDir).values()) {
    if (r.state !== 'building' || r.by !== by) continue;
    const young = !r.pid && Date.now() - Date.parse(r.started || 0) < PID_GRACE;
    if (alive(r.pid) || young) adopted.push(r);
    else failed.push(transition(repoDir, r, { state: 'failed', pid: null, agentPid: null, note: 'the host restarted during the run' }));
  }
  return { adopted, failed };
}

export async function merge({ cwd = process.cwd(), id, by = 'laptop', only, hold, approval, home = os.homedir(), lockWait = MERGE_LOCK_WAIT, paused, onLock } = {}) {
  const { repoDir } = resolveRepo(cwd);
  if (!BY.includes(by)) throw new BuildError(`--by must be one of ${BY.join(', ')}`);
  const asked = getBuild(repoDir, id);
  const still = () => {
    const now = getBuild(repoDir, id);
    if (!['pending', 'needs-rebase', 'laptop-only'].includes(now.state)) throw new BuildError(`build ${id} is ${now.state}`);
    if (now.tested !== asked.tested) throw new BuildError(`build ${id} changed while it waited to merge`);
    return now;
  };
  still();
  const release = await takeMergeLock(repoDir, home, { id, cap: lockWait, check: still, paused });
  try {
    const rec = still();
    onLock?.();
    return await mergeLocked(repoDir, rec, { id, by, only, hold, approval, home });
  } finally { release(); }
}

async function mergeLocked(repoDir, rec, { id, by, only, hold, approval, home }) {
  await requireOnMain(repoDir);
  const mainHead = await refSha(repoDir, 'main');
  const known = trustedMain(repoDir, home);
  if (known && known !== mainHead) throw new BuildError(`main moved outside a merge: ${mainHead}`);
  await requireCleanMain(repoDir);
  if (!rec.tested) throw new BuildError(`build ${id} has no tested head; run ready again`);
  if (only && rec.review?.state === 'failed') {
    const note = 'waits for a tap: review failed';
    transition(repoDir, rec, { state: 'pending', note });
    throw new BuildError(note);
  }
  const before = await refSha(repoDir, rec.branch);
  if (before !== rec.tested && before !== rec.rebased) throw new BuildError(`${rec.branch} moved since ready: ${before}`);

  return failOnTamper(repoDir, rec, async () => {
    await ensureWorktree(repoDir, rec);
    const g = worktreeGit(repoDir, rec.worktree);
    await requireNoStoppedOp(() => checkWorktree(repoDir, rec.worktree), 'worktree');
    await requireBranch(g, rec);
    await requireClean(g, 'worktree');
    const attach = () => g.ok('symbolic-ref', 'HEAD', `refs/heads/${rec.branch}`);
    const putBack = async () => { await g.ok('checkout', '-q', '--detach', before); await attach(); };
    await g('checkout', '-q', '--detach', before);
    try {
      await g('rebase', mainHead);
    } catch (e) {
      if (e.code === 'tampered') throw e;
      const files = await conflictFiles(g);
      await g.ok('rebase', '--abort');
      await attach();
      const note = files.length ? `conflicts with main in ${files.join(', ')}` : e.message;
      transition(repoDir, rec, { state: 'needs-rebase', by, note: note.slice(0, NOTE_MAX) });
      throw new BuildError(`rebase onto main conflicts; build ${id} is needs-rebase`, 'needs-rebase');
    }
    let head;
    let asks;
    try {
      head = await g('rev-parse', '--verify', '-q', 'HEAD^{commit}');
      if (head !== before) await sameCommits(repoDir, before, mainHead, head);
      asks = await grantAsks(repoDir, mainHead, head);
      if (head !== before && !await gitOk(repoDir, 'update-ref', `refs/heads/${rec.branch}`, head, before)) {
        throw new BuildError(`${rec.branch} moved during the merge`);
      }
    } catch (e) {
      if (e.code === 'tampered') throw e;
      await putBack();
      if (e.code === 'needs-rebase') transition(repoDir, getBuild(repoDir, id), { state: 'needs-rebase', note: e.message.slice(0, NOTE_MAX) });
      throw e;
    }
    await attach();
    const rebased = head === rec.tested ? rec.rebased : head;
    const cur = head === before ? rec : transition(repoDir, getBuild(repoDir, id), { rebased, asks, asksAt: head });
    await requireCleanWorktree(repoDir, rec, head);
    await refuseLinks(repoDir, mainHead, head);
    const { touched, apps, files } = await touchedBetween(repoDir, mainHead, head);
    requirePlace(repoDir, files);
    const rules = await rulesNow(repoDir);
    const allows = only ? await allowLines(repoDir, mainHead, head) : [];
    const tapPaths = only ? !only(touched, files) : false;
    const stray = files.some((f) => /^apps\//.test(f) && !/^apps\/[a-z0-9-]+\//.test(f));
    const held = !!hold?.(apps, stray);
    if (only && (tapPaths || allows.length || asks.length || held)) {
      const note = asks.length ? `waits for a tap: ${asks.map(askText).join('; ')}`.slice(0, NOTE_MAX)
        : allows.length ? `waits for a tap: ${allows.length} app-lint allow line${allows.length > 1 ? 's' : ''}`
          : tapPaths ? `waits for a tap: touches ${touched.join(', ')}` : HELD_NOTE;
      transition(repoDir, cur, { state: 'pending', touched, apps, allows, asks, asksAt: head, tapOnly: files.filter((f) => TAP_ONLY.includes(f)), note, rebased });
      throw new BuildError(note);
    }
    requireApproval(repoDir, id, { touched, files }, before, approval);
    const scope = testScope(files);
    if (!(head === rec.tested && mainHead === rec.testedOn && rules === rec.rules) && !await testedAsIs(repoDir, rec, scope, files, head)) {
      try {
        await runTests(repoDir, rec.worktree, scope);
      } catch (e) {
        transition(repoDir, cur, { state: 'pending', touched, apps, by, note: e.message, rebased });
        throw e;
      }
    }
    if (await refSha(repoDir, 'main') !== mainHead) throw new BuildError('main moved during the merge');
    if (hold?.(apps, stray)) {
      transition(repoDir, cur, { state: 'pending', touched, apps, note: HELD_NOTE, rebased });
      throw new BuildError(HELD_NOTE);
    }
    await git(repoDir, 'merge', '--ff-only', '-q', head);
    const commit = await refSha(repoDir, 'main');
    let trustNote = null;
    try { writeTrust(repoDir, commit, home); } catch (e) { trustNote = `main not recorded: ${e.message}`; }
    const merged = transition(repoDir, cur, { state: 'merged', touched, apps, by, note: trustNote, commit, rebased: null });
    try {
      await removeWorktree(repoDir, rec);
    } catch (e) {
      return transition(repoDir, merged, { note: `cleanup: ${e.message}` });
    }
    return merged;
  });
}

export async function drop({ cwd = process.cwd(), id, by } = {}) {
  const { repoDir } = resolveRepo(cwd);
  const rec = getBuild(repoDir, id);
  if (!OPEN_STATES.includes(rec.state)) throw new BuildError(`build ${id} is ${rec.state}`);
  if (rec.state === 'building' && (by || rec.by) !== 'laptop') throw new BuildError(`build ${id} is building; drop it from a terminal`);
  await removeWorktree(repoDir, rec);
  return transition(repoDir, rec, { state: 'dropped', by: by || rec.by, note: null });
}

export const HELD_NOTE = 'waits for a tap: auto-merge off';

export function setNote({ cwd = process.cwd(), id, note } = {}) {
  const { repoDir } = resolveRepo(cwd);
  const rec = getBuild(repoDir, id);
  return transition(repoDir, rec, { note: note == null ? null : String(note).slice(0, NOTE_MAX) });
}

export function appTest(app, apps, file) {
  const base = path.posix.basename(file);
  const owns = (a) => base.startsWith(a) && !/[a-z0-9]/.test(base.charAt(a.length));
  return owns(app) && !apps.some((a) => a.length > app.length && a.startsWith(app) && owns(a));
}

export async function restore({ cwd = process.cwd(), id, app, by = 'launcher' } = {}) {
  const { repoDir } = resolveRepo(cwd);
  if (!BY.includes(by)) throw new BuildError(`--by must be one of ${BY.join(', ')}`);
  const rec = getBuild(repoDir, id);
  if (rec.state !== 'merged') throw new BuildError(`build ${id} is ${rec.state}`);
  if (!rec.commit) throw new BuildError(`build ${id} has no commit`);
  app = String(app || '');
  if (!SLUG_RE.test(app) || !(rec.apps || []).includes(app)) throw new BuildError(`build ${id} did not touch ${app}`);
  await requireOnMain(repoDir);
  await requireClean(repoDir, 'main checkout', { untracked: false });
  const sha7 = rec.commit.slice(0, 7);
  const dir = `apps/${app}`;
  const made = await start({
    cwd: repoDir, request: `Restore ${app} to ${sha7}: ${rec.request}`, app, by,
    restore: { id: rec.id, commit: rec.commit },
  });
  try {
    const g = worktreeGit(repoDir, made.worktree);
    if (!await g.ok('cat-file', '-e', `${rec.commit}:${dir}`)) throw new BuildError(`${dir} did not exist at ${sha7}`);
    await g('rm', '-r', '-q', '--ignore-unmatch', dir);
    await g('checkout', rec.commit, '--', dir);
    const log = `${dir}/changelog`;
    await g('rm', '-r', '-f', '-q', '--ignore-unmatch', log);
    if (await g.ok('cat-file', '-e', `HEAD:${log}`)) await g('checkout', 'HEAD', '--', log);
    const appDirs = async (tree) => (await g('ls-tree', '-d', '--name-only', tree, 'apps/'))
      .split('\n').filter(Boolean).map((p) => path.posix.basename(p));
    const apps = [...new Set([...await appDirs('HEAD'), ...await appDirs(rec.commit)])];
    const files = (out) => out.split('\0').filter((f) => f && appTest(app, apps, f));
    const platformTests = repoRole(repoDir).kind === 'yolo';
    const current = platformTests ? files(await g('ls-files', '-z', 'test/')) : [];
    if (current.length) await g('rm', '-r', '-q', '--ignore-unmatch', '--', ...current);
    const old = platformTests ? files(await g('ls-tree', '-r', '-z', '--name-only', rec.commit, 'test')) : [];
    if (old.length) {
      await g('checkout', rec.commit, '--', ...old);
      const fixtures = (await g('ls-tree', '-r', '-z', '--name-only', rec.commit, 'test/fixtures').catch(() => '')).split('\0').filter(Boolean);
      for (const f of fixtures) if (!await g.ok('cat-file', '-e', `HEAD:${f}`)) await g('checkout', rec.commit, '--', f);
    }
    const back = (await g('diff', '--cached', '--name-only', '--no-renames', '--diff-filter=AM', '-z', 'HEAD')).split('\0').filter((f) => f && readable(f));
    for (const f of back) {
      const at = path.join(made.worktree, f);
      if (!fs.lstatSync(at).isFile()) continue;
      const text = fs.readFileSync(at, 'utf8');
      const next = stripComments(f, text);
      if (next === text) continue;
      fs.writeFileSync(at, next);
      await g('add', '--', f);
    }
    if (!await g('status', '--porcelain')) throw new BuildError(`${app} is already at ${sha7}`);
    await g('commit', '-q', '-m', `Restore ${app} to ${sha7}\n\n${rec.request}`);
    return await ready({ cwd: repoDir, id: made.id, by });
  } catch (e) {
    await drop({ cwd: repoDir, id: made.id, by }).catch(() => {});
    throw e;
  }
}

export function list({ cwd = process.cwd(), all = false } = {}) {
  const { repoDir } = resolveRepo(cwd);
  return all ? historyBuilds(repoDir, { limit: 20 }) : openBuilds(repoDir);
}

export const deployNeeds = (repoDir, rec) => deployFor(repoRole(repoDir).kind === 'yolo' ? rec.touched : []);

export async function hostDeploy(port = Number(process.env.PORT) || 4790) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/deploy`, { signal: AbortSignal.timeout(2000) });
    return await r.json();
  } catch { return null; }
}

export async function deployFromTerminal(rec, cwd = process.cwd()) {
  const { repoDir, commonDir } = resolveRepo(cwd);
  const { install, restart } = deployNeeds(repoDir, rec);
  const done = { installed: null };
  if (install) {
    while ((await hostDeploy())?.install?.state === 'running') {
      console.log('waiting for the host\'s install');
      await new Promise((r) => setTimeout(r, 5000));
    }
    console.log('installing on the phone');
    const r = await installPhone({ repoDir, log: path.join(commonDir, 'builds', `${rec.id}.install.log`) });
    console.log(r.ok ? 'installed' : `install failed\n${r.note}`);
    if (!r.ok) process.exitCode = 1;
    done.installed = r.ok;
  }
  if (restart) {
    const busy = Boolean((await hostDeploy())?.busy);
    const a = refreshFromTerminal(repoDir, !busy);
    if (a) for (const [label, s] of [[HOST_LABEL, a.host], [REINSTALL_LABEL, a.reinstall]]) if (s !== 'current' && s !== 'missing') console.log(`${label}: plist ${s}`);
    if (!a || Object.values(a).includes('bootstrap failed')) process.exitCode = 1;
    if (a?.host === 'reloaded') console.log('host reloaded');
    else if (a?.host === 'bootstrap failed') console.log('host not running: run npm run setup -- --yes');
    else if (busy) console.log('host busy; it restarts itself when idle');
    else {
      const r = await kickstartHost();
      console.log(r.ok ? 'host restarted' : `host restart failed: ${r.note}`);
    }
  }
  return done;
}

function refreshFromTerminal(repoDir, host) {
  const args = [path.join(repoDir, 'host', 'setup.mjs'), '--refresh', ...(host ? ['--host'] : [])];
  let out = '';
  let err = '';
  try {
    out = execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
  } catch (e) {
    out = String(e.stdout ?? '');
    err = String(e.stderr ?? e.message ?? '');
  }
  let a = null;
  try { a = JSON.parse(out.trim().split('\n').pop()); } catch {}
  if (a && !a.error) return a;
  console.log(`agents: ${a?.error || err.trim() || 'no answer from setup.mjs --refresh'}`);
  return null;
}

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--ask') opts.ask = true;
    else if (a === '--all') opts.all = true;
    else if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new BuildError(`${a} needs a value`);
      opts[a.slice(2)] = v;
      i++;
    } else opts._.push(a);
  }
  return opts;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const opts = parseArgs(rest);
  const id = opts._[0];
  const needId = () => { if (!id) throw new BuildError(`${cmd} needs an id`); return id; };
  switch (cmd) {
    case 'start': {
      const rec = await start({ request: opts.request, app: opts.app, by: opts.by, session: opts.session });
      console.log(rec.id);
      console.error(`${rec.branch} in ${rec.worktree}`);
      return;
    }
    case 'run':
    case 'continue':
    case 'retry':
    case 'rebase': {
      const id = needId();
      const { done } = cmd === 'run'
        ? await run({ id, model: opts.model, effort: opts.effort, ask: opts.ask === true, agent: opts.agent, by: opts.by, review: opts.review })
        : cmd === 'rebase'
          ? await rebaseBuild({ id, model: opts.model, effort: opts.effort, agent: opts.agent, by: opts.by })
          : cmd === 'retry'
            ? await retryBuild({ id, model: opts.model, effort: opts.effort, agent: opts.agent, by: opts.by })
          : await continueBuild({ id, text: opts._[1], model: opts.model, effort: opts.effort, by: opts.by });
      process.on('SIGINT', () => {
        try { stopRun(resolveRepo().repoDir, id, 'stopped from the terminal'); } catch {}
        process.exit(130);
      });
      const rec = await done;
      console.log(`${rec.id} ${rec.state}${rec.note ? `\n${rec.note}` : ''}`);
      if (rec.state === 'failed') process.exit(1);
      return;
    }
    case 'ready': {
      const rec = await ready({ id: needId(), by: opts.by });
      console.log(`${rec.id} ${rec.state}${rec.touched.length ? ` (${rec.touched.join(', ')})` : ''}`);
      for (const a of rec.allows || []) console.log(`app-lint allow in ${a.file}: ${a.text}`);
      for (const a of rec.asks || []) console.log(askText(a));
      return;
    }
    case 'merge': {
      const rec = await merge({ id: needId(), by: opts.by }).catch((e) => {
        if (e.code === 'needs-rebase') e.message += `\nRebase it: node "${fileURLToPath(import.meta.url)}" rebase ${id}`;
        throw e;
      });
      console.log(`${rec.id} merged`);
      await deployFromTerminal(rec);
      return;
    }
    case 'drop': {
      const rec = await drop({ id: needId(), by: opts.by || 'laptop' });
      console.log(`${rec.id} dropped`);
      return;
    }
    case 'restore': {
      const rec = await restore({ id: needId(), app: opts.app, by: opts.by || 'laptop' });
      console.log(`${rec.id} ${rec.state}`);
      return;
    }
    case 'trust-main': {
      console.log(`main trusted at ${await trustMain()}`);
      return;
    }
    case 'test': {
      process.exitCode = await testBuild();
      return;
    }
    case 'list': {
      const rows = list({ all: opts.all === true });
      if (opts.json) return console.log(JSON.stringify(rows, null, 2));
      const origin = `http://127.0.0.1:${Number(process.env.PORT) || 4790}`;
      for (const r of rows) {
        console.log(`${r.id}  ${r.state}  ${r.request}`);
        if (opts.all && r.note) console.log(`  note: ${String(r.note).split('\n')[0]}`);
        if (!OPEN_STATES.includes(r.state)) continue;
        for (const p of r.preview) console.log(`  ${origin}${p}`);
      }
      return;
    }
    default:
      throw new BuildError('usage: build.mjs start|run|continue|retry|rebase|ready|merge|drop|restore|list|test|trust-main', 'usage');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof BuildError ? e.message : e.stack || e);
    process.exit(1);
  });
}
