import http from 'node:http';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { approvalScope, approvalText, openBuilds, historyBuilds, readBuilds, logPath, merge, drop, restore, setNote, transition, HELD_NOTE, worktrees, start, run, continueBuild, rebaseBuild, retryBuild, adoptBuilds, waitDone, waitGone, stopRun, runGroup, getBuild, resolveRepo, slugify, SLUG_RE, BuildError, GIT_SAFE, gitEnv, binFor, childEnv, ATTACH_RE, attachDir, attachFiles, saveAttach, cleanAttach, deployNeeds, takenText, checksText } from './build.mjs';
import { appsRepo } from './repos.mjs';
import { versionReader } from './version.mjs';
import { readNoFollow as readCommon, readTailNoFollow, writeNoFollow, openNoFollow } from './nofollow.mjs';
import { summarize, createSummarizer } from './buildlog.mjs';
import { checkApps } from './app-check.mjs';
import { EFFORTS, DEFAULT_AGENT, configuredAgent, installedAgents, offeredModels, readCodexModels, readModels } from './agents.mjs';
import { safeSvg, AUTO_MERGE, autoMerges, attached, isOpen, grantsOf, strictManifest, pagePolicy, launcherPolicy } from './launcher/model.js';
import { createQueue } from './queue.mjs';
import { AVAILABLE as REVIEW_LEVELS, LEVELS as REVIEW_KNOWN, readLevel, writeLevel } from './review.mjs';
import { readAutoMerge, writeAutoMerge, mayMerge } from './automerge.mjs';
import { CONSENT_DUE, consented, recordConsent } from './consent.mjs';

export { AUTO_MERGE, autoMerges };
import { installPhone, HOST_LABEL, REINSTALL_LABEL } from './deploy.mjs';
import { refreshAgents, SYNC_FILE } from './setup.mjs';
import { readConfig } from '../scripts/config.mjs';
import { TOKEN_PATH, ensureToken, readToken, bearerMatches, isTailnetIP, canonicalIP, tailnetAddresses, tailnetDirectory } from './identity.mjs';
import { createApprovals } from './approvals.mjs';
import { PHONE_ONLY, UNLOCK_DUE, createUnlocks } from './unlocks.mjs';
import { PairError, deviceForBearer, deviceForNode, deviceKey, markSecure, plainHttpNeeded, redeemPairing } from './devices.mjs';
import { macCredentials, macPublicKey } from './mac-key.mjs';
import { createTailnetServer } from './tailnet-listener.mjs';
import { readBrief, writeOwnerBrief, BRIEF_MAX } from './brief.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_APPS = path.join(HERE, '..', 'apps');
const LAUNCHER_DIR = path.join(HERE, 'launcher');
function configuredSolo() {
  try { return readConfig(path.join(HERE, '..')).solo; } catch { return null; }
}

function configuredNotify() {
  try { return readConfig(path.join(HERE, '..')).notify; } catch { return null; }
}

function configuredHosts() {
  try { return [new URL(readConfig(path.join(HERE, '..')).server).host]; } catch { return []; }
}
const DIR_RE = /^[a-z0-9-]+$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const LOG_LINES = 80;
const MERGE_WAIT = 10 * 60 * 1000;
const HISTORY_MAX = 300;
const MODELS_TTL = 10 * 60 * 1000;
const MODELS_RETRY = 60 * 1000;
const TAKEN_TRIES = 2;
const CHECKS_TRIES = 1;
const NOTIFIED = new Set(['pending', 'needs-rebase', 'merged', 'failed', 'asking']);
const NOTIFY_TIMEOUT = 5000;
const TITLES = { pending: 'Ready to view', 'needs-rebase': 'Needs rebase', merged: 'Merged', failed: 'Build failed', asking: 'Question' };
const STOPPED = 'Stopped';
const WENT_WRONG = 'Something went wrong on your Mac';
const LOG_TAIL = 512 * 1024;
const STREAM_POLL = 500;
const STREAM_READ = 1024 * 1024;
const STREAM_PING = 15 * 1000;
const STREAM_LINGER = 10 * 1000;
const STREAM_MAX = 12;
const STREAM_BUFFER = 1024 * 1024;
const STREAM_FIRST = 4;
const AGENTS_RETRY = 10 * 60 * 1000;
const BIND_RETRY = 15 * 1000;
const QUEUE_POLL = 10 * 1000;
const ATTACH_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp' };
const ATTACH_MIME = Object.fromEntries(Object.entries(ATTACH_TYPES).map(([t, e]) => [e, t]));
const ATTACH_LIMIT = 12 * 1024 * 1024;
const ATTACH_DRAIN = 32 * 1024 * 1024;
const ATTACH_DRAIN_MS = 5000;
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'];
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAGIC = {
  jpg: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b.length >= 8 && b.subarray(0, 8).equals(PNG_MAGIC),
  webp: (b) => b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  heic: (b) => b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp' && HEIC_BRANDS.includes(b.toString('latin1', 8, 12)),
};
const ATTACH_SWEEP = 24 * 60 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function readNoFollow(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (!fs.fstatSync(fd).isFile()) return null;
    return fs.readFileSync(fd);
  } catch { return null; } finally { if (fd !== null) fs.closeSync(fd); }
}

function appFile(appsRoot, dir, rel) {
  try {
    if (fs.lstatSync(appsRoot).isSymbolicLink()) return null;
    let cur = appsRoot;
    let st = null;
    for (const seg of [dir, ...rel.split('/').filter(Boolean)]) {
      cur = path.join(cur, seg);
      st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return null;
    }
    if (!st || !st.isFile()) return null;
    const real = fs.realpathSync(cur);
    if (!real.startsWith(fs.realpathSync(appsRoot) + path.sep + dir + path.sep)) return null;
    return real;
  } catch { return null; }
}

function normHost(h) {
  if (typeof h !== 'string' || !/^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(h)) return null;
  try { return new URL(`http://${h}`).host; } catch { return null; }
}

const isLoopback = (ip) => ip === '::1' || /^127\./.test(ip);

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const checksKept = new Map();
export function appChecks(appsDir, { ttl = 15000, now = () => Date.now() } = {}) {
  const hit = checksKept.get(appsDir);
  if (hit && now() - hit.at < ttl) return hit.body;
  let body;
  try {
    body = {
      apps: checkApps({ appsDir }).map((r) => {
        const counts = { scan: {}, style: 0, folder: 0, size: 0, comments: 0, changelog: 0 };
        for (const p of r.problems) {
          if (p.check === 'scan') counts.scan[p.rule] = (counts.scan[p.rule] || 0) + 1;
          else if (p.check in counts) counts[p.check]++;
        }
        const scan = Object.values(counts.scan).reduce((a, b) => a + b, 0);
        const parts = [
          scan ? `${scan} scan finding${scan > 1 ? 's' : ''} (${Object.keys(counts.scan).sort().join(', ')})` : null,
          counts.style ? `${counts.style} stylesheet rule${counts.style > 1 ? 's' : ''}` : null,
          counts.folder ? `${counts.folder} path${counts.folder > 1 ? 's' : ''} outside its folder` : null,
          counts.size ? 'too big to sync' : null,
          counts.comments ? `${counts.comments} comment${counts.comments > 1 ? 's' : ''}` : null,
          counts.changelog ? `${counts.changelog} changelog entr${counts.changelog > 1 ? 'ies' : 'y'}` : null,
        ].filter(Boolean);
        return { app: r.app, summary: parts.join(', '), request: r.request, counts };
      }),
    };
  } catch { body = { apps: [], error: 'the app checks could not be run' }; }
  checksKept.set(appsDir, { at: now(), body });
  return body;
}

function listApps(appsDir, { inline = false } = {}) {
  let entries = [];
  try { entries = fs.readdirSync(appsDir, { withFileTypes: true }); } catch { return []; }
  const apps = [];
  for (const e of entries) {
    if (!e.isDirectory() || !DIR_RE.test(e.name)) continue;
    let m = {};
    try { m = JSON.parse(readNoFollow(path.join(appsDir, e.name, 'manifest.json')).toString('utf8')); } catch {}
    if (!m || typeof m !== 'object') m = {};
    const icon = typeof m.icon === 'string' ? m.icon : '';
    const app = {
      dir: e.name,
      name: typeof m.name === 'string' && m.name ? m.name : e.name,
      icon,
      color: typeof m.color === 'string' && COLOR_RE.test(m.color) ? m.color : '',
      description: typeof m.description === 'string' ? m.description : '',
      ...grantsOf(m),
    };
    if (inline && /^[a-z0-9-]+\.svg$/i.test(icon)) {
      const svg = readNoFollow(path.join(appsDir, e.name, icon));
      app.iconSvg = svg ? safeSvg(svg.toString('utf8')) : '';
    }
    apps.push(app);
  }
  return apps.sort((a, b) => a.dir.localeCompare(b.dir));
}

export const APP_PRIVATE = ['test', 'changelog'];

function walkFiles(dir, rel, out, skip = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory() && skip.includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, `${rel}/${e.name}`, out);
    else if (e.isFile()) out.push({ full, path: `${rel}/${e.name}` });
  }
}

const marksKept = new Map();
export function removalMarks(repoDir) {
  const git = (...args) => execFileSync('git', [...GIT_SAFE, ...args], { cwd: repoDir, env: gitEnv({ GIT_CEILING_DIRECTORIES: path.dirname(real(repoDir)) }), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const head = git('rev-parse', '--verify', '-q', 'refs/heads/main^{commit}').trim();
    const hit = marksKept.get(repoDir);
    if (hit?.head === head) return hit.marks;
    const marks = new Map();
    let commit = null;
    for (const line of git('log', '--format=commit %H', '--diff-filter=D', '--no-renames', '--name-only', head, '--', ':(glob)apps/*/index.html').split('\n')) {
      if (line.startsWith('commit ')) commit = line.slice(7);
      const dir = /^apps\/([^/]+)\/index\.html$/.exec(line)?.[1];
      if (dir) marks.set(dir, [...(marks.get(dir) || []), commit]);
    }
    for (const [dir, commits] of marks) marks.set(dir, crypto.createHash('sha256').update(commits.sort().join()).digest('hex').slice(0, 16));
    marksKept.set(repoDir, { head, marks });
    return marks;
  } catch { return null; }
}

function manifest(appsDir, indexHtml, appsJson) {
  const files = [];
  for (const a of listApps(appsDir)) {
    const found = [];
    walkFiles(path.join(appsDir, a.dir), `a/${a.dir}`, found, APP_PRIVATE);
    for (const f of found) {
      const buf = readNoFollow(f.full);
      if (!buf) continue;
      files.push({ path: f.path, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') });
    }
  }
  for (const [p, body] of [['index.html', indexHtml], ['api/apps', appsJson], ...Object.entries(LAUNCHER_SCRIPTS).map(([f, read]) => [`launcher/${f}`, read()])]) {
    const buf = Buffer.from(body);
    files.push({ path: p, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const marks = removalMarks(path.dirname(appsDir));
  const apps = marks && Object.fromEntries(listApps(appsDir).map((a) => [a.dir, marks.get(a.dir) ?? '']));
  return { generated: new Date().toISOString(), files, ...(apps ? { apps } : {}) };
}

const readLauncher = (f) => fs.readFileSync(path.join(LAUNCHER_DIR, f), 'utf8');

export const LAUNCHER_SCRIPTS = {
  'model.js': () => readLauncher('model.js').replace(/^export /gm, ''),
  'launcher.js': () => readLauncher('launcher.js'),
};

function launcher(apps, solo = null, agent = DEFAULT_AGENT, agents = [agent], models = offeredModels(), versions = {}) {
  const parts = {
    CSS: readLauncher('launcher.css').trim(),
    DATA: JSON.stringify({ apps, solo: solo || null, agent, agents, models, ...versions }).replace(/</g, '\\u003c'),
  };
  return readLauncher('index.html').replace(/\{\{(CSS|DATA)\}\}/g, (_, k) => parts[k]);
}

function agentName(repoDir) {
  try { return repoDir ? configuredAgent(repoDir) : DEFAULT_AGENT; } catch { return DEFAULT_AGENT; }
}

function readTail(file, max) {
  try { return readTailNoFollow(file, max); } catch { return ''; }
}

function restartUnderLaunchd() {
  if (!process.env.YOLO_LAUNCHD) return false;
  setTimeout(() => process.exit(75), 500);
  return true;
}

export function hostTree(repoDir) {
  try { return execFileSync('git', [...GIT_SAFE, 'rev-parse', '--verify', '-q', 'refs/heads/main:host'], { cwd: repoDir, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}

const BRIEF_BODY_CAP = 32 * 1024;

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export function createServer({ repoDir = path.join(HERE, '..'), appsDir = repoDir ? path.join(repoDir, 'apps') : DEFAULT_APPS, install = installPhone, restart = restartUnderLaunchd, watchHost = false, agents = null, codexModels = null, autoMerge = true, editLock = true, soloUrl = process.env.YOLO_SOLO_URL ?? configuredSolo(), notifyUrl = null, fetchImpl = fetch, tokenPath = TOKEN_PATH, tailnet = tailnetDirectory(), remoteAddress = (req) => req.socket?.remoteAddress, listeners = [], queuePath = null, queuePoll = QUEUE_POLL, hosts = configuredHosts(), runWith = {}, devicesDir = path.dirname(tokenPath), pageHook = (html) => html } = {}) {
  const ownApps = path.resolve(appsDir);
  const followsRepo = !!repoDir && path.basename(ownApps) === 'apps' && real(path.dirname(ownApps)) === real(repoDir);
  let mainDir = null;
  let appsSeen = null;
  function liveApps() {
    if (!repoDir) return null;
    if (!mainDir) { try { mainDir = resolveRepo(repoDir).repoDir; } catch {} }
    try { appsSeen = appsRepo(mainDir || real(repoDir)); } catch {}
    return appsSeen;
  }
  function appsNow() {
    const live = followsRepo ? liveApps() : null;
    return live ? path.join(live, 'apps') : ownApps;
  }
  const repos = () => [liveApps(), repoDir].filter(Boolean);
  const repoOf = (id) => {
    const live = liveApps();
    return live && readBuilds(live).has(id) ? live : repoDir;
  };
  const newAppRepo = () => liveApps() || repoDir;
  const locks = (repo) => editLock && repo !== liveApps();
  const needsUnlock = ({ app = null, build = null }) => editLock && (!app || locks(build ? repoOf(build) : newAppRepo()) || (!build && namesYolo(app)));
  const agentsNow = (configured = agentName(repoDir)) => installedAgents({ env: childEnv(), configured, binOf: (a) => binFor(a, runWith) });
  let modelsAt = 0;
  async function refreshModels() {
    if (!codexModels || Date.now() - modelsAt < MODELS_TTL || !agentsNow().includes('codex')) return;
    modelsAt = Date.now();
    if (!await readModels('codex', codexModels({ bin: binFor('codex', runWith), env: childEnv() }))) modelsAt = Date.now() - MODELS_TTL + MODELS_RETRY;
  }
  refreshModels().catch(() => {});
  const versions = versionReader(repoDir);
  const page = (root = appsNow()) => {
    refreshModels().catch(() => {});
    const agent = agentName(repoDir);
    return pageHook(launcher(listApps(root, { inline: true }), soloUrl, agent, agentsNow(agent), offeredModels(), versions()));
  };
  let mutating = false;
  const isBuilding = (id) => { try { return getBuild(repoOf(id), id).state === 'building'; } catch { return false; } };
  const deploy = { install: null, restart: 'idle' };
  let installAgain = null;
  const bootHost = watchHost && repoDir ? hostTree(repoDir) : null;
  const merges = new Map();
  const taken = new Set();
  const take = (id) => {
    if (merges.get(id) === 'merging') return false;
    taken.add(id);
    return true;
  };
  const withMerging = (list) => list.map((b) => (merges.has(b.id) ? { ...b, merging: true } : b));
  const busy = () => mutating || merges.size > 0 || deploy.install?.state === 'running';

  function maybeRestart() {
    if (deploy.restart === 'idle' && bootHost && hostTree(repoDir) !== bootHost) deploy.restart = 'waiting';
    if (deploy.restart !== 'waiting' || busy()) return;
    deploy.restart = restart() ? 'restarting' : 'manual';
  }

  const noticeFile = () => { try { return path.join(resolveRepo(repoDir).commonDir, 'agents-notice'); } catch { return null; } };
  function refreshAgentsAtBoot({ retryMs = AGENTS_RETRY } = {}) {
    if (!agents) return null;
    let a;
    try { a = agents({ root: repoDir }); } catch (e) { console.error(`agents: ${e.message}`); return null; }
    const changed = [[HOST_LABEL, a.host], [REINSTALL_LABEL, a.reinstall]].filter(([, s]) => s !== 'current' && s !== 'missing');
    for (const [label, s] of changed) console.log(`${label}: plist ${s}`);
    if (a.reinstall === 'running') setTimeout(() => refreshAgentsAtBoot({ retryMs }), retryMs).unref();
    const manual = changed.filter(([, s]) => s !== 'reloaded' && s !== 'running');
    const body = manual.length ? `${manual.map(([l, s]) => `${l} ${s}`).join(', ')}; run npm run setup -- --yes from the main checkout` : '';
    const file = noticeFile();
    let last = '';
    if (file) {
      try { last = readCommon(file); } catch {}
      if (body !== last) { try { if (body) writeNoFollow(file, body); else fs.rmSync(file, { force: true }); } catch {} }
    }
    if (body && body !== last) push({ id: `yolo-agents-${Date.now()}`, title: 'Agent needs setup', body, tag: 'yolo-agents', urgent: false });
    return a;
  }

  function startInstall(id) {
    if (deploy.install?.state === 'running') { installAgain = id; return; }
    deploy.install = { state: 'running', id, at: new Date().toISOString(), note: null };
    let log;
    try { log = path.join(resolveRepo(repoDir).commonDir, 'builds', `${id}.install.log`); } catch { log = path.join(repoDir, 'install.log'); }
    Promise.resolve().then(() => install({ repoDir, log })).catch((e) => ({ ok: false, note: String(e) })).then((r) => {
      deploy.install = { state: r?.ok ? 'ok' : 'failed', id, at: new Date().toISOString(), note: r?.note || null };
      if (installAgain) { const next = installAgain; installAgain = null; return startInstall(next); }
      maybeRestart();
    }).catch(() => {});
  }

  const settingsAt = runWith.home ? { home: runWith.home } : {};

  function autoMergeNow() {
    const { auto, apps } = readAutoMerge(settingsAt);
    const root = appsNow();
    return { auto, apps: Object.fromEntries(Object.entries(apps).filter(([dir]) => fs.existsSync(path.join(root, dir)))) };
  }

  async function mergeAndDeploy(opts) {
    const { id } = opts;
    if (merges.has(id)) throw new BuildError(`build ${id} is merging`);
    if (taken.has(id)) throw new BuildError(`build ${id} is busy`);
    merges.set(id, 'waiting');
    try {
      const rec = await merge({ ...opts, approval: opts.approval ?? null, paused: () => taken.has(id), onLock: () => merges.set(id, 'merging') });
      const need = deployNeeds(opts.cwd, rec);
      if (need.install) startInstall(rec.id);
      if (need.restart) deploy.restart = 'waiting';
      return rec;
    } finally { merges.delete(id); }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function mergeAfterRun(rec, { hold = true } = {}) {
    if (!autoMerge || !rec || rec.state !== 'pending') return rec;
    const end = Date.now() + MERGE_WAIT;
    while ((taken.has(rec.id) || merges.has(rec.id)) && Date.now() < end) await sleep(250);
    let repo;
    let cur;
    try { repo = repoOf(rec.id); cur = getBuild(repo, rec.id); } catch { return rec; }
    if (cur.state !== 'pending' || cur.tested !== rec.tested) return cur;
    try { return await mergeAndDeploy({ cwd: repo, id: rec.id, by: 'launcher', only: autoMerges, hold: hold ? (apps, stray) => !mayMerge(autoMergeNow(), apps, stray) : undefined, lockWait: MERGE_WAIT }); }
    catch (e) {
      if (e?.code === 'locked') { try { setNote({ cwd: repo, id: rec.id, note: 'merge skipped: host busy' }); } catch {} }
      try { return getBuild(repo, rec.id); } catch { return rec; }
    }
  }

  let notifyFailing = false;
  function push(payload) {
    if (!notifyUrl) return;
    Promise.resolve()
      .then(() => fetchImpl(notifyUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(NOTIFY_TIMEOUT) }))
      .then((r) => { if (!r.ok) throw new Error(`${r.status}`); notifyFailing = false; })
      .catch((e) => { if (!notifyFailing) console.error(`notify: ${notifyUrl}: ${e.message}`); notifyFailing = true; });
  }
  function notify(rec) {
    if (!notifyUrl || !rec || !NOTIFIED.has(rec.state)) return rec;
    if (rec.state === 'failed' && rec.note === STOPPED) return rec;
    const who = rec.app ? `: ${rec.app}` : '';
    const title = `${TITLES[rec.state]}${who}`;
    const text = rec.state === 'asking' ? rec.question?.q : rec.note === HELD_NOTE ? null : rec.note;
    const body = String(text || rec.request || rec.id).slice(0, 200);
    push({ id: `yolo-${rec.id}-${rec.state}`, title, body, tag: `yolo-${rec.id}`, urgent: rec.state === 'failed' });
    return rec;
  }

  const watching = new Map();
  const watch = (id, d) => {
    if (!id) return;
    const n = (watching.get(id) || 0) + d;
    if (n > 0) watching.set(id, n); else watching.delete(id);
  };

  async function whenFree(id, fn) {
    const end = Date.now() + MERGE_WAIT;
    while (mutating && Date.now() < end) await sleep(250);
    if (mutating) throw new BuildError('host busy');
    if (!take(id)) throw new BuildError('merging');
    mutating = true;
    try { return await fn(); } finally { mutating = false; taken.delete(id); }
  }

  const autos = (changes, kind) => changes.filter((c) => c.auto === kind).length;
  function sendBack(rec) {
    if (rec.state !== 'failed') return null;
    const changes = rec.changes || [];
    if (rec.taken.length) return autos(changes, 'taken') < TAKEN_TRIES ? { auto: 'taken', text: takenText(rec) } : null;
    const asked = changes.findLastIndex((c) => !c.auto);
    if (rec.checks.length) return autos(changes.slice(asked + 1), 'checks') < CHECKS_TRIES ? { auto: 'checks', text: checksText(rec) } : null;
    return null;
  }

  async function returnToAgent(rec) {
    const due = () => {
      try {
        const repo = repoOf(rec.id);
        const cur = getBuild(repo, rec.id);
        const send = !closed && deploy.restart !== 'restarting' && sendBack(cur);
        return send ? { repo, cur, send } : null;
      } catch { return null; }
    };
    const was = due();
    if (!was) return null;
    try {
      await waitGone(was.repo, rec.id, { home: runWith.home });
      return await whenFree(rec.id, () => {
        const now = due();
        return now && continueBuild({ cwd: now.repo, id: rec.id, ...now.send, model: now.cur.model || undefined, effort: now.cur.effort || undefined, by: 'launcher', ...runWith });
      });
    } catch (e) {
      console.error(`send back ${rec.id}: ${e.message}`);
      return null;
    }
  }

  const takesFollowUp = (b) => (Boolean(b.session) && b.state === 'pending') || (b.state === 'failed' && b.note !== STOPPED);
  const heldDue = (b) => takesFollowUp(b) && queue.items().some((i) => i.build === b.id);
  const paused = new Set();

  function pauseForConsent(rec) {
    if (!rec?.id || consented(settingsAt)) return false;
    try {
      const now = getBuild(repoOf(rec.id), rec.id);
      if (!sendBack(now) && !heldDue(now)) return false;
    } catch { return false; }
    paused.add(rec.id);
    return true;
  }

  function resume(id) {
    if (!paused.delete(id)) return;
    let rec = null;
    try { rec = getBuild(repoOf(id), id); } catch {}
    if (rec?.by === 'launcher' && isOpen(rec) && rec.state !== 'building') watchRun(Promise.resolve(rec), id);
  }

  async function deliverHeld(rec) {
    try {
      if (!rec || !rec.id) return null;
      const held = () => queue.items().filter((i) => i.build === rec.id);
      if (!held().length) return null;
      const repo = repoOf(rec.id);
      let current = null;
      try { current = getBuild(repo, rec.id); } catch {}
      if (current?.state === 'asking') return null;
      if (!current || !takesFollowUp(current)) {
        for (const i of held()) queue.unbind(i.id);
        return null;
      }
      for (const i of held()) if (!i.unlocked && needsUnlock(i)) queue.unbind(i.id);
      if (!held().length) return null;
      await waitGone(repo, rec.id, { home: runWith.home });
      let item = held()[0];
      try {
        const out = await whenFree(rec.id, () => {
          item = held()[0];
          if (!item) return null;
          placeAttach(repo, item.attach);
          return continueBuild({ cwd: repo, id: rec.id, text: item.text, model: item.model || undefined, effort: item.effort || undefined, attach: item.attach, by: 'launcher', ...runWith });
        });
        if (item) queue.remove(item.id);
        return out;
      } catch (e) {
        if (item && e.stored) queue.remove(item.id);
        else if (item && consented(settingsAt)) queue.unbind(item.id, e.message || String(e));
        return null;
      }
    } catch { return null; }
  }

  async function afterRun(rec) {
    if (pauseForConsent(rec)) return;
    const next = await returnToAgent(rec) || await deliverHeld(rec);
    if (next) return watchRun(next.done, rec.id);
    if (pauseForConsent(rec)) return;
    notify(await mergeAfterRun(rec));
  }

  function watchRun(done, id = null) {
    watch(id, 1);
    done.then(afterRun).catch(() => {}).finally(() => { watch(id, -1); maybeRestart(); pump(); });
  }

  const queue = createQueue(queuePath);
  let pumping = false;
  let closed = false;
  let queueTimer = null;
  function stillHeld(id) {
    if (watching.has(id)) return true;
    try { return ['building', 'asking'].includes(getBuild(repoOf(id), id).state); } catch { return false; }
  }

  function laneBusy(app) {
    const open = builds();
    return app ? open.some((r) => attached(r, app)) : open.some((r) => r.id === queue.yolo());
  }

  function laneApp(item) {
    const root = appsNow();
    if (!item.app || fs.existsSync(path.join(root, item.app))) return item.app;
    let all = [];
    try { all = history(); } catch {}
    const made = all.find((r) => r.slug === item.app && r.state === 'merged' && (r.apps || []).length);
    if (made && fs.existsSync(path.join(root, made.apps[0]))) {
      queue.retarget(item.id, made.apps[0]);
      return made.apps[0];
    }
    if (!endedInYolo(item.app, all)) return item.app;
    queue.retarget(item.id, null);
    return null;
  }

  function changesOfYolo(slug, all) {
    const live = liveApps();
    if (!live) return [];
    const mine = all.filter((r) => attached(r, slug));
    try {
      const moved = readBuilds(live);
      return mine.every((r) => !moved.has(r.id) && !r.app && !(r.apps || []).length) ? mine : [];
    } catch { return []; }
  }

  function endedInYolo(slug, all) {
    const mine = changesOfYolo(slug, all);
    return mine.length > 0 && !mine.some(isOpen);
  }

  function namesYolo(slug) {
    if (fs.existsSync(path.join(appsNow(), slug))) return false;
    try { return changesOfYolo(slug, history()).length > 0; } catch { return false; }
  }

  function watchQueue() {
    const waiting = queue.items().length > 0 || queue.unsaved() || paused.size > 0;
    if (waiting && !queueTimer) { queueTimer = setInterval(pump, queuePoll); queueTimer.unref(); }
    if (!waiting && queueTimer) { clearInterval(queueTimer); queueTimer = null; }
  }

  function neverRan(repo, id, e) {
    try {
      const rec = getBuild(repo, id);
      return rec.state === 'requested' ? transition(repo, rec, { state: 'failed', note: e.message }) : rec;
    } catch { return null; }
  }

  async function pump() {
    const started = [];
    if (!repoDir || pumping || closed) return started;
    queue.flush();
    if (!consented(settingsAt)) {
      watchQueue();
      return started;
    }
    for (const id of [...paused]) resume(id);
    pumping = true;
    try {
      const lanes = new Set();
      for (const item of queue.items()) {
        if (mutating || closed || deploy.restart === 'restarting') break;
        if (!queue.has(item.id)) continue;
        if (item.build) {
          if (stillHeld(item.build)) continue;
          queue.unbind(item.id);
        }
        const app = laneApp(item);
        if (!item.unlocked && needsUnlock({ app })) continue;
        if (lanes.has(app || '')) continue;
        lanes.add(app || '');
        if (laneBusy(app)) continue;
        mutating = true;
        try {
          const repo = app ? newAppRepo() : repoDir;
          placeAttach(repo, item.attach);
          const rec = await start({ cwd: repo, request: item.text, app: app || undefined, by: 'launcher' });
          queue.started(item.id, rec.id);
          let build = rec;
          try {
            const out = await run({ cwd: repo, id: rec.id, by: 'launcher', agent: item.agent || undefined, model: item.model || undefined, effort: item.effort || undefined, ask: item.ask === true, attach: item.attach, ...runWith, review: item.review || undefined });
            build = out.build;
            watchRun(out.done, rec.id);
          } catch (e) { build = notify(neverRan(repo, rec.id, e)) || rec; }
          started.push({ item, build });
        } catch (e) {
          queue.fail(item.id, e.message || String(e));
        } finally { mutating = false; }
      }
    } catch (e) {
      console.error(`queue: ${e.message}`);
    } finally {
      pumping = false;
      watchQueue();
      if (started.length) maybeRestart();
    }
    return started;
  }

  function builds() {
    if (!repoDir) return [];
    const live = liveApps();
    const read = (fn) => { try { return fn(); } catch { return []; } };
    if (!live) return read(() => openBuilds(repoDir));
    return [...read(() => openBuilds(live)), ...read(() => {
      const moved = readBuilds(live);
      return openBuilds(repoDir).filter((r) => !moved.has(r.id));
    })];
  }

  function history() {
    if (!repoDir) return [];
    const live = liveApps();
    if (!live) return historyBuilds(repoDir);
    const own = historyBuilds(live, { limit: Infinity });
    const moved = new Set(own.map((r) => r.id));
    return [...own, ...historyBuilds(repoDir, { limit: Infinity }).filter((r) => !moved.has(r.id)).map((r) => ({ ...r, inYolo: true }))]
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
      .slice(0, HISTORY_MAX);
  }

  function allowedOrigin(req) {
    const origin = req.headers.origin;
    if (origin === undefined) return null;
    if (origin === 'yolo://local') return origin;
    const host = normHost(req.headers.host);
    if (host && (origin === `http://${host}` || origin === `https://${host}`)) return origin;
    return false;
  }

  function cors(req) {
    const origin = allowedOrigin(req);
    return origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
  }

  const named = new Set();
  function noteRefusal(req, pathname) {
    const origin = String(req.headers.origin).slice(0, 120);
    if (named.has(origin) || named.size >= 50) return;
    named.add(origin);
    console.log(`no CORS grant for origin ${origin} on ${req.method} ${pathname}`);
  }

  async function identify(req, { report = false } = {}) {
    const addr = canonicalIP(remoteAddress(req));
    const login = addr && isTailnetIP(addr) ? await tailnet.login(addr) : null;
    const local = login === null;
    let owner = null;
    let ok;
    if (local) ok = bearerMatches(req.headers.authorization, readToken(tokenPath));
    else {
      owner = await tailnet.owner();
      ok = !!owner && login.toLowerCase() === owner.toLowerCase();
    }
    if (!report) return { ok, login, local };
    if (local) owner = await tailnet.owner();
    return { ok, owner, login, local, listeners: [...listeners] };
  }

  async function unauthorized(req, res) {
    const refused = await bearerRefusal(req);
    if (!refused) return null;
    json(res, refused.status, { ok: false, error: refused.error }, cors(req));
    return true;
  }

  const bearerRefusal = async (req) => (await bearerCaller(req)).refused ?? null;

  async function bearerCaller(req) {
    const header = req.headers.authorization;
    const hostOk = bearerMatches(header, readToken(tokenPath));
    const addr = canonicalIP(remoteAddress(req));
    const peer = !!addr && isTailnetIP(addr) && !ownAddress(req, addr);
    const unauth = { refused: { status: 401, error: 'unauthorized' } };
    if (!peer) return hostOk ? { device: null } : unauth;
    if (hostOk || typeof header !== 'string' || !/^Bearer\s+\S+\s*$/i.test(header)) return unauth;
    const node = typeof tailnet.node === 'function' ? await tailnet.node(addr) : null;
    if (!node) return { refused: { status: 503, error: 'node unknown, retry' } };
    let device;
    try { device = deviceForBearer(header, { node, dir: devicesDir }); } catch { return { refused: { status: 500, error: 'devices unreadable' } }; }
    return device ? { device } : { refused: { status: 401, error: 'device' } };
  }

  let syncFile = null;
  function markSynced() {
    if (!repoDir) return;
    try {
      syncFile ??= path.join(resolveRepo(repoDir).commonDir, SYNC_FILE);
      writeNoFollow(syncFile, `${new Date().toISOString()}\n`);
    } catch {}
  }

  async function markPairedSync(req) {
    const addr = canonicalIP(remoteAddress(req));
    if (!repoDir || !addr || !isTailnetIP(addr) || ownAddress(req, addr) || typeof tailnet.node !== 'function') return;
    try {
      const node = await tailnet.node(addr);
      if (!node || !deviceForNode(node, { dir: devicesDir })) return;
      markSynced();
      if (req.socket?.encrypted && nativeShell(req, 'GET')) markSecure(node, { dir: devicesDir });
    } catch {}
  }

  function nativeShell(req, method = 'POST') {
    const sec = Object.keys(req.headers).some((h) => h.startsWith('sec-fetch-'));
    return req.method === method && req.headers.origin === undefined && req.headers['x-yolo-shell'] === '1' && !sec;
  }

  async function hostToken(req, res) {
    if (!nativeShell(req)) return json(res, 403, { ok: false, error: 'forbidden' });
    const who = await identify(req);
    if (who.local) return json(res, 404, { ok: false, error: 'not found' });
    if (!who.ok) return json(res, 401, { ok: false, error: 'unauthorized' });
    markSynced();
    return json(res, 409, { ok: false, error: 'pair' });
  }

  async function pairRoute(req, res) {
    if (!nativeShell(req)) return json(res, 403, { ok: false, error: 'forbidden' });
    const who = await identify(req);
    if (who.local) return json(res, 404, { ok: false, error: 'not found' });
    if (!who.ok) return json(res, 401, { ok: false, error: 'unauthorized' });
    const parsed = await readJson(req, 1024);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' });
    if (parsed.status || typeof parsed.body.code !== 'string') return json(res, 400, { ok: false, error: 'bad code' });
    const { code, key = null } = parsed.body;
    const node = typeof tailnet.node === 'function' ? await tailnet.node(remoteAddress(req)) : null;
    if (!node) return json(res, 503, { ok: false, error: 'node unknown, retry' });
    try {
      const d = redeemPairing({ code, node, key, dir: devicesDir });
      return json(res, 200, { ok: true, token: d.token, id: d.id, name: d.name });
    } catch (e) {
      if (e instanceof PairError && e.code === 'key') return json(res, 400, { ok: false, error: 'bad key' });
      if (e instanceof PairError && e.code === 'none') return json(res, 410, { ok: false, error: 'no code' });
      if (e instanceof PairError && e.code === 'spent') return json(res, 410, { ok: false, error: 'spent' });
      if (e instanceof PairError && e.code === 'bad') return json(res, 401, { ok: false, error: 'wrong code' });
      console.error(`pair: ${e.code || 'error'}`);
      return json(res, 500, { ok: false, error: 'pairing failed' });
    }
  }

  async function deviceRoute(req, res) {
    if (!nativeShell(req)) return json(res, 403, { ok: false, error: 'forbidden' });
    const who = await identify(req);
    if (who.local) return json(res, 404, { ok: false, error: 'not found' });
    if (!who.ok) return json(res, 401, { ok: false, error: 'unauthorized' });
    const header = req.headers.authorization;
    if (typeof header !== 'string' || !/^Bearer\s+\S+\s*$/i.test(header)) return json(res, 400, { ok: false, error: 'no bearer' });
    const node = typeof tailnet.node === 'function' ? await tailnet.node(remoteAddress(req)) : null;
    if (!node) return json(res, 503, { ok: false, error: 'node unknown, retry' });
    let device;
    try { device = deviceForBearer(header, { node, dir: devicesDir }); } catch { return json(res, 500, { ok: false, error: 'devices unreadable' }); }
    return device ? json(res, 200, { ok: true }) : json(res, 401, { ok: false, error: 'device' });
  }

  async function consentRoute(req, res) {
    if (!nativeShell(req) || req.headers['x-yolo-build'] !== '1') return json(res, 403, { ok: false, error: 'forbidden' });
    const { refused, device } = await bearerCaller(req);
    if (refused) return json(res, refused.status, { ok: false, error: refused.error });
    if (!device) return json(res, 403, { ok: false, error: 'not a paired phone' });
    const parsed = await readJson(req, 1024);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' });
    if (parsed.status) return json(res, 400, { ok: false, error: 'bad JSON' });
    try {
      recordConsent({ version: parsed.body.version, by: 'phone', ...settingsAt });
    } catch (e) {
      if (e.code === 'version') return json(res, 409, { ok: false, error: 'version' });
      console.error(`consent: ${e.message}`);
      return json(res, 500, { ok: false, error: 'consent not saved' });
    }
    json(res, 200, { ok: true });
    pump();
  }

  function json(res, status, body, extra = {}) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    });
    res.end(JSON.stringify(body));
  }

  async function mutate(req, res, id, fn) {
    if (!repoDir || !DIR_RE.test(id)) return send(res, 404, 'text/plain', 'Not found', cors(req));
    if (allowedOrigin(req) === false || req.headers['x-yolo-build'] !== '1') return json(res, 403, { ok: false, error: 'forbidden' }, cors(req));
    if (await unauthorized(req, res)) return;
    const h = cors(req);
    if (deploy.restart === 'restarting') return json(res, 409, { ok: false, error: 'host restarting' }, h);
    if (mutating || isBuilding(id)) return json(res, 409, { ok: false, error: 'busy' }, h);
    if (!take(id)) return json(res, 409, { ok: false, error: 'merging' }, h);
    mutating = true;
    try {
      json(res, 200, { ok: true, build: await fn({ cwd: repoOf(id), id, by: 'launcher' }) }, h);
    } catch (e) {
      if (e instanceof BuildError) json(res, e.code === 'unknown' ? 404 : 409, { ok: false, error: e.message }, h);
      else json(res, 500, { ok: false, error: e.message }, h);
    } finally { mutating = false; taken.delete(id); maybeRestart(); pump(); }
  }

  const approvals = createApprovals();
  const unlocks = createUnlocks();

  async function unlockRoute(req, res) {
    if (!repoDir) return json(res, 404, { ok: false, error: 'not found' });
    if (!nativeShell(req) || req.headers['x-yolo-build'] !== '1') return json(res, 403, { ok: false, error: 'forbidden' });
    const { refused, device } = await bearerCaller(req);
    if (refused) return json(res, refused.status, { ok: false, error: refused.error });
    if (!device) return json(res, 409, { ok: false, error: PHONE_ONLY });
    if (!deviceKey(device.id, { dir: devicesDir })) return json(res, 409, { ok: false, error: 'no key' });
    json(res, 200, { ok: true, ...unlocks.issue({ device: device.id }) });
  }

  async function withUnlock(req, given, act) {
    const { device } = await bearerCaller(req);
    if (!device) throw new BuildError(PHONE_ONLY);
    const taken = unlocks.take({ nonce: given?.nonce, signature: given?.signature, device: device.id, key: deviceKey(device.id, { dir: devicesDir }) });
    if (!taken) throw new BuildError(UNLOCK_DUE, 'unlock');
    try { return await act(); } catch (e) {
      if (!e.stored) taken.giveBack();
      throw e;
    }
  }

  const refusal = (e) => ({ ok: false, error: e.message, ...(e.code === 'unlock' ? { unlock: true } : {}) });

  const offered = (rec, answer, attach) => !attach.length && rec.state === 'asking' && (rec.question?.options || []).includes(answer);

  async function approvalRoute(req, res, id) {
    if (!repoDir || !DIR_RE.test(id)) return json(res, 404, { ok: false, error: 'not found' });
    if (!nativeShell(req) || req.headers['x-yolo-build'] !== '1') return json(res, 403, { ok: false, error: 'forbidden' });
    const { refused, device } = await bearerCaller(req);
    if (refused) return json(res, refused.status, { ok: false, error: refused.error });
    try {
      const scope = await approvalScope(repoOf(id), id);
      if (!scope.needed) return json(res, 200, { ok: true, needed: false });
      if (!device) return json(res, 409, { ok: false, error: approvalText(id) });
      if (!deviceKey(device.id, { dir: devicesDir })) return json(res, 409, { ok: false, error: 'no key' });
      return json(res, 200, { ok: true, needed: true, ...approvals.issue({ ...scope, device: device.id, id }) });
    } catch (e) {
      return json(res, e.code === 'unknown' ? 404 : e instanceof BuildError ? 409 : 500, { ok: false, error: e.message });
    }
  }

  function redeemApproval(device, id, given) {
    if (!given || typeof given !== 'object' || !device) return null;
    const key = deviceKey(device.id, { dir: devicesDir });
    return key && approvals.redeem({ nonce: given.nonce, signature: given.signature, device: device.id, key, id });
  }

  async function mergeRoute(req, res, id) {
    if (!repoDir || !DIR_RE.test(id)) return send(res, 404, 'text/plain', 'Not found', cors(req));
    if (allowedOrigin(req) === false || req.headers['x-yolo-build'] !== '1') return json(res, 403, { ok: false, error: 'forbidden' }, cors(req));
    const { refused, device } = await bearerCaller(req);
    if (refused) return json(res, refused.status, { ok: false, error: refused.error }, cors(req));
    const h = cors(req);
    const parsed = await readJson(req, 4096);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' }, h);
    const given = parsed.body?.approval;
    if (deploy.restart === 'restarting') return json(res, 409, { ok: false, error: 'host restarting' }, h);
    if (isBuilding(id)) return json(res, 409, { ok: false, error: 'busy' }, h);
    if (merges.has(id)) return json(res, 409, { ok: false, error: 'merging' }, h);
    if (taken.has(id)) return json(res, 409, { ok: false, error: 'busy' }, h);
    try {
      const approval = redeemApproval(device, id, given);
      if (given && !approval) return json(res, 409, { ok: false, error: 'approval refused, try again' }, h);
      if (!approval && (await approvalScope(repoOf(id), id)).needed) return json(res, 409, { ok: false, error: approvalText(id), approve: true }, h);
      json(res, 200, { ok: true, build: await mergeAndDeploy({ cwd: repoOf(id), id, by: 'launcher', approval }) }, h);
    } catch (e) {
      if (e.code === 'approval') json(res, 409, { ok: false, error: e.message, approve: true }, h);
      else if (e instanceof BuildError) json(res, e.code === 'unknown' ? 404 : 409, { ok: false, error: e.message }, h);
      else json(res, 500, { ok: false, error: e.message }, h);
    } finally { maybeRestart(); pump(); }
  }

  async function readJson(req, limit = 64 * 1024) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > limit) return { status: 413 };
      chunks.push(c);
    }
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 400 };
      return { body };
    } catch { return { status: 400 }; }
  }

  async function launch(req, res, id, setup) {
    if (!repoDir || (id !== null && !DIR_RE.test(id))) return send(res, 404, 'text/plain', 'Not found', cors(req));
    if (allowedOrigin(req) === false || req.headers['x-yolo-build'] !== '1') return json(res, 403, { ok: false, error: 'forbidden' }, cors(req));
    if (await unauthorized(req, res)) return;
    const h = cors(req);
    const parsed = await readJson(req);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' }, h);
    if (parsed.status) return json(res, 400, { ok: false, error: 'bad JSON' }, h);
    const { body } = parsed;
    if (!consented(settingsAt)) return json(res, 409, { ok: false, error: CONSENT_DUE }, h);
    if (id !== null && isBuilding(id)) return json(res, 409, { ok: false, error: 'busy' }, h);
    if (mutating) return json(res, 409, { ok: false, error: 'busy' }, h);
    if (deploy.restart === 'restarting') return json(res, 409, { ok: false, error: 'host restarting' }, h);
    if (id !== null && !take(id)) return json(res, 409, { ok: false, error: 'merging' }, h);
    mutating = true;
    try {
      const out = await setup(body);
      if (typeof out === 'string') return json(res, 400, { ok: false, error: out }, h);
      const { build, done } = out;
      watchRun(done, build.id);
      json(res, 200, { ok: true, build }, h);
    } catch (e) {
      if (e instanceof BuildError) json(res, e.code === 'unknown' ? 404 : 409, refusal(e), h);
      else json(res, 500, { ok: false, error: e.message }, h);
    } finally { mutating = false; if (id !== null) taken.delete(id); maybeRestart(); }
  }

  async function restoreRoute(req, res, id) {
    if (!repoDir || !DIR_RE.test(id)) return send(res, 404, 'text/plain', 'Not found', cors(req));
    if (allowedOrigin(req) === false || req.headers['x-yolo-build'] !== '1') return json(res, 403, { ok: false, error: 'forbidden' }, cors(req));
    if (await unauthorized(req, res)) return;
    const h = cors(req);
    const parsed = await readJson(req);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' }, h);
    if (parsed.status) return json(res, 400, { ok: false, error: 'bad JSON' }, h);
    const bad = text(parsed.body.app, 'app');
    if (bad) return json(res, 400, { ok: false, error: bad }, h);
    if (deploy.restart === 'waiting' || deploy.restart === 'restarting') return json(res, 409, { ok: false, error: 'host restarting' }, h);
    if (mutating || merges.size) return json(res, 409, { ok: false, error: 'busy' }, h);
    mutating = true;
    try {
      const rec = await restore({ cwd: repoOf(id), id, app: parsed.body.app, by: 'launcher' });
      json(res, 200, { ok: true, build: rec }, h);
      setTimeout(() => { mergeAfterRun(rec, { hold: false }).catch(() => {}).finally(maybeRestart); }, 0);
    } catch (e) {
      if (e instanceof BuildError) json(res, e.code === 'unknown' ? 404 : 409, { ok: false, error: e.message }, h);
      else json(res, 500, { ok: false, error: e.message }, h);
    } finally { mutating = false; maybeRestart(); }
  }

  async function admit(req, res) {
    if (!repoDir) { send(res, 404, 'text/plain', 'Not found', cors(req)); return null; }
    if (allowedOrigin(req) === false || req.headers['x-yolo-build'] !== '1') { json(res, 403, { ok: false, error: 'forbidden' }, cors(req)); return null; }
    if (await unauthorized(req, res)) return null;
    return cors(req);
  }

  async function reviewRoute(req, res) {
    const at = settingsAt;
    const soon = REVIEW_KNOWN.filter((l) => !REVIEW_LEVELS.includes(l));
    const answer = (h) => json(res, 200, { ok: true, level: readLevel(at), levels: REVIEW_LEVELS, soon }, h);
    if (req.method === 'GET') return answer(cors(req));
    const h = await admit(req, res);
    if (!h) return;
    const parsed = await readJson(req, 1024);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' }, h);
    if (parsed.status) return json(res, 400, { ok: false, error: 'bad JSON' }, h);
    try {
      writeLevel(parsed.body.level, at);
    } catch (e) {
      if (e.code === 'level') return json(res, 400, { ok: false, error: 'bad level' }, h);
      return json(res, 500, { ok: false, error: e.code === 'link' ? 'review file is not a regular file' : 'level not saved' }, h);
    }
    answer(h);
  }

  async function autoMergeRoute(req, res) {
    const answer = (h) => json(res, 200, { ok: true, ...autoMergeNow() }, h);
    if (req.method === 'GET') return answer(cors(req));
    const h = await admit(req, res);
    if (!h) return;
    const parsed = await readJson(req, 1024);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' }, h);
    if (parsed.status) return json(res, 400, { ok: false, error: 'bad JSON' }, h);
    const { auto, app } = parsed.body;
    if (app !== undefined && (typeof app !== 'string' || !DIR_RE.test(app) || !fs.existsSync(path.join(appsNow(), app)))) return json(res, 400, { ok: false, error: 'bad app' }, h);
    try {
      writeAutoMerge(auto, { app: app ?? null, ...settingsAt });
    } catch (e) {
      if (e.code === 'value') return json(res, 400, { ok: false, error: 'bad value' }, h);
      return json(res, 500, { ok: false, error: e.code === 'link' ? 'auto-merge file is not a regular file' : 'setting not saved' }, h);
    }
    answer(h);
  }

  let briefRepo;
  function briefRepoDir() {
    if (briefRepo === undefined) { try { briefRepo = resolveRepo(repoDir).repoDir; } catch { briefRepo = null; } }
    return briefRepo;
  }

  async function briefRoute(req, res) {
    if (req.method === 'PUT' && !nativeShell(req, 'PUT')) return json(res, 403, { ok: false, error: 'forbidden' }, cors(req));
    const h = await admit(req, res);
    if (!h) return;
    const dir = briefRepoDir();
    if (!dir) return json(res, 404, { ok: false, error: 'no repo' }, h);
    const home = runWith.home || os.homedir();
    const answer = (status = 200, extra = {}) => {
      const b = readBrief(dir, { home });
      json(res, status, { ok: status === 200, ...extra, core: b.core, owner: b.body, hash: b.hash, max: BRIEF_MAX }, h);
    };
    if (req.method === 'GET') return answer();
    const parsed = await readJson(req, BRIEF_BODY_CAP);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' }, h);
    if (parsed.status) return json(res, 400, { ok: false, error: 'bad JSON' }, h);
    if (typeof parsed.body.base !== 'string') return json(res, 400, { ok: false, error: 'base must be a string' }, h);
    if (readBrief(dir, { home }).hash !== parsed.body.base) return answer(409, { error: 'notes changed' });
    try {
      writeOwnerBrief(parsed.body.owner, { home });
    } catch (e) {
      if (e.code === 'type') return json(res, 400, { ok: false, error: 'owner must be a string' }, h);
      if (e.code === 'size') return json(res, 413, { ok: false, error: `notes are over ${BRIEF_MAX} characters` }, h);
      return json(res, 500, { ok: false, error: e.code === 'link' ? 'notes file is not a regular file' : 'notes not saved' }, h);
    }
    answer();
  }

  async function stopRoute(req, res, id) {
    if (!repoDir || !DIR_RE.test(id)) return send(res, 404, 'text/plain', 'Not found', cors(req));
    const h = await admit(req, res);
    if (!h) return;
    let repo;
    let rec;
    try { repo = repoOf(id); rec = getBuild(repo, id); } catch (e) { return json(res, 404, { ok: false, error: e.message }, h); }
    if (rec.state !== 'building') return json(res, 409, { ok: false, error: 'not building' }, h);
    try {
      json(res, 200, { ok: true, build: stopRun(repo, id, STOPPED, { home: runWith.home }) }, h);
    } catch (e) { json(res, 500, { ok: false, error: e.message }, h); }
  }

  async function enqueue(req, res) {
    const h = await admit(req, res);
    if (!h) return;
    const parsed = await readJson(req);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' }, h);
    if (parsed.status) return json(res, 400, { ok: false, error: 'bad JSON' }, h);
    const b = parsed.body;
    const app = optStr(b.app) ?? null;
    const bad = text(b.text, 'text') || (app !== null && text(app, 'app')) || runOpts(b);
    if (bad) return json(res, 400, { ok: false, error: bad }, h);
    const heldFor = optStr(b.build) ?? null;
    if (heldFor !== null && (typeof heldFor !== 'string' || !DIR_RE.test(heldFor))) return json(res, 400, { ok: false, error: 'bad build' }, h);
    const attach = attachIds(b);
    if (!attach) return json(res, 400, { ok: false, error: 'bad attach' }, h);
    const body = b.text.trim();
    if (!body) return json(res, 400, { ok: false, error: 'text is empty' }, h);
    if (!SLUG_RE.test(app || slugify(body.split(/\s+/).slice(0, 4).join(' ')))) {
      return json(res, 400, { ok: false, error: app ? `bad app slug: ${app}` : 'the first words need a letter or a digit' }, h);
    }
    if (!consented(settingsAt)) return json(res, 409, { ok: false, error: CONSENT_DUE }, h);
    if (queue.full()) return json(res, 409, { ok: false, error: 'queue full' }, h);
    let agent = optStr(b.agent) ?? null;
    if (heldFor) { try { agent = getBuild(repoOf(heldFor), heldFor).agent || DEFAULT_AGENT; } catch {} }
    const build = heldFor && isBuilding(heldFor) ? heldFor : null;
    const unlocked = needsUnlock({ app, build });
    const add = () => queue.add({
      text: body, app, agent, model: optStr(b.model) ?? null, effort: optStr(b.effort) ?? null,
      ask: typeof b.ask === 'boolean' ? b.ask : null, attach, build,
      review: b.review ?? null, unlocked,
    });
    let item;
    try { item = unlocked ? await withUnlock(req, b.unlock, add) : add(); } catch (e) {
      return json(res, e instanceof BuildError ? 409 : 500, refusal(e), h);
    }
    const mine = (await pump()).find((s) => s.item.id === item.id);
    watchQueue();
    json(res, 200, { ok: true, build: mine ? mine.build : null, item: mine ? null : queued().find((i) => i.id === item.id) || null }, h);
  }

  function queued() {
    const items = queue.items().map(({ unlocked, ...i }) => ({ ...i, locked: !unlocked && needsUnlock(i) }));
    return items.length && !consented(settingsAt) ? items.map((i) => ({ ...i, error: CONSENT_DUE })) : items;
  }

  async function unlockQueued(req, res, id) {
    const h = await admit(req, res);
    if (!h) return;
    const parsed = await readJson(req, 4096);
    if (parsed.status === 413) return json(res, 413, { ok: false, error: 'body too large' }, h);
    if (parsed.status) return json(res, 400, { ok: false, error: 'bad JSON' }, h);
    if (!queue.has(id)) return json(res, 404, { ok: false, error: `no queued item ${id}` }, h);
    try {
      await withUnlock(req, parsed.body.unlock, () => {
        if (!queue.unlock(id)) throw new BuildError(`no queued item ${id}`);
      });
    } catch (e) {
      return json(res, e instanceof BuildError ? 409 : 500, refusal(e), h);
    }
    await pump();
    json(res, 200, { ok: true }, h);
  }

  async function dequeue(req, res, id) {
    const h = await admit(req, res);
    if (!h) return;
    const heldFor = queue.items().find((i) => i.id === id)?.build;
    if (!queue.remove(id)) return json(res, 404, { ok: false, error: `no queued item ${id}` }, h);
    resume(heldFor);
    watchQueue();
    json(res, 200, { ok: true }, h);
  }

  const optStr = (v) => (v === undefined || v === null || v === '' ? undefined : v);
  const text = (v, what) => (typeof v !== 'string' ? `${what} must be a string` : /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v) ? `${what} has control characters` : null);
  const MODEL_RE = /^[a-z0-9][a-z0-9.\-[\]]{0,63}$/i;
  const runOpts = (b) => {
    if (optStr(b.agent) !== undefined && (typeof b.agent !== 'string' || !agentsNow().includes(b.agent))) return 'bad agent';
    if (b.model !== undefined && b.model !== null && (typeof b.model !== 'string' || !MODEL_RE.test(b.model))) return 'bad model';
    if (optStr(b.effort) !== undefined && !EFFORTS.includes(b.effort)) return 'bad effort';
    if (b.ask !== undefined && b.ask !== null && typeof b.ask !== 'boolean') return 'bad ask';
    if (b.review !== undefined && !REVIEW_LEVELS.includes(b.review)) return 'bad review';
    return null;
  };
  function attachIds(b) {
    try {
      const found = new Set(repos().flatMap((repo) => attachFiles(repo, b.attach, { drop: true })).map((f) => f.id));
      const ids = [...new Set(b.attach ?? [])];
      return ids.every((id) => found.has(id)) ? ids : null;
    } catch { return null; }
  }

  function readAttach(id) {
    for (const repo of repos()) {
      try {
        const fd = openNoFollow(path.join(attachDir(repo), id), fs.constants.O_RDONLY);
        try { return fs.readFileSync(fd); } finally { fs.closeSync(fd); }
      } catch {}
    }
    return null;
  }

  function placeAttach(repo, ids) {
    for (const id of new Set(ids)) {
      if (attachFiles(repo, [id], { drop: true }).length) continue;
      const body = readAttach(id);
      if (body) saveAttach(repo, id.split('.')[1], body, { id });
    }
  }

  async function attachRoute(req, res) {
    const h = await admit(req, res);
    if (!h) return;
    const close = { ...h, Connection: 'close' };
    const ext = ATTACH_TYPES[String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()];
    if (!ext) return json(res, 415, { ok: false, error: 'not an image type' }, close);
    const tooLarge = () => {
      json(res, 413, { ok: false, error: 'image too large' }, h);
      let extra = 0;
      req.on('data', (c) => { extra += c.length; if (extra > ATTACH_DRAIN) req.destroy(); });
      req.on('error', () => {});
      req.resume();
      setTimeout(() => req.destroy(), ATTACH_DRAIN_MS).unref();
    };
    if (Number(req.headers['content-length']) > ATTACH_LIMIT) return tooLarge();
    const buf = await new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        req.off('data', onData);
        resolve(v);
      };
      const onData = (c) => {
        size += c.length;
        if (size > ATTACH_LIMIT) { req.pause(); finish('large'); } else chunks.push(c);
      };
      req.on('data', onData);
      req.on('end', () => finish(Buffer.concat(chunks)));
      req.on('error', () => finish(null));
      req.on('close', () => finish(null));
    });
    if (buf === 'large') return tooLarge();
    if (!buf) return;
    if (!MAGIC[ext](buf)) return json(res, 400, { ok: false, error: 'not an image' }, h);
    try {
      json(res, 200, { ok: true, id: saveAttach(repoDir, ext, buf) }, h);
    } catch (e) { json(res, 500, { ok: false, error: e.message }, h); }
  }

  function serveAttach(req, res, id) {
    const h = cors(req);
    if (!repoDir || !ATTACH_RE.test(id)) return send(res, 404, 'text/plain', 'Not found', h);
    const body = readAttach(id);
    if (!body) return send(res, 404, 'text/plain', 'Not found', h);
    send(res, 200, ATTACH_MIME[id.split('.')[1]], body, { ...h, 'Cache-Control': 'private, max-age=86400' });
  }

  function send(res, status, type, body, extra = {}) {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    });
    res.end(body);
  }

  const hostsIn = (appsRoot, dir) => {
    const body = readNoFollow(path.join(appsRoot, dir, 'manifest.json'));
    return body ? grantsOf(strictManifest(body.toString('utf8'))).hosts : [];
  };

  function serveApp(res, pathname, urlBase = '/a', appsRoot = appsNow(), hostsOf = (dir) => hostsIn(appsRoot, dir)) {
    const m = /^\/a\/([^/]+)(\/.*)?$/.exec(pathname);
    if (!m) return send(res, 404, 'text/plain', 'Not found');
    const dir = m[1];
    if (!DIR_RE.test(dir)) return send(res, 404, 'text/plain', 'Not found');
    if (m[2] === undefined) {
      res.writeHead(301, { Location: `${urlBase}/${dir}/`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end();
    }
    let rel;
    try { rel = decodeURIComponent(m[2]); } catch { return send(res, 400, 'text/plain', 'Bad request'); }
    if (rel.includes('\0')) return send(res, 400, 'text/plain', 'Bad request');
    if (rel.split('/').some((seg) => seg.startsWith('.'))) return send(res, 404, 'text/plain', 'Not found');
    if (rel.endsWith('/')) rel += 'index.html';
    const appRoot = path.join(appsRoot, dir);
    const file = path.resolve(appRoot, '.' + rel);
    if (file !== appRoot && !file.startsWith(appRoot + path.sep)) return send(res, 403, 'text/plain', 'Forbidden');
    if (APP_PRIVATE.includes(path.relative(appRoot, file).split(path.sep)[0].toLowerCase())) return send(res, 404, 'text/plain', 'Not found');
    const real = appFile(appsRoot, dir, rel);
    const body = real && readNoFollow(real);
    if (!body) return send(res, 404, 'text/plain', 'Not found');
    const type = MIME[path.extname(real).toLowerCase()] || 'application/octet-stream';
    send(res, 200, type, body, { 'Content-Security-Policy': pagePolicy(hostsOf(dir)) });
  }

  function serveLog(req, res, id) {
    if (!repoDir || !DIR_RE.test(id)) return send(res, 404, 'text/plain', 'Not found', cors(req));
    const rec = builds().find((b) => b.id === id) || history().find((b) => b.id === id);
    if (!rec) return send(res, 404, 'text/plain', 'Not found', cors(req));
    const q = new URL(req.url, 'http://x').searchParams.get('lines');
    const limit = Math.min(200, Math.max(1, Number(q) || LOG_LINES));
    const text = readTail(logPath(repoOf(id), id), LOG_TAIL);
    json(res, 200, { id, state: rec.state, ...summarize(text, { limit, root: rec.worktree || '' }) }, cors(req));
  }

  let streams = 0;
  function serveStream(req, res, id) {
    if (!repoDir || !DIR_RE.test(id)) return send(res, 404, 'text/plain', 'Not found', cors(req));
    let repo = repoDir;
    const find = () => { try { return getBuild(repo, id); } catch { return null; } };
    try { repo = repoOf(id); } catch {}
    const rec = find();
    if (!rec) return send(res, 404, 'text/plain', 'Not found', cors(req));
    if (streams >= STREAM_MAX) return send(res, 503, 'text/plain', 'Too many streams', cors(req));
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...cors(req) });
    if (req.method === 'HEAD') return res.end();
    streams++;
    res.once('close', () => { streams--; });
    const file = logPath(repo, id);
    let offset = 0;
    let skipping = false;
    try {
      const fd = openNoFollow(file, fs.constants.O_RDONLY);
      try {
        offset = Math.max(0, fs.fstatSync(fd).size - LOG_TAIL);
        if (offset > 0) {
          const b = Buffer.alloc(1);
          fs.readSync(fd, b, 0, 1, offset - 1);
          skipping = b[0] !== 0x0a;
        }
      } finally { fs.closeSync(fd); }
    } catch {}
    const feed = createSummarizer({ root: rec.worktree || '', resumed: offset > 0 });
    const decoder = new StringDecoder('utf8');
    const frame = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const readNew = () => {
      let fd = null;
      try {
        fd = openNoFollow(file, fs.constants.O_RDONLY);
        const size = fs.fstatSync(fd).size;
        const n = Math.min(Math.max(0, size - offset), STREAM_READ);
        if (n > 0) {
          const buf = Buffer.alloc(n);
          const got = fs.readSync(fd, buf, 0, n, offset);
          offset += got;
          let text = decoder.write(buf.subarray(0, got));
          if (skipping) {
            const nl = text.indexOf('\n');
            text = nl < 0 ? '' : text.slice(nl + 1);
            skipping = nl < 0;
          }
          for (const l of feed.push(text)) frame({ t: 'line', ...l });
        }
        return offset >= size;
      } catch { return true; } finally { if (fd !== null) { try { fs.closeSync(fd); } catch {} } }
    };
    let closed = false;
    let state = null;
    let since = null;
    let timer = null;
    let ping = null;
    const stop = () => { closed = true; clearInterval(timer); clearInterval(ping); };
    const finish = () => {
      for (const l of feed.end()) frame({ t: 'line', ...l });
      frame({ t: 'end' });
      stop();
      res.end();
    };
    const tick = (first = false) => {
      if (closed) return;
      try {
        const now = find();
        if (res.writableLength > STREAM_BUFFER) return;
        let all = readNew();
        for (let i = 0; first && !all && i < STREAM_FIRST; i++) all = readNew();
        if (now && now.state !== state) {
          state = now.state;
          frame({ t: 'state', state, note: now.note ?? null });
        }
        if (now && now.state === 'building') { since = null; return; }
        since ??= Date.now();
        if (all && (first || !now || !runGroup(id, { home: runWith.home }) || Date.now() - since >= STREAM_LINGER)) finish();
      } catch { stop(); try { res.end(); } catch {} }
    };
    res.on('close', stop);
    tick(true);
    if (closed) return;
    timer = setInterval(tick, STREAM_POLL);
    ping = setInterval(() => { if (!closed) res.write(': ping\n\n'); }, STREAM_PING);
    timer.unref();
    ping.unref();
  }

  function servePreview(res, pathname, at = null) {
    const m = /^\/preview\/([^/]+)(\/a\/.*)$/.exec(pathname);
    if (!m || !DIR_RE.test(m[1])) return send(res, 404, 'text/plain', 'Not found');
    const b = builds().find((x) => x.id === m[1]);
    if (!b || typeof b.worktree !== 'string') return send(res, 404, 'text/plain', 'Not found');
    let wt;
    let repo;
    try {
      repo = repoOf(b.id);
      wt = fs.realpathSync(b.worktree);
      if (!fs.statSync(wt).isDirectory()) throw new Error('not a dir');
      const [main, ...linked] = worktrees(repo);
      if (wt === main || !linked.includes(wt)) throw new Error('not a linked worktree');
    } catch { return send(res, 404, 'text/plain', 'Not found'); }
    const man = /^\/a\/([a-z0-9-]+)\/manifest\.json$/i.exec(m[2]);
    if (man) {
      const asksAt = b.asksAt ?? b.tested;
      if (b.state !== 'pending' || typeof asksAt !== 'string' || !/^[0-9a-f]{40,64}$/.test(asksAt)) return send(res, 404, 'text/plain', 'Not found');
      if (at !== null && at !== asksAt) return send(res, 409, 'text/plain', 'Asks moved');
      let body;
      try { body = execFileSync('git', [...GIT_SAFE, 'show', `${asksAt}:apps/${man[1]}/manifest.json`], { cwd: repo, env: gitEnv(), maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch { return send(res, 404, 'text/plain', 'Not found'); }
      return send(res, 200, 'application/json; charset=utf-8', body, { 'X-Yolo-Asks-At': asksAt });
    }
    const asksAt = b.asksAt ?? b.tested;
    const pinned = b.state === 'pending' && typeof asksAt === 'string' && /^[0-9a-f]{40,64}$/.test(asksAt) && at === asksAt;
    const hostsOf = (dir) => {
      if (!pinned) return [];
      try { return grantsOf(strictManifest(execFileSync('git', [...GIT_SAFE, 'show', `${asksAt}:apps/${dir}/manifest.json`], { cwd: repo, env: gitEnv(), maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8'))).hosts; }
      catch { return []; }
    };
    serveApp(res, m[2], `/preview/${m[1]}/a`, path.join(wt, 'apps'), hostsOf);
  }

  const extraHosts = hosts.map(normHost).filter(Boolean);
  function hostAllowed(req) {
    const h = normHost(req.headers.host);
    if (!h) return false;
    if (extraHosts.includes(h)) return true;
    const port = req.socket?.localPort;
    const named = ['127.0.0.1', 'localhost', '[::1]', ...listeners.map((a) => (a.includes(':') ? `[${a}]` : a))];
    return named.some((n) => normHost(`${n}:${port}`) === h);
  }

  function ownAddress(req, addr) {
    return addr === canonicalIP(req.socket?.localAddress) || listeners.some((l) => canonicalIP(l) === addr);
  }
  async function peerAllowed(req) {
    const addr = canonicalIP(remoteAddress(req));
    if (!addr) return false;
    if (isLoopback(addr) || ownAddress(req, addr)) return true;
    const login = isTailnetIP(addr) ? await tailnet.login(addr) : null;
    if (!login) return false;
    const owner = await tailnet.owner();
    return !!owner && login.toLowerCase() === owner.toLowerCase();
  }

  async function route(req, res) {
    if (!process.env.YOLO_LAUNCHD) res.on('finish', () => console.log(`${req.method} ${req.url} ${res.statusCode}`));
    const pathname = (req.url || '/').split('?')[0];
    if (!hostAllowed(req)) return send(res, 421, 'text/plain; charset=utf-8', 'Misdirected request');
    if (pathname !== '/api/host-token' && !(await peerAllowed(req))) {
      return pathname.startsWith('/api/') ? json(res, 403, { ok: false, error: 'forbidden' }) : send(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    }
    if (pathname.startsWith('/api/') && allowedOrigin(req) === false) noteRefusal(req, pathname);
    if (req.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      res.writeHead(204, {
        ...cors(req),
        'Access-Control-Allow-Methods': 'GET, POST, PUT',
        'Access-Control-Allow-Headers': 'Content-Type, X-Yolo-Build, Authorization',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end();
    }
    if (pathname === '/api/build') {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return launch(req, res, null, async (b) => {
        const bad = text(b.request, 'request') || (b.app !== undefined && text(b.app, 'app')) || runOpts(b);
        if (bad) return bad;
        const attach = attachIds(b);
        if (!attach) return 'bad attach';
        const repo = newAppRepo();
        const begin = async () => {
          placeAttach(repo, attach);
          const rec = await start({ cwd: repo, request: b.request, app: optStr(b.app), by: 'launcher' });
          try {
            return await run({ cwd: repo, id: rec.id, by: 'launcher', agent: optStr(b.agent), model: optStr(b.model), effort: optStr(b.effort), ask: b.ask === true, attach, ...runWith, review: b.review });
          } catch (e) {
            neverRan(repo, rec.id, e);
            throw Object.assign(e, { stored: true });
          }
        };
        return locks(repo) ? withUnlock(req, b.unlock, begin) : begin();
      });
    }
    const cm = /^\/api\/build\/([^/]+)\/continue$/.exec(pathname);
    if (cm) {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return launch(req, res, cm[1], async (b) => {
        const bad = text(b.text, 'text') || runOpts(b);
        if (bad) return bad;
        const attach = attachIds(b);
        if (!attach) return 'bad attach';
        const repo = repoOf(cm[1]);
        const rec = getBuild(repo, cm[1]);
        const go = () => {
          placeAttach(repo, attach);
          return continueBuild({ cwd: repo, id: rec.id, text: b.text, by: 'launcher', model: optStr(b.model), effort: optStr(b.effort), attach, ...runWith });
        };
        return locks(repo) && !offered(rec, b.text, attach) ? withUnlock(req, b.unlock, go) : go();
      });
    }
    const rb = /^\/api\/build\/([^/]+)\/rebase$/.exec(pathname);
    if (rb) {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return launch(req, res, rb[1], async (b) => {
        const bad = runOpts(b);
        if (bad) return bad;
        return rebaseBuild({ cwd: repoOf(rb[1]), id: rb[1], by: 'launcher', model: optStr(b.model), effort: optStr(b.effort), ...runWith });
      });
    }
    const rt = /^\/api\/build\/([^/]+)\/retry$/.exec(pathname);
    if (rt) {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return launch(req, res, rt[1], async (b) => {
        const bad = runOpts(b);
        if (bad) return bad;
        return retryBuild({ cwd: repoOf(rt[1]), id: rt[1], by: 'launcher', model: optStr(b.model), effort: optStr(b.effort), ...runWith });
      });
    }
    const sp = /^\/api\/build\/([^/]+)\/stop$/.exec(pathname);
    if (sp) {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return stopRoute(req, res, sp[1]);
    }
    const rm = /^\/api\/build\/([^/]+)\/restore$/.exec(pathname);
    if (rm) {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return restoreRoute(req, res, rm[1]);
    }
    const am = /^\/api\/build\/([^/]+)\/approval$/.exec(pathname);
    if (am) return approvalRoute(req, res, am[1]);
    const bm = /^\/api\/build\/([^/]+)\/(merge|drop)$/.exec(pathname);
    if (bm && req.method === 'POST') return bm[2] === 'merge' ? mergeRoute(req, res, bm[1]) : mutate(req, res, bm[1], drop);
    if (bm) return send(res, 405, 'text/plain', 'Method not allowed');
    if (pathname === '/api/queue' && req.method === 'POST') return enqueue(req, res);
    if (pathname === '/api/attach') {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return attachRoute(req, res);
    }
    const qm = /^\/api\/queue\/([^/]+)\/(remove|unlock)$/.exec(pathname);
    if (qm) {
      if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return qm[2] === 'remove' ? dequeue(req, res, qm[1]) : unlockQueued(req, res, qm[1]);
    }
    if (pathname === '/api/settings/review') {
      if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return reviewRoute(req, res);
    }
    if (pathname === '/api/settings/merge') {
      if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
      return autoMergeRoute(req, res);
    }
    if (pathname === '/api/brief') {
      if (req.method !== 'GET' && req.method !== 'PUT') return send(res, 405, 'text/plain', 'Method not allowed');
      return briefRoute(req, res);
    }
    if (pathname === '/api/host-token') return hostToken(req, res);
    if (pathname === '/api/pair') return pairRoute(req, res);
    if (pathname === '/api/device') return deviceRoute(req, res);
    if (pathname === '/api/consent') return consentRoute(req, res);
    if (pathname === '/api/unlock') return unlockRoute(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');
    if (pathname === '/') return send(res, 200, 'text/html; charset=utf-8', page(), { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': launcherPolicy, 'Cross-Origin-Opener-Policy': 'same-origin' });
    const ls = /^\/launcher\/([a-z]+\.js)$/.exec(pathname);
    if (ls && Object.hasOwn(LAUNCHER_SCRIPTS, ls[1])) return send(res, 200, 'text/javascript; charset=utf-8', LAUNCHER_SCRIPTS[ls[1]]());
    if (pathname === '/api/manifest') {
      await markPairedSync(req);
      const root = appsNow();
      const apps = listApps(root);
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(manifest(root, page(root), JSON.stringify(apps))));
    }
    if (pathname === '/api/apps') return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(listApps(appsNow())));
    if (pathname === '/api/builds') return json(res, 200, withMerging(builds()), cors(req));
    if (pathname === '/api/queue') return json(res, 200, { items: queued(), yolo: queue.yolo(), appsLocked: locks(newAppRepo()) }, cors(req));
    if (pathname === '/api/history') return json(res, 200, withMerging(history()), cors(req));
    const lm = /^\/api\/build\/([^/]+)\/log$/.exec(pathname);
    if (lm) return serveLog(req, res, lm[1]);
    const st = /^\/api\/build\/([^/]+)\/stream$/.exec(pathname);
    if (st) return serveStream(req, res, st[1]);
    const ag = /^\/api\/attach\/([^/]+)$/.exec(pathname);
    if (ag) return serveAttach(req, res, ag[1]);
    if (pathname === '/api/deploy') return json(res, 200, { ...deploy, busy: busy(), twoRepos: true }, cors(req));
    if (pathname === '/api/app-checks') return json(res, 200, appChecks(appsNow()), cors(req));
    if (pathname === '/api/identity') return json(res, 200, await identify(req, { report: true }), cors(req));
    if (pathname.startsWith('/a/')) return serveApp(res, pathname);
    if (pathname.startsWith('/preview/')) return servePreview(res, pathname, new URL(req.url || '/', 'http://x').searchParams.get('at'));
    send(res, 404, 'text/plain', 'Not found');
  }

  function failed(req, res, e) {
    const pathname = (req.url || '/').split('?')[0];
    const at = /\n +at [^\n]*?([\w-]+\.m?js:\d+):\d+\)?(?=\n|$)/.exec(e?.stack)?.[1];
    const why = e?.code === 'ECONNRESET' && req.destroyed ? 'broke off' : [e?.code || e?.name || 'error', at].filter(Boolean).join(' at ');
    console.error(`request failed: ${req.method} ${pathname.slice(0, 120)}: ${why}`);
    if (res.writableEnded || res.destroyed) return;
    if (res.headersSent) res.destroy();
    else if (pathname.startsWith('/api/')) json(res, 500, { ok: false, error: WENT_WRONG }, cors(req));
    else send(res, 500, 'text/plain; charset=utf-8', WENT_WRONG);
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((e) => failed(req, res, e)).catch(() => res.destroy());
  });

  function adopt() {
    if (!repoDir) return { adopted: [], failed: [], merging: [] };
    const adopted = [];
    const failed = [];
    for (const repo of repos()) {
      const mine = (r) => repoOf(r.id) === repo;
      const found = adoptBuilds(repo);
      for (const r of found.adopted.filter(mine)) {
        adopted.push(r);
        watchRun(waitDone(repo, r.id), r.id);
      }
      failed.push(...found.failed.filter(mine));
    }
    for (const r of builds()) {
      if (r.by !== 'launcher' || !sendBack(r) || pauseForConsent(r)) continue;
      watch(r.id, 1);
      returnToAgent(r).then((next) => { if (next) watchRun(next.done, r.id); }).finally(() => { watch(r.id, -1); pump(); });
    }
    for (const r of builds()) if (r.by === 'launcher' && !sendBack(r) && heldDue(r)) watchRun(Promise.resolve(r), r.id);
    const merging = [];
    for (const r of builds()) {
      if (watching.has(r.id)) continue;
      if (r.state !== 'pending' || r.by !== 'launcher' || !r.tested || !autoMerges(r.touched, r.tapOnly || []) || r.allows?.length || r.asks?.length || r.review?.state === 'failed') continue;
      if (r.note && r.note !== 'merge skipped: host busy') continue;
      merging.push(r);
      watchRun(Promise.resolve(r), r.id);
    }
    pump();
    return { adopted, failed, merging };
  }
  server.adopt = adopt;
  server.pump = pump;
  server.cleanAttach = (opts) => repos().flatMap((repo) => { try { return cleanAttach(repo, opts); } catch { return []; } });
  server.apps = () => listApps(appsNow());
  server.on('close', () => { closed = true; clearInterval(queueTimer); queueTimer = null; });
  server.refreshAgents = refreshAgentsAtBoot;
  return server;
}

export function bindTailnet({ handler, port, credentials, publicKey = () => null, plain, bound = [], addresses = tailnetAddresses, retry = BIND_RETRY, log = console } = {}) {
  const servers = new Map();
  const failed = new Set();
  let noAddress = false;
  let noKey = false;
  let secret = null;
  let timer = null;
  function replaced() {
    try { const now = publicKey(); return Boolean(now) && now !== secret.publicKey; } catch { return false; }
  }
  function attempt() {
    const addrs = addresses();
    if (addrs.length === 0 && !noAddress) { noAddress = true; log.error('no tailnet address yet; retrying'); }
    if (addrs.length && (!secret || replaced())) {
      try {
        secret = credentials();
        noKey = false;
        for (const l of servers.values()) l.useCredentials(secret);
      } catch (e) {
        if (!noKey) { noKey = true; log.error(`Mac key: ${e.message}; ${secret ? 'still using the one from before' : 'no app that checks for this Mac can connect'}, retrying`); }
      }
    }
    for (const addr of addrs) {
      if (servers.has(addr)) continue;
      const l = createTailnetServer({ handler, credentials: secret, plain });
      servers.set(addr, l);
      l.on('error', (e) => {
        if (!failed.has(addr)) { failed.add(addr); log.error(`tailnet listener ${addr}:${port}: ${e.message}; retrying`); }
        servers.delete(addr);
        l.close();
      });
      l.listen(port, addr, () => {
        noAddress = false;
        failed.delete(addr);
        bound.push(addr);
        log.log(`tailnet listener on https://${addr.includes(':') ? `[${addr}]` : addr}:${port}/`);
      });
    }
    timer = setTimeout(attempt, retry);
    timer.unref();
  }
  attempt();
  return {
    close() {
      clearTimeout(timer);
      for (const l of servers.values()) l.close();
      servers.clear();
      bound.length = 0;
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4790;
  try { ensureToken(); } catch (e) { console.error(`host token: ${e.message}`); process.exit(1); }
  const tailnet = tailnetDirectory();
  const bound = [];
  let notifyUrl = process.env.YOLO_NOTIFY_URL ?? configuredNotify();
  if (notifyUrl && !/^https?:\/\//.test(notifyUrl)) { console.error(`YOLO_NOTIFY_URL is not an http(s) URL, ignored: ${notifyUrl}`); notifyUrl = null; }
  const server = createServer({ appsDir: DEFAULT_APPS, watchHost: true, tailnet, listeners: bound, notifyUrl: notifyUrl || null, agents: process.env.YOLO_LAUNCHD ? refreshAgents : null, codexModels: readCodexModels, queuePath: path.join(path.dirname(TOKEN_PATH), 'queue.json') });
  const handler = server.listeners('request')[0];
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`port ${port} is taken (another host running? \`lsof -ti :${port}\`); not retrying`);
      process.exit(0);
    }
    throw e;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`yolo host on http://127.0.0.1:${server.address().port}/`);
    if (notifyUrl) console.log(`notify ${notifyUrl}`);
    try { server.adopt(); } catch (e) { console.error(`adopt: ${e.message}`); }
    server.refreshAgents();
    server.cleanAttach();
    setInterval(() => server.cleanAttach(), ATTACH_SWEEP).unref();
    for (const a of server.apps()) console.log(`  ${a.dir}`);
    tailnet.owner().then((o) => console.log(o ? `owner ${o}` : 'owner unknown: tailscale status failed, tailnet merges refused until it answers'));
  });
  const plain = () => { try { return plainHttpNeeded(); } catch { return false; } };
  bindTailnet({ handler, port: Number(process.env.YOLO_TAILNET_PORT) || port, bound, credentials: macCredentials, publicKey: macPublicKey, plain });
}
