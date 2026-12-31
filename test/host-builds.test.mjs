import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer, appChecks } from '../host/serve.mjs';
import { start, ready, logPath, getBuild, transition } from '../host/build.mjs';
import { startPairing, redeemPairing, removeDevice, listDevices, plainHttpNeeded } from '../host/devices.mjs';
import { macCredentials } from '../host/mac-key.mjs';
import { createTailnetServer } from '../host/tailnet-listener.mjs';
import https from 'node:https';
import { closeBuilds, tempDir } from './lifecycle.mjs';
import { newKey, pairedPhone } from './phone.mjs';
import { accepted } from './accepted.mjs';

process.env.HOME = accepted(tempDir('yolo-hostb-home-'));

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');
process.env.YOLO_AUTOMERGE_FILE = path.join(path.dirname(process.env.YOLO_REVIEW_FILE), 'automerge.json');
fs.writeFileSync(process.env.YOLO_AUTOMERGE_FILE, '{"auto":true,"apps":{}}\n');

process.env.YOLO_TRUST_FILE = path.join(tempDir('yolo-trust-'), 'trusted-main.json');

let server, noRepo, base, noRepoBase, tmp, repo, build, tokenPath, token;

const identity = () => ({ tokenPath, editLock: false, tailnet: { owner: async () => 'me@example.com', login: async () => null } });
const bearer = () => ({ Authorization: `Bearer ${token}` });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const listen = async (s) => {
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${s.address().port}`;
};
const get = (p) => fetch(base + p, { redirect: 'manual' });
const post = (p, headers = { 'X-Yolo-Build': '1' }) => fetch(base + p, { method: 'POST', headers: { ...bearer(), ...headers } });
const raw = (method, p, headers = {}, { auth = true } = {}) => new Promise((resolve, reject) => {
  const u = new URL(base + p);
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers: { ...(auth ? bearer() : {}), ...headers } }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject);
  req.end();
});
const hostPort = () => new URL(base).host;

const WAIT = 120000;
const dropped = (e) => e instanceof TypeError && e.message === 'fetch failed';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = WAIT) {
  const end = Date.now() + ms;
  for (;;) {
    let v = null;
    try { v = await fn(); } catch (e) { if (!dropped(e) || Date.now() >= end) throw e; }
    if (v) return v;
    if (Date.now() >= end) assert.fail(`timed out: ${what}`);
    await sleep(50);
  }
}
const deployOn = async (b0) => (await fetch(b0 + '/api/deploy')).json();

function commitAll(cwd, msg) {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', msg);
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-hostb-'));
  tokenPath = path.join(tmp, 'host-token');
  token = `tok-${crypto.randomBytes(16).toString('hex')}`;
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  repo = path.join(tmp, 'repo');
  git(tmp, 'init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node -e 0' } }));
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'), 'BRIEF\n');
  fs.writeFileSync(path.join(repo, 'secret.txt'), 'secret');
  fs.mkdirSync(path.join(repo, 'apps', 'one'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'index.html'), '<h1>one</h1>');
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'manifest.json'), JSON.stringify({ name: 'One' }));
  commitAll(repo, 'init');

  build = await start({ cwd: repo, request: 'tip splitter', by: 'laptop' });
  const tip = path.join(build.worktree, 'apps', 'tip');
  fs.mkdirSync(tip, { recursive: true });
  fs.writeFileSync(path.join(tip, 'index.html'), '<h1>tip</h1>');
  fs.writeFileSync(path.join(tip, 'manifest.json'), JSON.stringify({ name: 'Tip' }));
  fs.writeFileSync(path.join(tip, '.env'), 'k=v');
  git(build.worktree, 'config', 'user.email', 't@example.com');
  git(build.worktree, 'config', 'user.name', 't');
  commitAll(build.worktree, 'tip');
  build = await ready({ cwd: repo, id: build.id });

  server = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, autoMerge: false, ...identity() });
  base = await listen(server);
  noRepo = createServer({ appsDir: path.join(repo, 'apps'), repoDir: null, ...identity() });
  noRepoBase = await listen(noRepo);
});

afterEach(() => closeBuilds(repo, [build.id]));

after(() => {
  server.close();
  noRepo.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('/api/app-checks lists the apps that fail the current app rules, by rule and count, with what to ask for', async () => {
  const r = await get('/api/app-checks');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const j = await r.json();
  assert.ok(Array.isArray(j.apps));
  assert.equal(j.error, undefined);
  for (const a of j.apps) assert.deepEqual(Object.keys(a).sort(), ['app', 'counts', 'request', 'summary']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-checks-'));
  try {
    for (const [app, js] of [['fine', 'document.title = "x";\n'], ['old', 'const SECRET_LINE = location.hash;\ndocument.body.innerHTML = SECRET_LINE;\ndocument.body.outerHTML = SECRET_LINE;\n']]) {
      fs.mkdirSync(path.join(dir, app));
      fs.writeFileSync(path.join(dir, app, 'manifest.json'), JSON.stringify({ name: app }));
      fs.writeFileSync(path.join(dir, app, 'app.js'), js);
    }
    let t = 1000;
    const found = appChecks(dir, { now: () => t });
    assert.deepEqual(found, { apps: [{ app: 'old', summary: '2 scan findings (html-sink)', request: 'Bring old up to the current app rules', counts: { scan: { 'html-sink': 2 }, style: 0, folder: 0, size: 0, comments: 0, changelog: 0 } }] });
    assert.doesNotMatch(JSON.stringify(found), /SECRET_LINE|innerHTML/);
    fs.rmSync(path.join(dir, 'old'), { recursive: true });
    t = 2000;
    assert.equal(appChecks(dir, { now: () => t }).apps.length, 1);
    t = 1000 + 15001;
    assert.deepEqual(appChecks(dir, { now: () => t }), { apps: [] });
    const slow = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-checks-slow-'));
    let calls = 0;
    appChecks(slow, { now: () => { calls++; return 20000; } });
    assert.equal(calls, 1);
    fs.mkdirSync(path.join(slow, 'late'));
    fs.writeFileSync(path.join(slow, 'late', 'app.js'), 'document.body.innerHTML = location.hash;\n');
    assert.deepEqual(appChecks(slow, { now: () => 20001 }), { apps: [] });
    fs.rmSync(slow, { recursive: true, force: true });
    const shut = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-checks-shut-'));
    fs.mkdirSync(path.join(shut, 'locked'));
    fs.writeFileSync(path.join(shut, 'locked', 'app.js'), '1;\n');
    fs.chmodSync(path.join(shut, 'locked', 'app.js'), 0o000);
    try {
      assert.deepEqual(appChecks(shut, { now: () => 1 }).apps.map((x) => [x.app, x.counts.scan]), [['locked', { 'not-scanned': 1 }]]);
      fs.chmodSync(path.join(shut, 'locked'), 0o000);
      assert.deepEqual(appChecks(shut, { now: () => 20001 }), { apps: [], error: 'the app checks could not be run' });
    } finally {
      fs.chmodSync(path.join(shut, 'locked'), 0o700);
      fs.chmodSync(path.join(shut, 'locked', 'app.js'), 0o600);
      fs.rmSync(shut, { recursive: true, force: true });
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('/api/builds lists the pending build with no-store', async () => {
  const r = await get('/api/builds');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const j = await r.json();
  assert.equal(j.length, 1);
  assert.equal(j[0].id, build.id);
  assert.equal(j[0].state, 'pending');
  assert.deepEqual(j[0].preview, [`/preview/${build.id}/a/tip/`]);
});

test('OPTIONS on /api/ is 204 and echoes only an allowed origin', async () => {
  const r = await raw('OPTIONS', '/api/builds', { Origin: 'yolo://local' });
  assert.equal(r.status, 204);
  assert.equal(r.headers['access-control-allow-origin'], 'yolo://local');
  assert.equal(r.headers['access-control-allow-methods'], 'GET, POST, PUT');
  assert.match(r.headers['access-control-allow-headers'], /Content-Type/);
  assert.match(r.headers['access-control-allow-headers'], /X-Yolo-Build/);
  assert.match(r.headers['access-control-allow-headers'], /Authorization/);
  assert.doesNotMatch(r.headers['access-control-allow-headers'], /X-Yolo-Shell/i);
  const foreign = await raw('OPTIONS', '/api/builds', { Origin: 'https://evil.example' });
  assert.equal(foreign.status, 204);
  assert.equal(foreign.headers['access-control-allow-origin'], undefined);
  const none = await raw('OPTIONS', '/api/builds');
  assert.equal(none.status, 204);
  assert.equal(none.headers['access-control-allow-origin'], undefined);
  const opaque = await raw('OPTIONS', '/api/builds', { Origin: 'null' });
  assert.equal(opaque.status, 204);
  assert.equal(opaque.headers['access-control-allow-origin'], undefined);
});

test('a 404 from the log route stays readable to the page', async () => {
  for (const id of ['Nope.1', 'no-such-build']) {
    const r = await raw('GET', `/api/build/${id}/log`, { Origin: 'yolo://local' });
    assert.equal(r.status, 404, id);
    assert.equal(r.headers['access-control-allow-origin'], 'yolo://local', id);
  }
  const foreign = await raw('GET', '/api/build/no-such-build/log', { Origin: 'https://evil.example' });
  assert.equal(foreign.status, 404);
  assert.equal(foreign.headers['access-control-allow-origin'], undefined);
});

test('GET /api/builds grants CORS only to an allowed origin', async () => {
  const foreign = await raw('GET', '/api/builds', { Origin: 'https://evil.example' });
  assert.equal(foreign.status, 200);
  assert.equal(foreign.headers['access-control-allow-origin'], undefined);
  const phone = await raw('GET', '/api/builds', { Origin: 'yolo://local' });
  assert.equal(phone.headers['access-control-allow-origin'], 'yolo://local');
  assert.match(phone.headers.vary, /Origin/);
  const opaque = await raw('GET', '/api/builds', { Origin: 'null' });
  assert.equal(opaque.status, 200);
  assert.equal(opaque.headers['access-control-allow-origin'], undefined);
  const none = await raw('GET', '/api/builds');
  assert.equal(none.status, 200);
  assert.equal(none.headers['access-control-allow-origin'], undefined);
});

test('preview serves the worktree app', async () => {
  const r = await get(`/preview/${build.id}/a/tip/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await r.text(), '<h1>tip</h1>');
  const bare = await get(`/preview/${build.id}/a/tip`);
  assert.equal(bare.status, 301);
  assert.equal(bare.headers.get('location'), `/preview/${build.id}/a/tip/`);
});

test('preview serves the manifest from the tested commit, not the working tree', async () => {
  const file = path.join(build.worktree, 'apps', 'tip', 'manifest.json');
  const before = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, JSON.stringify({ name: 'Tip', bridges: ['photos'] }));
  try {
    const r = await get(`/preview/${build.id}/a/tip/manifest.json`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { name: 'Tip' });
    assert.deepEqual(await (await get(`/preview/${build.id}/a/tip/Manifest.json`)).json(), { name: 'Tip' });
    assert.equal((await get(`/preview/${build.id}/a/nope/manifest.json`)).status, 404);
  } finally { fs.writeFileSync(file, before); }
});

test('preview manifest: none unless pending with a well-formed asks commit; asksAt wins over tested', async () => {
  const orig = getBuild(repo, build.id);
  const url = `/preview/${build.id}/a/tip/manifest.json`;
  try {
    for (const patch of [{ state: 'failed' }, { state: 'building' }, { tested: null, asksAt: null }, { asksAt: 'HEAD' }, { asksAt: '--output=x' }]) {
      transition(repo, orig, patch);
      assert.equal((await get(url)).status, 404, JSON.stringify(patch));
    }
    const init = git(repo, 'rev-list', '--max-parents=0', 'main').trim();
    transition(repo, orig, { asksAt: init });
    assert.equal((await get(url)).status, 404, 'tip is not in the first commit');
  } finally { transition(repo, orig, {}); }
  assert.deepEqual(await (await get(url)).json(), { name: 'Tip' });
});

test('preview manifest names its asks commit and refuses a pin that moved', async () => {
  const orig = getBuild(repo, build.id);
  const url = `/preview/${build.id}/a/tip/manifest.json`;
  const at = orig.asksAt ?? orig.tested;
  const r = await get(url);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-yolo-asks-at'), at);
  const pinned = await get(`${url}?at=${at}`);
  assert.equal(pinned.status, 200);
  assert.deepEqual(await pinned.json(), { name: 'Tip' });
  for (const q of ['0'.repeat(40), 'HEAD', '']) assert.equal((await get(`${url}?at=${q}`)).status, 409, q);
  const init = git(repo, 'rev-list', '--max-parents=0', 'main').trim();
  try {
    transition(repo, orig, { asksAt: init });
    assert.equal((await get(`${url}?at=${at}`)).status, 409, 'a follow-up moved the asks');
  } finally { transition(repo, orig, {}); }
});

test('a preview page\'s policy reads hosts from the asks commit it was opened at', async () => {
  const { pagePolicy } = await import('../host/launcher/model.js');
  const file = path.join(build.worktree, 'apps', 'tip', 'manifest.json');
  const before = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, JSON.stringify({ name: 'Tip', hosts: ['wide.example'] }));
  try {
    const rec = getBuild(repo, build.id);
    const at = rec.asksAt ?? rec.tested;
    const page = `/preview/${build.id}/a/tip/`;
    for (const q of ['', `?at=${at}`, `?at=${'0'.repeat(40)}`]) {
      const r = await get(page + q);
      assert.equal(r.status, 200, q);
      assert.equal(r.headers.get('content-security-policy'), pagePolicy([]), q);
    }
  } finally { fs.writeFileSync(file, before); }
  const orig = getBuild(repo, build.id);
  const head = git(build.worktree, 'rev-parse', 'HEAD').trim();
  fs.writeFileSync(file, JSON.stringify({ name: 'Tip', hosts: ['pinned.example'] }));
  git(build.worktree, 'commit', '-qam', 'hosts');
  const pinned = git(build.worktree, 'rev-parse', 'HEAD').trim();
  try {
    transition(repo, orig, { asksAt: pinned });
    const page = `/preview/${build.id}/a/tip/`;
    assert.equal((await get(`${page}?at=${pinned}`)).headers.get('content-security-policy'), pagePolicy(['pinned.example']));
    assert.equal((await get(page)).headers.get('content-security-policy'), pagePolicy([]));
    transition(repo, orig, { asksAt: pinned, state: 'failed' });
    assert.equal((await get(`${page}?at=${pinned}`)).headers.get('content-security-policy'), pagePolicy([]));
  } finally {
    transition(repo, orig, {});
    git(build.worktree, 'reset', '-q', '--hard', head);
  }
});

test('preview refuses traversal and dotfiles', async () => {
  const pre = `/preview/${build.id}/a/tip`;
  for (const p of [`${pre}/../../../package.json`, `${pre}/%2e%2e/%2e%2e/%2e%2e/package.json`, `${pre}/..%2f..%2f..%2fpackage.json`, `${pre}/%00`]) {
    const r = await get(p);
    assert.ok([400, 403, 404].includes(r.status), `${p} -> ${r.status}`);
    assert.ok(!(await r.text()).includes('"type"'), p);
  }
  assert.equal((await get(`${pre}/.env`)).status, 404);
  assert.equal((await get(`${pre}/%2eenv`)).status, 404);
});

test('preview 404s for unknown, bad, bare and missing', async () => {
  for (const p of ['/preview/nope-0000/a/tip/', '/preview/Bad_Id/a/tip/', `/preview/${build.id}`, `/preview/${build.id}/`, `/preview/${build.id}/a/missing/`, `/preview/${build.id}/a/Bad_App/`]) {
    assert.equal((await get(p)).status, 404, p);
  }
});

test('method and id checks on build routes', async () => {
  assert.equal((await post('/api/build/nope/merge')).status, 404);
  assert.equal((await post('/api/build/Bad_Id/merge')).status, 404);
  assert.equal((await post('/api/apps')).status, 405);
  assert.equal((await get(`/api/build/${build.id}/merge`)).status, 405);
  assert.equal((await get(`/api/build/${build.id}/rebase`)).status, 405);
  const r = await fetch(base + `/api/build/${build.id}/rebase`, { method: 'POST', headers: { ...bearer(), 'X-Yolo-Build': '1', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /rebase needs needs-rebase/);
  assert.equal((await get(`/api/build/${build.id}/retry`)).status, 405);
  const t = await fetch(base + `/api/build/${build.id}/retry`, { method: 'POST', headers: { ...bearer(), 'X-Yolo-Build': '1', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(t.status, 409);
  assert.match((await t.json()).error, /retry needs failed/);
});

test('merge via POST lands the app and closes the build', async () => {
  const r = await post(`/api/build/${build.id}/merge`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.build.state, 'merged');
  const apps = await (await get('/api/apps')).json();
  assert.deepEqual(apps.map((a) => a.dir), ['one', 'tip']);
  assert.deepEqual(await (await get('/api/builds')).json(), []);
  assert.equal((await get(`/preview/${build.id}/a/tip/`)).status, 404);
});

test('merging a Shell and host build installs on the phone, then restarts the host', async () => {
  const phone = pairedPhone(newDevicesDir());
  let finish;
  const installs = [];
  let restarts = 0;
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), ...phone.options,
    install: (o) => { installs.push(o); return new Promise((r) => { finish = r; }); },
    restart: () => { restarts++; return true; },
  });
  const sBase = await listen(s);
  try {
    const b = await start({ cwd: repo, request: 'native change', by: 'laptop' });
    for (const f of ['host/x.mjs', 'Shell/X.swift']) {
      fs.mkdirSync(path.join(b.worktree, path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(b.worktree, f), 'x');
    }
    git(b.worktree, 'config', 'user.email', 't@example.com');
    git(b.worktree, 'config', 'user.name', 't');
    commitAll(b.worktree, 'native');
    assert.equal((await ready({ cwd: repo, id: b.id })).state, 'pending');
    assert.deepEqual(await (await fetch(sBase + '/api/deploy')).json(), { install: null, restart: 'idle', busy: false, twoRepos: true });

    const m = await phone.merge(sBase, b.id);
    assert.equal(m.status, 200);
    assert.equal((await m.json()).build.state, 'merged');
    assert.ok(fs.existsSync(path.join(repo, 'Shell', 'X.swift')));
    assert.equal(installs.length, 1);
    assert.equal(installs[0].repoDir, repo);
    assert.match(installs[0].log, new RegExp(`builds/${b.id}\\.install\\.log$`));

    let d = await (await fetch(sBase + '/api/deploy')).json();
    assert.equal(d.install.state, 'running');
    assert.equal(d.restart, 'waiting');
    assert.equal(d.busy, true);
    assert.equal(restarts, 0);
    const savedHome = process.env.HOME;
    const savedClaude = process.env.YOLO_CLAUDE;
    const fakeHome = path.join(tmp, 'home-waiting');
    accepted(fakeHome);
    process.env.HOME = fakeHome;
    process.env.YOLO_CLAUDE = fakeClaude(tmp);
    let nb;
    try {
      nb = await fetch(sBase + '/api/build', { method: 'POST', headers: { ...bearer(), 'X-Yolo-Build': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ request: 'later' }) });
    } finally {
      process.env.HOME = savedHome;
      if (savedClaude === undefined) delete process.env.YOLO_CLAUDE;
      else process.env.YOLO_CLAUDE = savedClaude;
    }
    assert.equal(nb.status, 200, await nb.clone().text());
    const later = (await nb.json()).build;
    assert.equal(later.state, 'building');

    finish({ ok: false, note: 'no paired iPhone' });
    d = await until('the install read as failed', async () => { const x = await deployOn(sBase); return x.install.state === 'failed' ? x : null; });
    assert.equal(d.install.note, 'no paired iPhone');
    assert.equal(d.restart, 'restarting');
    assert.equal(restarts, 1);
    let last;
    await until('the later run ended', async () => {
      last = (await (await fetch(sBase + '/api/history')).json()).find((x) => x.id === later.id);
      return last && last.state !== 'building' && last.state !== 'pending';
    });
    assert.equal(last.state, 'merged', `later run ended ${last.state} ${last.note}`);
  } finally {
    s.close();
  }
});

test('refreshAgents at boot runs the given refresh against the main checkout and tells the phone, once per need, what still needs setup', async () => {
  const posts = [];
  const fetchImpl = async (url, init) => { posts.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 202 }; };
  const calls = [];
  let answer = { reinstall: 'reloaded', host: 'out of date' };
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(),
    agents: (o) => { calls.push(o); if (answer instanceof Error) throw answer; return answer; },
    notifyUrl: 'http://notify.test/api/notify', fetchImpl,
  });
  await listen(s);
  try {
    assert.deepEqual(s.refreshAgents(), answer);
    assert.deepEqual(calls, [{ root: repo }]);
    await until('the first post', () => posts.length >= 1);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, 'http://notify.test/api/notify');
    assert.equal(posts[0].body.title, 'Agent needs setup');
    assert.equal(posts[0].body.tag, 'yolo-agents');
    assert.equal(posts[0].body.urgent, false);
    assert.equal(posts[0].body.body, 'yolo.host out of date; run npm run setup -- --yes from the main checkout');

    s.refreshAgents();
    await sleep(20);
    assert.equal(posts.length, 1, 'one post per need');

    answer = { reinstall: 'reloaded', host: 'current' };
    s.refreshAgents();
    answer = { reinstall: 'missing', host: 'missing' };
    s.refreshAgents();
    await sleep(20);
    assert.equal(posts.length, 1, 'reloaded, current and missing need no hand');

    answer = { reinstall: 'reloaded', host: 'out of date' };
    s.refreshAgents();
    await until('the second post', () => posts.length >= 2);
    assert.equal(posts.length, 2, 'a need that is back after a clean pass is posted again');

    answer = { reinstall: 'running', host: 'bootstrap failed' };
    const before = calls.length;
    s.refreshAgents({ retryMs: 30 });
    answer = { reinstall: 'current', host: 'current' };
    await until('the retry ran', () => calls.length >= before + 2);
    await until('the third post', () => posts.length >= 3);
    assert.equal(calls.length, before + 2, 'the retry ran once');
    assert.equal(posts.length, 3);
    assert.equal(posts[2].body.body, 'yolo.host bootstrap failed; run npm run setup -- --yes from the main checkout');

    answer = new Error('launchctl hung');
    assert.equal(s.refreshAgents(), null);
    await sleep(20);
    assert.equal(posts.length, 3);
  } finally {
    s.close();
  }
  const quiet = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), notifyUrl: 'http://notify.test/api/notify', fetchImpl });
  await listen(quiet);
  try {
    assert.equal(quiet.refreshAgents(), null);
    await sleep(20);
    assert.equal(posts.length, 3);
  } finally {
    quiet.close();
  }
});

test('a host change outside launchd reads as not restarted', async () => {
  const phone = pairedPhone(newDevicesDir());
  let restarts = 0;
  const s = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), ...phone.options, install: () => ({ ok: true }), restart: () => { restarts++; return false; } });
  const sBase = await listen(s);
  try {
    const b = await start({ cwd: repo, request: 'host only', by: 'laptop' });
    fs.mkdirSync(path.join(b.worktree, 'host'), { recursive: true });
    fs.writeFileSync(path.join(b.worktree, 'host', 'y.mjs'), 'x');
    git(b.worktree, 'config', 'user.email', 't@example.com');
    git(b.worktree, 'config', 'user.name', 't');
    commitAll(b.worktree, 'host');
    await ready({ cwd: repo, id: b.id });
    const m = await phone.merge(sBase, b.id);
    assert.equal(m.status, 200);
    const d = await (await fetch(sBase + '/api/deploy')).json();
    assert.deepEqual(d, { install: null, restart: 'manual', busy: false, twoRepos: true });
    assert.equal(restarts, 1);
  } finally {
    s.close();
  }
});

async function shellBuild(name) {
  const b = await start({ cwd: repo, request: name, by: 'laptop' });
  fs.mkdirSync(path.join(b.worktree, 'Shell'), { recursive: true });
  fs.writeFileSync(path.join(b.worktree, 'Shell', `${name.replace(/\W/g, '')}.swift`), 'x');
  git(b.worktree, 'config', 'user.email', 't@example.com');
  git(b.worktree, 'config', 'user.name', 't');
  commitAll(b.worktree, name);
  return ready({ cwd: repo, id: b.id });
}

test('a second Shell merge during an install queues one more install', async () => {
  const phone = pairedPhone(newDevicesDir());
  const finishers = [];
  const ids = [];
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), ...phone.options, restart: () => true,
    install: ({ log }) => { ids.push(path.basename(log)); return new Promise((r) => finishers.push(r)); },
  });
  const sBase = await listen(s);
  const merge = (id) => phone.merge(sBase, id);
  try {
    const a = await shellBuild('queue a');
    const b = await shellBuild('queue b');
    assert.equal((await merge(a.id)).status, 200);
    assert.equal((await merge(b.id)).status, 200);
    assert.equal(finishers.length, 1);
    finishers[0]({ ok: true });
    await until('the second install started', () => finishers.length >= 2);
    assert.equal(finishers.length, 2);
    assert.deepEqual(ids, [`${a.id}.install.log`, `${b.id}.install.log`]);
    let d = await (await fetch(sBase + '/api/deploy')).json();
    assert.equal(d.install.state, 'running');
    assert.equal(d.install.id, b.id);
    finishers[1]({ ok: true });
    d = await until('the second install ended', async () => { const x = await deployOn(sBase); return x.install.state !== 'running' ? x : null; });
    assert.equal(d.install.state, 'ok');
    assert.equal(d.restart, 'idle');
  } finally {
    s.close();
  }
});

test('an install that throws or returns nothing reads as failed', async () => {
  const phone = pairedPhone(newDevicesDir());
  for (const install of [() => { throw new Error('boom'); }, () => undefined]) {
    const s = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), ...phone.options, restart: () => true, install });
    const sBase = await listen(s);
    try {
      const b = await shellBuild(`bad install ${Math.random().toString(36).slice(2, 6)}`);
      const m = await phone.merge(sBase, b.id);
      assert.equal(m.status, 200);
      const d = await until('the install ended', async () => { const x = await deployOn(sBase); return x.install && x.install.state !== 'running' ? x : null; });
      assert.equal(d.install.state, 'failed');
    } finally {
      s.close();
    }
  }
});

test('repoDir null disables builds', async () => {
  assert.deepEqual(await (await fetch(noRepoBase + '/api/builds')).json(), []);
  assert.equal((await fetch(noRepoBase + '/preview/x/a/y/')).status, 404);
  assert.equal((await fetch(noRepoBase + '/api/build/x/merge', { method: 'POST' })).status, 404);
  for (const p of ['/api/build/x/merge', '/api/build', '/api/build/x/restore']) {
    const r = await fetch(noRepoBase + p, { method: 'POST', headers: { 'X-Yolo-Build': '1', Origin: 'yolo://local' } });
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get('access-control-allow-origin'), 'yolo://local', p);
    assert.match(r.headers.get('vary'), /Origin/);
  }
  const log = await fetch(noRepoBase + '/api/build/x/log', { headers: { Origin: 'yolo://local' } });
  assert.equal(log.status, 404);
  assert.equal(log.headers.get('access-control-allow-origin'), 'yolo://local');
});

test('launcher carries the log page and the history script', async () => {
  const t = await (await get('/')).text() + await (await get('/launcher/model.js')).text() + await (await get('/launcher/launcher.js')).text();
  assert.match(t, /id="log"/);
  assert.match(t, /id="entries"/);
  assert.ok(t.includes('/api/history'));
  assert.ok(t.includes('/api/deploy'));
  assert.ok(t.includes('shell.getServer'));
  assert.ok(t.includes('shell.closeLog'));
  assert.ok(t.includes('prefs.get'));
  assert.ok(!t.includes('—'));
});

test('/api/history lists every build and /api/build/<id>/log condenses the run log', async () => {
  const landed = transition(repo, await start({ cwd: repo, request: 'history entry' }), { state: 'merged' });
  const h = await (await get('/api/history')).json();
  assert.ok(h.some((b) => b.id === landed.id && b.state === 'merged'), 'the merged build is in history');
  assert.ok(h.every((b) => Array.isArray(b.preview)));
  assert.equal((await get('/api/build/nope/log')).status, 404);
  assert.equal((await get('/api/build/Bad_Id/log')).status, 404);
  let r = await get(`/api/build/${landed.id}/log`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await r.json(), { id: landed.id, state: 'merged', lines: [] });
  const file = logPath(repo, landed.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const wt = landed.worktree;
  fs.writeFileSync(file, [
    `--- 2026-10-08T00:00:00.000Z claude -p secret prompt`,
    JSON.stringify({ type: 'system', subtype: 'init' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Making a tip app' }, { type: 'tool_use', name: 'Write', input: { file_path: `${wt}/apps/tip/index.html` } }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 90000, session_id: 'x' }),
  ].join('\n') + '\n');
  r = await get(`/api/build/${landed.id}/log?lines=3`);
  const j = await r.json();
  assert.equal(j.lines.length, 3);
  assert.deepEqual(j.lines.map((l) => l.kind), ['text', 'tool', 'result']);
  assert.equal(j.lines[1].text, 'Write apps/tip/index.html');
  assert.ok(!JSON.stringify(j).includes('secret prompt'));
  assert.equal((await (await get(`/api/build/${landed.id}/log?lines=1`)).json()).lines.length, 1);
});

test('/api/build/<id>/log never reads through a link', async () => {
  const secret = path.join(tmp, 'linked-secret');
  fs.writeFileSync(secret, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'TOKEN-in-the-file' }] } })}\n`);
  const file = logPath(repo, build.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    fs.rmSync(file, { force: true });
    link(secret, file);
    const r = await get(`/api/build/${build.id}/log`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.lines, []);
    assert.ok(!JSON.stringify(j).includes('TOKEN'));
  }
  fs.rmSync(file, { force: true });
  const dir = path.dirname(file);
  const elsewhere = path.join(tmp, 'elsewhere');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.copyFileSync(secret, path.join(elsewhere, path.basename(file)));
  fs.renameSync(dir, `${dir}.real`);
  fs.symlinkSync(elsewhere, dir);
  try {
    assert.deepEqual((await (await get(`/api/build/${build.id}/log`)).json()).lines, []);
  } finally {
    fs.rmSync(dir);
    fs.renameSync(`${dir}.real`, dir);
  }
});

test('POST merge needs X-Yolo-Build and an allowed Origin', async () => {
  const b = await start({ cwd: repo, request: 'origin check', by: 'laptop' });
  fs.writeFileSync(path.join(b.worktree, 'apps', 'one', 'o.js'), 'export {}');
  git(b.worktree, 'config', 'user.email', 't@example.com');
  git(b.worktree, 'config', 'user.name', 't');
  commitAll(b.worktree, 'one');
  assert.equal((await ready({ cwd: repo, id: b.id })).state, 'pending');
  fs.writeFileSync(path.join(b.worktree, 'stray.txt'), 'x');
  const url = `/api/build/${b.id}/merge`;
  const hdr = { 'X-Yolo-Build': '1' };

  const noHeader = await raw('POST', url);
  assert.equal(noHeader.status, 403);
  assert.deepEqual(JSON.parse(noHeader.body), { ok: false, error: 'forbidden' });
  const noHeaderOrigin = await raw('POST', url, { Origin: 'yolo://local' });
  assert.equal(noHeaderOrigin.status, 403);
  const sameOrigin = `http://${hostPort()}`;
  const refusals = [url, '/api/build', `/api/build/${b.id}/restore`];
  for (const origin of ['yolo://local', sameOrigin]) {
    for (const refused of refusals) {
      const r = await raw('POST', refused, { Origin: origin });
      assert.equal(r.status, 403, `${origin} ${refused}`);
      assert.equal(r.headers['access-control-allow-origin'], origin, `${origin} ${refused}`);
      assert.match(r.headers.vary, /Origin/);
    }
  }
  for (const origin of ['https://evil.example', 'null']) {
    for (const refused of refusals) {
      const r = await raw('POST', refused, { Origin: origin });
      assert.equal(r.status, 403, `${origin} ${refused}`);
      assert.equal(r.headers['access-control-allow-origin'], undefined, `${origin} ${refused}`);
    }
  }

  const evil = await raw('POST', url, { ...hdr, Origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers['access-control-allow-origin'], undefined);

  const opaque = await raw('POST', url, { ...hdr, Origin: 'null' });
  assert.equal(opaque.status, 403);
  assert.deepEqual(JSON.parse(opaque.body), { ok: false, error: 'forbidden' });
  assert.equal(opaque.headers['access-control-allow-origin'], undefined);

  for (const origin of ['yolo://local', sameOrigin]) {
    const r = await raw('POST', url, { ...hdr, Origin: origin });
    assert.equal(r.status, 409, origin);
    assert.equal(r.headers['access-control-allow-origin'], origin, origin);
    assert.match(r.headers.vary, /Origin/);
    assert.match(JSON.parse(r.body).error, /uncommitted/);
  }
  const noOrigin = await raw('POST', url, hdr);
  assert.equal(noOrigin.status, 409);
  assert.equal(noOrigin.headers['access-control-allow-origin'], undefined);

  const dropEvil = await raw('POST', `/api/build/${b.id}/drop`, { ...hdr, Origin: 'https://evil.example' });
  assert.equal(dropEvil.status, 403);
  assert.equal((await raw('POST', `/api/build/${b.id}/drop`)).status, 403);
  assert.equal((await (await get('/api/builds')).json())[0].state, 'pending');

  const d = await post(`/api/build/${b.id}/drop`);
  assert.equal(d.status, 200);
});

test('mutating routes need the host token on loopback', async () => {
  const b = await start({ cwd: repo, request: 'identity check', by: 'laptop' });
  fs.mkdirSync(path.join(b.worktree, 'apps', 'idn'), { recursive: true });
  fs.writeFileSync(path.join(b.worktree, 'apps', 'idn', 'index.html'), '<h1>idn</h1>');
  git(b.worktree, 'config', 'user.email', 't@example.com');
  git(b.worktree, 'config', 'user.name', 't');
  commitAll(b.worktree, 'idn');
  assert.equal((await ready({ cwd: repo, id: b.id })).state, 'pending');
  const state = async () => (await (await get('/api/builds')).json()).find((x) => x.id === b.id)?.state;
  const hdr = { 'X-Yolo-Build': '1' };
  const routes = ['merge', 'drop', 'continue', 'rebase', 'restore'].map((v) => `/api/build/${b.id}/${v}`).concat('/api/build');

  for (const url of routes) {
    const none = await raw('POST', url, hdr, { auth: false });
    assert.equal(none.status, 401, url);
    assert.deepEqual(JSON.parse(none.body), { ok: false, error: 'unauthorized' }, url);
    const wrong = await raw('POST', url, { ...hdr, Authorization: `Bearer ${token}x` });
    assert.equal(wrong.status, 401, `${url} wrong bearer`);
    const basic = await raw('POST', url, { ...hdr, Authorization: `Basic ${token}` });
    assert.equal(basic.status, 401, `${url} wrong scheme`);
    const noHeader = await raw('POST', url, {}, { auth: false });
    assert.equal(noHeader.status, 403, `${url} without X-Yolo-Build`);
    assert.deepEqual(JSON.parse(noHeader.body), { ok: false, error: 'forbidden' }, url);
  }

  assert.equal(await state(), 'pending', 'a refused merge and drop leave the build pending');

  const phone = await raw('POST', `/api/build/${b.id}/merge`, { ...hdr, Origin: 'yolo://local' }, { auth: false });
  assert.equal(phone.status, 401);
  assert.equal(phone.headers['access-control-allow-origin'], 'yolo://local');
  assert.match(phone.headers.vary, /Origin/);
  assert.equal(await state(), 'pending');

  assert.equal((await post(`/api/build/${b.id}/drop`)).status, 200);
  assert.equal(await state(), undefined);
});

test('/api/identity reports the caller', async () => {
  const anon = await raw('GET', '/api/identity', {}, { auth: false });
  assert.equal(anon.status, 200);
  assert.deepEqual(JSON.parse(anon.body), { ok: false, owner: 'me@example.com', login: null, local: true, listeners: [] });
  const wrong = await raw('GET', '/api/identity', { Authorization: 'Bearer nope' });
  assert.equal(JSON.parse(wrong.body).ok, false);
  const withToken = await raw('GET', '/api/identity');
  assert.deepEqual(JSON.parse(withToken.body), { ok: true, owner: 'me@example.com', login: null, local: true, listeners: [] });
});

const PEER = '100.64.1.2';
const peerServer = (login, owner, extra = {}) => createServer({
  appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, autoMerge: false,
  remoteAddress: () => PEER,
  tailnet: { owner: async () => owner, login: async (ip) => (ip === PEER ? login : null) },
  ...extra,
});

async function throwaway(name) {
  const b = await start({ cwd: repo, request: name, by: 'laptop' });
  fs.mkdirSync(path.join(b.worktree, 'apps', 'thr'), { recursive: true });
  fs.writeFileSync(path.join(b.worktree, 'apps', 'thr', 'index.html'), `<h1>${name}</h1>`);
  git(b.worktree, 'config', 'user.email', 't@example.com');
  git(b.worktree, 'config', 'user.name', 't');
  commitAll(b.worktree, name);
  assert.equal((await ready({ cwd: repo, id: b.id })).state, 'pending');
  return b;
}

const postTo = (b0, p, headers) => new Promise((resolve, reject) => {
  const u = new URL(b0 + p);
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject);
  req.end();
});

test('the peer path needs the bearer like any other', async () => {
  const devicesDir = newDevicesDir();
  const dev = redeemPairing({ code: startPairing({ dir: devicesDir }).code, node: 'nPHONE', dir: devicesDir });
  const device = { Authorization: `Bearer ${dev.token}` };
  const s = pairServer({ devicesDir });
  const b0 = await listen(s);
  const hdr = { 'X-Yolo-Build': '1' };
  const drop = (id, headers) => postTo(b0, `/api/build/${id}/drop`, headers);
  const listed = async (id) => (await (await get('/api/builds')).json()).some((x) => x.id === id);
  try {
    const kept = await throwaway('peer no bearer');
    const none = await drop(kept.id, { ...hdr, Origin: 'yolo://local' });
    assert.equal(none.status, 401);
    assert.deepEqual(JSON.parse(none.body), { ok: false, error: 'unauthorized' });
    assert.ok(await listed(kept.id), 'unauthenticated drop leaves the build');

    const phone = await throwaway('peer phone');
    const r = await drop(phone.id, { ...hdr, ...device, Origin: 'yolo://local' });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
    assert.equal(r.headers['access-control-allow-origin'], 'yolo://local');

    const curl = await throwaway('peer curl');
    assert.equal((await drop(curl.id, { ...hdr, ...device })).status, 200, 'no Origin header');

    const same = await throwaway('peer same origin');
    assert.equal((await drop(same.id, { ...hdr, ...device, Origin: `http://${new URL(b0).host}` })).status, 200);

    const evil = await drop(kept.id, { ...hdr, ...device, Origin: 'https://evil.example' });
    assert.equal(evil.status, 403);
    assert.deepEqual(JSON.parse(evil.body), { ok: false, error: 'forbidden' });
    assert.equal(evil.headers['access-control-allow-origin'], undefined);
    assert.ok(await listed(kept.id), 'refused drop leaves the build');
    assert.equal((await post(`/api/build/${kept.id}/drop`)).status, 200);
  } finally { s.close(); }
});

test('a peer that is not the owner is refused before any route, the token notwithstanding', async () => {
  const hdr = { 'X-Yolo-Build': '1', Origin: 'yolo://local' };
  const cases = [
    ['another user', 'other@example.com', 'me@example.com'],
    ['no owner known', 'me@example.com', null],
    ['an address tailscale does not list', null, 'me@example.com'],
  ];
  const victim = await throwaway('peer victim');
  for (const [name, login, owner] of cases) {
    const s = peerServer(login, owner);
    const b0 = await listen(s);
    try {
      const p = `/api/build/${victim.id}/drop`;
      for (const headers of [hdr, { ...hdr, ...bearer() }]) {
        const r = await postTo(b0, p, headers);
        assert.equal(r.status, 403, name);
        assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'forbidden' }, name);
      }
      assert.equal((await (await get('/api/builds')).json()).find((x) => x.id === victim.id).state, 'pending');
      for (const q of ['/api/history', '/api/builds', `/api/build/${victim.id}/log`, '/api/manifest', '/api/identity']) {
        const r = await fetch(b0 + q, { headers: bearer() });
        assert.equal(r.status, 403, `${name} ${q}`);
        assert.deepEqual(await r.json(), { ok: false, error: 'forbidden' });
      }
      for (const q of ['/', '/a/thr/', `/preview/${victim.id}/a/thr/`]) {
        const r = await fetch(b0 + q);
        assert.equal(r.status, 403, `${name} ${q}`);
        assert.equal(await r.text(), 'Forbidden');
      }
    } finally { s.close(); }
  }
  assert.equal((await post(`/api/build/${victim.id}/drop`)).status, 200);
});

test('the owner peer reads what loopback reads', async () => {
  const b = await throwaway('owner reads');
  const s = peerServer('me@example.com', 'me@example.com');
  const b0 = await listen(s);
  try {
    for (const q of ['/', '/api/history', '/api/builds', `/api/build/${b.id}/log`, '/api/manifest', `/preview/${b.id}/a/thr/`]) {
      assert.equal((await fetch(b0 + q)).status, 200, q);
    }
  } finally { s.close(); }
  assert.equal((await post(`/api/build/${b.id}/drop`)).status, 200);
});

test('the peer login is compared case-insensitively', async () => {
  const s = peerServer('ME@Example.com', 'me@example.com');
  const b0 = await listen(s);
  try {
    const r = await postTo(b0, '/api/host-token', { 'X-Yolo-Shell': '1' });
    assert.equal(r.status, 409);
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'pair' });
  } finally { s.close(); }
});

test('/api/host-token answers only a native request from the owner\'s peer address', async () => {
  const s = peerServer('me@example.com', 'me@example.com');
  const b0 = await listen(s);
  const good = { 'X-Yolo-Shell': '1' };
  const forbidden = (r, name) => {
    assert.equal(r.status, 403, name);
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'forbidden' }, name);
  };
  try {
    const ok = await postTo(b0, '/api/host-token', good);
    assert.equal(ok.status, 409, 'never the token, though no phone is paired');
    assert.deepEqual(JSON.parse(ok.body), { ok: false, error: 'pair' });
    assert.ok(!ok.body.includes(token));
    const synced = path.join(repo, 'gitdir', 'shell-synced');
    assert.match(fs.readFileSync(synced, 'utf8'), /^\d{4}-\d\d-\d\dT[\d:.]+Z\n$/);
    fs.rmSync(synced);
    const getReq = await new Promise((resolve, reject) => {
      http.get(`${b0}/api/host-token`, { headers: good }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }).on('error', reject);
    });
    forbidden(getReq, 'GET');
    forbidden(await postTo(b0, '/api/host-token', {}), 'no header');
    forbidden(await postTo(b0, '/api/host-token', { ...good, Origin: 'yolo://local' }), 'launcher origin');
    forbidden(await postTo(b0, '/api/host-token', { ...good, Origin: 'null' }), 'opaque origin');
    forbidden(await postTo(b0, '/api/host-token', { ...good, 'Sec-Fetch-Mode': 'cors' }), 'sec-fetch');
  } finally { s.close(); }

  const other = peerServer('other@example.com', 'me@example.com');
  const ob0 = await listen(other);
  try {
    const r = await postTo(ob0, '/api/host-token', good);
    assert.equal(r.status, 401);
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'unauthorized' });
    assert.ok(!fs.existsSync(path.join(repo, 'gitdir', 'shell-synced')), 'a refused request records no sync');
  } finally { other.close(); }

  const local = await raw('POST', '/api/host-token', good, { auth: false });
  assert.equal(local.status, 404);
  assert.deepEqual(JSON.parse(local.body), { ok: false, error: 'not found' });
});

const pairServer = ({ devicesDir, node = 'nPHONE', login = 'me@example.com', ...extra }) => peerServer(login, 'me@example.com', {
  devicesDir,
  tailnet: { owner: async () => 'me@example.com', login: async (ip) => (ip === PEER ? login : null), node: async (ip) => (ip === PEER ? node : null) },
  ...extra,
});
const postBody = (b0, p, headers, body) => new Promise((resolve, reject) => {
  const u = new URL(b0 + p);
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers }, (res) => {
    let text = '';
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
  });
  req.on('error', reject);
  req.end(body);
});
const newDevicesDir = () => fs.mkdtempSync(path.join(tmp, 'devices-'));

test('/api/pair trades the code for a device token, natively, from the owner\'s peer', async () => {
  const devicesDir = newDevicesDir();
  const s = pairServer({ devicesDir });
  const b0 = await listen(s);
  const shell = { 'X-Yolo-Shell': '1', 'Content-Type': 'application/json' };
  const pair = (code, headers = shell) => postBody(b0, '/api/pair', headers, JSON.stringify({ code }));
  try {
    assert.equal((await pair('ABCD-EFGH')).status, 410, 'no code pending');
    const { code } = startPairing({ name: 'iPhone', dir: devicesDir });
    for (const [name, headers] of [
      ['launcher origin', { ...shell, Origin: 'yolo://local' }],
      ['host origin', { ...shell, Origin: b0 }],
      ['no header', { 'Content-Type': 'application/json' }],
      ['sec-fetch', { ...shell, 'Sec-Fetch-Mode': 'cors' }],
    ]) {
      const r = await pair(code, headers);
      assert.equal(r.status, 403, name);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'forbidden' });
    }
    const wrong = await pair('AAAA-AAAA');
    assert.equal(wrong.status, 401);
    assert.deepEqual(JSON.parse(wrong.body), { ok: false, error: 'wrong code' });
    assert.equal((await postBody(b0, '/api/pair', shell, 'not json')).status, 400);
    assert.equal((await postBody(b0, '/api/pair', shell, JSON.stringify({ code: 5 }))).status, 400);
    assert.equal((await postBody(b0, '/api/pair', shell, JSON.stringify({ code: 'x'.repeat(2000) }))).status, 413);

    const ok = await pair(code.toLowerCase());
    assert.equal(ok.status, 200);
    const body = JSON.parse(ok.body);
    assert.deepEqual(Object.keys(body).sort(), ['id', 'name', 'ok', 'token']);
    assert.equal(body.ok, true);
    assert.equal(body.name, 'iPhone');
    assert.deepEqual(listDevices({ dir: devicesDir }).map((d) => [d.id, d.node]), [[body.id, 'nPHONE']]);
    const used = await pair(code);
    assert.equal(used.status, 410, 'used');
    assert.deepEqual(JSON.parse(used.body), { ok: false, error: 'no code' });

    const next = startPairing({ dir: devicesDir }).code;
    for (let i = 1; i < 5; i++) assert.equal((await pair('AAAA-AAAA')).status, 401);
    for (const c of ['AAAA-AAAA', next]) {
      const r = await pair(c);
      assert.equal(r.status, 410);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'spent' });
    }
  } finally { s.close(); }

  startPairing({ dir: devicesDir });
  const local = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, devicesDir, ...identity() });
  const lb = await listen(local);
  try {
    const r = await postBody(lb, '/api/pair', shell, JSON.stringify({ code: 'ABCD-EFGH' }));
    assert.equal(r.status, 404);
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'not found' });
  } finally { local.close(); }

  const other = pairServer({ devicesDir, login: 'other@example.com' });
  const noNode = pairServer({ devicesDir, node: null });
  const [ob, nb] = await Promise.all([listen(other), listen(noNode)]);
  try {
    assert.equal((await postBody(ob, '/api/pair', shell, JSON.stringify({ code: 'ABCD-EFGH' }))).status, 403);
    const r = await postBody(nb, '/api/pair', shell, JSON.stringify({ code: 'ABCD-EFGH' }));
    assert.equal(r.status, 503);
    assert.equal(JSON.parse(fs.readFileSync(path.join(devicesDir, 'pairing.json'), 'utf8')).tries, 0);
  } finally { other.close(); noNode.close(); }
});

test('a device token admits a mutating route from its own node only; the host token is the Mac\'s alone', async () => {
  const devicesDir = newDevicesDir();
  const { code } = startPairing({ dir: devicesDir });
  const dev = redeemPairing({ code, node: 'nPHONE', dir: devicesDir });
  const servers = [
    pairServer({ devicesDir }),
    pairServer({ devicesDir, node: 'nOTHER' }),
    pairServer({ devicesDir, node: null }),
    createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, devicesDir, ...identity() }),
    pairServer({ devicesDir, listeners: [PEER] }),
  ];
  const [phone, otherNode, noNode, local, own] = await Promise.all(servers.map(listen));
  const hdr = { 'X-Yolo-Build': '1', Origin: 'yolo://local', Authorization: `Bearer ${dev.token}` };
  const host = { ...hdr, ...bearer() };
  const p = '/api/build/nope-0000/drop';
  const refused = async (b0, headers, status, error, name) => {
    const x = await postTo(b0, p, headers);
    assert.equal(x.status, status, name);
    assert.deepEqual(JSON.parse(x.body), { ok: false, error }, name);
  };
  try {
    const r = await postTo(phone, p, hdr);
    assert.equal(r.status, 404, 'past the bearer, the id is unknown');
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'no build nope-0000' });
    await refused(otherNode, hdr, 401, 'device', 'another node');
    await refused(noNode, hdr, 503, 'node unknown, retry', 'no node: not a reason to drop the token');
    await refused(local, hdr, 401, 'unauthorized', 'loopback');
    await refused(own, hdr, 401, 'unauthorized', 'this Mac\'s own tailnet address');
    await refused(phone, { ...hdr, Authorization: 'Bearer not-a-device' }, 401, 'device', 'an unknown bearer from a peer');
    await refused(phone, { 'X-Yolo-Build': '1', Origin: 'yolo://local' }, 401, 'unauthorized', 'no bearer');
    await refused(phone, host, 401, 'unauthorized', 'host token from the phone after pairing');
    assert.equal((await postTo(local, p, host)).status, 404, 'host token on loopback');
    assert.equal((await postTo(own, p, host)).status, 404, 'host token from the Mac\'s own tailnet address');
    const file = path.join(devicesDir, 'devices.json');
    fs.renameSync(file, `${file}.real`);
    fs.symlinkSync(`${file}.real`, file);
    await refused(phone, hdr, 500, 'devices unreadable', 'symlinked devices.json');
    await refused(phone, host, 401, 'unauthorized', 'symlinked devices.json, host token');
    fs.rmSync(file);
    fs.renameSync(`${file}.real`, file);
    removeDevice(dev.id, { dir: devicesDir });
    await refused(phone, hdr, 401, 'device', 'removed');
    await refused(phone, host, 401, 'unauthorized', 'host token from a phone after the last device is removed');
  } finally { servers.forEach((s) => s.close()); }
});

test('/api/device answers whether the bearer is a device token from its node', async () => {
  const devicesDir = newDevicesDir();
  const dev = redeemPairing({ code: startPairing({ dir: devicesDir }).code, node: 'nPHONE', dir: devicesDir });
  const servers = [
    pairServer({ devicesDir }),
    pairServer({ devicesDir, node: 'nOTHER' }),
    pairServer({ devicesDir, node: null }),
    pairServer({ devicesDir, login: 'other@example.com' }),
    createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, devicesDir, ...identity() }),
  ];
  const [phone, otherNode, noNode, otherUser, local] = await Promise.all(servers.map(listen));
  const ask = (b0, headers) => postTo(b0, '/api/device', Object.fromEntries(Object.entries({ 'X-Yolo-Shell': '1', Authorization: `Bearer ${dev.token}`, ...headers }).filter(([, v]) => v !== undefined)));
  const is = async (r, status, body, name) => {
    assert.equal(r.status, status, name);
    assert.deepEqual(JSON.parse(r.body), body, name);
  };
  try {
    await is(await ask(phone), 200, { ok: true }, 'known, from its node');
    await is(await ask(otherNode), 401, { ok: false, error: 'device' }, 'rebound');
    await is(await ask(phone, { Authorization: 'Bearer nope' }), 401, { ok: false, error: 'device' }, 'unknown');
    await is(await ask(phone, bearer()), 401, { ok: false, error: 'device' }, 'the host token is not a device token');
    await is(await ask(phone, { Authorization: undefined }), 400, { ok: false, error: 'no bearer' }, 'none');
    await is(await ask(noNode), 503, { ok: false, error: 'node unknown, retry' }, 'node unknown');
    await is(await ask(otherUser), 403, { ok: false, error: 'forbidden' }, 'another user');
    await is(await ask(local), 404, { ok: false, error: 'not found' }, 'local');
    for (const [name, headers] of [['origin', { Origin: 'yolo://local' }], ['no header', { 'X-Yolo-Shell': undefined }], ['sec-fetch', { 'Sec-Fetch-Site': 'same-origin' }]]) {
      await is(await ask(phone, headers), 403, { ok: false, error: 'forbidden' }, name);
    }
    const file = path.join(devicesDir, 'devices.json');
    fs.writeFileSync(file, 'not json');
    await is(await ask(phone), 500, { ok: false, error: 'devices unreadable' }, 'unreadable');
  } finally { servers.forEach((s) => s.close()); }
});

test('/api/host-token: 404 local and 401 another user before the 409 pair', async () => {
  const devicesDir = newDevicesDir();
  const servers = [
    pairServer({ devicesDir }),
    createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, devicesDir, ...identity() }),
    pairServer({ devicesDir, login: 'other@example.com' }),
  ];
  const [b0, lb, ob] = await Promise.all(servers.map(listen));
  const good = { 'X-Yolo-Shell': '1' };
  try {
    assert.equal((await postTo(b0, '/api/host-token', good)).status, 409, 'none paired');
    const dev = redeemPairing({ code: startPairing({ dir: devicesDir }).code, node: 'nPHONE', dir: devicesDir });
    const r = await postTo(b0, '/api/host-token', good);
    assert.equal(r.status, 409);
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'pair' });
    const l = await postTo(lb, '/api/host-token', good);
    assert.equal(l.status, 404, 'local, paired');
    assert.deepEqual(JSON.parse(l.body), { ok: false, error: 'not found' });
    const o = await postTo(ob, '/api/host-token', good);
    assert.equal(o.status, 401, 'another user, paired');
    assert.deepEqual(JSON.parse(o.body), { ok: false, error: 'unauthorized' });
    assert.equal((await postTo(b0, '/api/host-token', { ...good, Origin: 'yolo://local' })).status, 403, 'the native lock comes first');
    removeDevice(dev.id, { dir: devicesDir });
    assert.equal((await postTo(b0, '/api/host-token', good)).status, 409, 'removed');
  } finally {
    servers.forEach((s) => s.close());
    fs.rmSync(path.join(repo, 'gitdir', 'shell-synced'), { force: true });
  }
});

test('a paired phone\'s manifest fetch marks the shell sync; another node\'s does not', async () => {
  const devicesDir = newDevicesDir();
  redeemPairing({ code: startPairing({ dir: devicesDir }).code, node: 'nPHONE', dir: devicesDir });
  const synced = path.join(repo, 'gitdir', 'shell-synced');
  fs.rmSync(synced, { force: true });
  const servers = [pairServer({ devicesDir, node: 'nOTHER' }), pairServer({ devicesDir }), createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, devicesDir, ...identity() })];
  const [other, phone, local] = await Promise.all(servers.map(listen));
  try {
    assert.equal((await fetch(`${other}/api/manifest`)).status, 200);
    assert.equal((await fetch(`${local}/api/manifest`)).status, 200);
    assert.ok(!fs.existsSync(synced), 'not a paired node');
    assert.equal((await fetch(`${phone}/api/manifest`)).status, 200);
    assert.match(fs.readFileSync(synced, 'utf8'), /^\d{4}-\d\d-\d\dT[\d:.]+Z\n$/);
  } finally {
    servers.forEach((s) => s.close());
    fs.rmSync(synced, { force: true });
  }
});

test('plain http on the tailnet ends when every paired phone has synced over TLS with an app that checks for the Mac', async () => {
  const devicesDir = newDevicesDir();
  assert.equal(plainHttpNeeded({ dir: devicesDir }), true, 'no phone paired yet');
  for (const node of ['nPHONE', 'nOTHER']) redeemPairing({ code: startPairing({ dir: devicesDir }).code, node, dir: devicesDir });
  const credentials = macCredentials({ dir: devicesDir });
  const open = async (node) => {
    const inner = pairServer({ devicesDir, node });
    const s = createTailnetServer({ handler: (req, res) => inner.emit('request', req, res), credentials, plain: () => plainHttpNeeded({ dir: devicesDir }) });
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    return s;
  };
  const sync = (s, { over = https, headers = {} } = {}) => new Promise((resolve, reject) => {
    const { port } = s.address();
    over.get({ host: '127.0.0.1', port, path: '/api/manifest', headers, agent: false, rejectUnauthorized: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
  });
  const servers = [await open('nPHONE'), await open('nOTHER')];
  const [phone, other] = servers;
  const app = { 'X-Yolo-Shell': '1' };
  try {
    assert.equal(await sync(phone, { over: http, headers: app }), 200, 'the app from before the Mac check');
    assert.equal(await sync(phone), 200, 'a browser on the phone');
    assert.equal(await sync(phone, { headers: { ...app, 'Sec-Fetch-Site': 'same-origin' } }), 200, 'a page in that browser that sends the header');
    assert.equal(await sync(phone, { headers: { ...app, Origin: 'https://mac-a' } }), 200);
    assert.deepEqual(listDevices({ dir: devicesDir }).map((d) => d.secure === true), [false, false]);
    assert.equal(await sync(phone, { headers: app }), 200);
    assert.deepEqual(listDevices({ dir: devicesDir }).map((d) => d.secure === true), [true, false]);
    assert.equal(await sync(other, { over: http, headers: app }), 200, 'the second phone still has the old app');
    assert.equal(await sync(other, { headers: app }), 200);
    assert.equal(await sync(phone, { over: http, headers: app }), 426);
    assert.equal(await sync(phone, { headers: app }), 200);
  } finally {
    servers.forEach((s) => { s.close(); s.closeAllConnections(); });
    fs.rmSync(path.join(repo, 'gitdir', 'shell-synced'), { force: true });
  }
});

test('this Mac\'s own tailnet address takes the local path', async () => {
  const s = peerServer(null, 'me@example.com', { listeners: [PEER] });
  const b0 = await listen(s);
  const p = '/api/build/nope-0000/drop';
  const hdr = { 'X-Yolo-Build': '1' };
  try {
    assert.equal((await fetch(`${b0}/api/history`)).status, 200);
    const none = await postTo(b0, p, hdr);
    assert.equal(none.status, 401);
    assert.deepEqual(JSON.parse(none.body), { ok: false, error: 'unauthorized' });
    const withToken = await postTo(b0, p, { ...hdr, ...bearer() });
    assert.equal(withToken.status, 404, 'past identity, the id is unknown');
    assert.deepEqual(JSON.parse(withToken.body), { ok: false, error: 'no build nope-0000' });
  } finally { s.close(); }
});

test('/api/identity names a peer and echoes the bound listeners', async () => {
  const peer = peerServer('me@example.com', 'me@example.com');
  const local = peerServer(null, 'me@example.com', { remoteAddress: undefined, listeners: ['100.64.9.9'] });
  const [pb, lb] = await Promise.all([listen(peer), listen(local)]);
  try {
    const p = await (await fetch(`${pb}/api/identity`)).json();
    assert.deepEqual(p, { ok: true, owner: 'me@example.com', login: 'me@example.com', local: false, listeners: [] });
    const l = await (await fetch(`${lb}/api/identity`, { headers: bearer() })).json();
    assert.deepEqual(l, { ok: true, owner: 'me@example.com', login: null, local: true, listeners: ['100.64.9.9'] });
  } finally { peer.close(); local.close(); }
});

test('the token works with no owner, and an empty token file admits nobody', async () => {
  const emptyPath = path.join(tmp, 'empty-token');
  fs.writeFileSync(emptyPath, '\n');
  const servers = [
    createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, tailnet: { owner: async () => null, login: async () => null } }),
    createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath: emptyPath, tailnet: { owner: async () => 'me@example.com', login: async () => null } }),
  ];
  const [noOwner, emptyToken] = await Promise.all(servers.map(listen));
  try {
    const id = async (b, headers) => (await (await fetch(b + '/api/identity', { headers })).json());
    assert.deepEqual(await id(noOwner, bearer()), { ok: true, owner: null, login: null, local: true, listeners: [] });
    assert.equal((await id(noOwner, {})).ok, false);
    assert.equal((await id(emptyToken, { Authorization: 'Bearer ' })).ok, false);
    assert.equal((await id(emptyToken, bearer())).ok, false);
  } finally {
    servers.forEach((s) => s.close());
  }
});

test('preview refuses a symlinked app folder, intermediate folder or apps folder', async () => {
  const secret = path.join(tmp, 'preview-secret');
  fs.mkdirSync(secret, { recursive: true });
  fs.writeFileSync(path.join(secret, 'host-token'), 'secret');
  const b = await throwaway('preview links');
  const apps = path.join(b.worktree, 'apps');
  fs.symlinkSync(secret, path.join(apps, 'lnk'));
  fs.symlinkSync(secret, path.join(apps, 'thr', 'sub'));
  try {
    assert.equal((await get(`/preview/${b.id}/a/thr/`)).status, 200);
    for (const q of [`/preview/${b.id}/a/lnk/host-token`, `/preview/${b.id}/a/thr/sub/host-token`]) {
      const r = await get(q);
      assert.equal(r.status, 404, q);
      assert.ok(!(await r.text()).includes('secret'));
    }
    fs.renameSync(apps, `${apps}-real`);
    fs.symlinkSync(`${apps}-real`, apps);
    assert.equal((await get(`/preview/${b.id}/a/thr/`)).status, 404);
  } finally {
    fs.rmSync(apps, { force: true });
    if (fs.existsSync(`${apps}-real`)) fs.renameSync(`${apps}-real`, apps);
  }
  assert.equal((await post(`/api/build/${b.id}/drop`)).status, 200);
});

test('preview ignores a forged record pointing at the main checkout or a plain directory', async () => {
  const storeFile = path.join(repo, 'gitdir', 'builds.jsonl');
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(path.join(plain, 'apps', 'one'), { recursive: true });
  fs.writeFileSync(path.join(plain, 'apps', 'one', 'index.html'), 'plain');
  const forge = (id, worktree) => fs.appendFileSync(storeFile, JSON.stringify({
    id, slug: 'forged', request: 'forged', state: 'pending', branch: 'build/forged', worktree,
    session: null, touched: ['apps'], apps: ['one'], at: new Date().toISOString(), by: 'laptop', note: null,
  }) + '\n');
  forge('forged-0000', repo);
  forge('forged-0001', plain);
  const listed = (await (await get('/api/builds')).json()).map((x) => x.id);
  assert.ok(listed.includes('forged-0000'));
  assert.ok(listed.includes('forged-0001'));
  assert.equal((await get('/preview/forged-0000/a/one/')).status, 404);
  assert.equal((await get('/preview/forged-0001/a/one/')).status, 404);
});

const postJson = (p, body, headers = { 'X-Yolo-Build': '1' }) => fetch(base + p, {
  method: 'POST',
  headers: { ...bearer(), 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

function fakeClaude(root, { hold = null, also = '' } = {}) {
  const file = path.join(root, `claude-${Math.random().toString(16).slice(2, 10)}`);
  fs.writeFileSync(file, `#!/bin/sh
SID=
while [ $# -gt 0 ]; do [ "$1" = --session-id ] && SID=$2; [ "$1" = --resume ] && SID=$2; shift; done
${hold ? `while [ -d "${path.dirname(hold)}" ] && [ ! -f "${hold}" ]; do sleep 0.1; done` : ''}
mkdir -p apps/fake; echo "$SID" > apps/fake/index.html; ${also}git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`, { mode: 0o755 });
  return file;
}

async function waitOn(base0, id, state, ms = WAIT) {
  const ended = ['pending', 'merged', 'failed', 'dropped', 'asking'];
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      last = (await (await fetch(base0 + '/api/history')).json()).find((b) => b.id === id);
    } catch (e) { if (!dropped(e) || Date.now() >= end) throw e; }
    if (last && last.state === state) return last;
    const over = last && ended.includes(last.state) && ended.indexOf(last.state) > ended.indexOf(state);
    if (over || Date.now() >= end) assert.fail(`build ${id} did not reach ${state}, last ${last && last.state} ${last && last.note}`);
    await sleep(100);
  }
}
const waitState = (id, state) => waitOn(base, id, state);

test('headless build routes', async (t) => {
  const savedHome = process.env.HOME;
  const savedClaude = process.env.YOLO_CLAUDE;
  const fakeHome = path.join(tmp, 'home');
  accepted(fakeHome);
  process.env.HOME = fakeHome;
  t.after(() => {
    process.env.HOME = savedHome;
    if (savedClaude === undefined) delete process.env.YOLO_CLAUDE;
    else process.env.YOLO_CLAUDE = savedClaude;
  });

  await t.test('POST /api/build returns a building record that reaches pending', async () => {
    process.env.YOLO_CLAUDE = fakeClaude(tmp);
    const r = await postJson('/api/build', { request: 'habit tracker' });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.build.state, 'building');
    assert.equal(j.build.request, 'habit tracker');
    const done = await waitState(j.build.id, 'pending');
    assert.deepEqual(done.preview, [`/preview/${j.build.id}/a/fake/`]);
    assert.equal((await postJson(`/api/build/${j.build.id}/drop`, {})).status, 200);
  });

  await t.test('an app-only run merges on its own, and a merged entry restores its version', async () => {
    const installs = [];
    const posts = [];
    const fetchImpl = async (url, init) => { posts.push({ url, signal: init.signal, body: JSON.parse(init.body) }); return { ok: posts.length > 1, status: posts.length > 1 ? 202 : 500 }; };
    const s = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), install: (o) => { installs.push(o); return { ok: true }; }, restart: () => true, notifyUrl: 'http://notify.test/api/notify', fetchImpl });
    const b2 = await listen(s);
    const post2 = (p, body) => fetch(b2 + p, { method: 'POST', headers: { ...bearer(), 'Content-Type': 'application/json', 'X-Yolo-Build': '1' }, body: JSON.stringify(body) });
    const history = async (id) => (await (await fetch(b2 + '/api/history')).json()).find((b) => b.id === id);
    const wait = (id, state) => waitOn(b2, id, state);
    const idle = () => until('host idle', async () => !(await deployOn(b2)).busy);
    try {
      process.env.YOLO_CLAUDE = fakeClaude(tmp);
      const r1 = await post2('/api/build', { request: 'fake one' });
      assert.equal(r1.status, 200, await r1.clone().text());
      const first = (await r1.json()).build;
      const merged1 = await wait(first.id, 'merged');
      await idle();
      assert.match(merged1.commit, /^[0-9a-f]{40}$/);
      assert.deepEqual(merged1.touched, ['apps']);
      const v1 = await (await fetch(b2 + '/a/fake/index.html')).text();
      assert.equal(v1.trim(), first.session, 'the first run landed on main without a tap');
      assert.deepEqual(installs, [], 'an app-only merge installs nothing');
      assert.equal(posts.length, 1, 'one post per run end');
      assert.equal(posts[0].url, 'http://notify.test/api/notify');
      assert.ok(posts[0].signal instanceof AbortSignal);
      assert.deepEqual(posts[0].body, { id: `yolo-${first.id}-merged`, title: 'Merged', body: 'fake one', tag: `yolo-${first.id}`, urgent: false });

      process.env.YOLO_CLAUDE = fakeClaude(tmp);
      const r2 = await post2('/api/build', { request: 'fake two' });
      assert.equal(r2.status, 200, await r2.clone().text());
      const second = (await r2.json()).build;
      const merged2 = await wait(second.id, 'merged');
      await idle();
      const v2 = await (await fetch(b2 + '/a/fake/index.html')).text();
      assert.equal(v2.trim(), second.session);
      assert.notEqual(v1, v2);
      assert.equal(posts.length, 2, 'the failed first post did not stop the second');
      assert.equal(posts[1].body.id, `yolo-${second.id}-merged`);

      process.env.YOLO_CLAUDE = fakeClaude(tmp, { also: 'exit 3; ' });
      const r3 = await post2('/api/build', { request: 'fake three' });
      assert.equal(r3.status, 200, await r3.clone().text());
      const failing = (await r3.json()).build;
      const failed3 = await wait(failing.id, 'failed');
      await idle();
      await until('the third post', () => posts.length >= 3);
      assert.equal(posts.length, 3);
      assert.equal(posts[2].body.id, `yolo-${failing.id}-failed`);
      assert.equal(posts[2].body.title, 'Build failed');
      assert.equal(posts[2].body.urgent, true);
      assert.equal(posts[2].body.body, failed3.note);
      assert.equal((await post2(`/api/build/${failing.id}/drop`, {})).status, 200);

      const same = await post2(`/api/build/${merged2.id}/restore`, { app: 'fake' });
      assert.equal(same.status, 409);
      assert.match((await same.json()).error, /already at/);
      assert.equal((await post2(`/api/build/${merged1.id}/restore`, { app: 'nope' })).status, 409);
      assert.equal((await post2(`/api/build/${merged1.id}/restore`, { app: 5 })).status, 400);
      assert.equal((await post2('/api/build/nope/restore', { app: 'fake' })).status, 404);
      assert.equal((await fetch(b2 + `/api/build/${merged1.id}/restore`)).status, 405);
      const r = await post2(`/api/build/${merged1.id}/restore`, { app: 'fake' });
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.equal(j.ok, true);
      assert.equal(j.build.state, 'pending', 'answered once the restore build is pending');
      assert.equal(j.build.app, 'fake');
      assert.deepEqual(j.build.restore, { id: merged1.id, commit: merged1.commit });
      assert.match(j.build.request, /^Restore fake to [0-9a-f]{7}: fake one$/);
      await wait(j.build.id, 'merged');
      await idle();
      assert.equal((await (await fetch(b2 + '/a/fake/index.html')).text()).trim(), first.session, 'the old version is deployed again');
      const open = (await (await fetch(b2 + '/api/builds')).json()).filter((b) => b.app === 'fake' || b.slug.startsWith('fake'));
      assert.deepEqual(open.map((b) => [b.id, b.state, b.note]), [], 'nothing left open on the app');

      process.env.YOLO_CLAUDE = fakeClaude(tmp, { also: 'mkdir -p host; echo x > host/stray.mjs; ' });
      const third = (await (await post2('/api/build', { request: 'fake three' })).json()).build;
      const held = await wait(third.id, 'pending');
      const still = await until('the note', async () => { const x = await history(third.id); return x.note ? x : null; });
      await idle();
      assert.equal(still.state, 'pending');
      assert.match(still.note, /waits for a tap: touches apps, host/);
      await until('the fourth post', () => posts.length >= 4);
      assert.equal(posts.length, 4);
      assert.deepEqual(posts[3].body, { id: `yolo-${third.id}-pending`, title: 'Ready to view', body: still.note, tag: `yolo-${third.id}`, urgent: false });
      assert.equal((await post2(`/api/build/${third.id}/drop`, {})).status, 200);
      void held;
      assert.deepEqual(await (await fetch(b2 + '/api/deploy')).json(), { install: null, restart: 'idle', busy: false, twoRepos: true });
    } finally { s.close(); }
  });

  await t.test('the header, the body and the request are checked', async () => {
    process.env.YOLO_CLAUDE = fakeClaude(tmp);
    assert.equal((await postJson('/api/build', { request: 'x' }, {})).status, 403);
    const evil = await raw('POST', '/api/build', { 'X-Yolo-Build': '1', Origin: 'https://evil.example' });
    assert.equal(evil.status, 403);
    assert.equal((await postJson('/api/build', '{nope')).status, 400);
    assert.equal((await postJson('/api/build', { request: 5 })).status, 400);
    assert.equal((await postJson('/api/build', { request: 'x'.repeat(70 * 1024) })).status, 413);
    const empty = await postJson('/api/build', { request: '' });
    assert.equal(empty.status, 409);
    assert.equal((await empty.json()).ok, false);
    assert.equal((await get('/api/build')).status, 405);
    assert.equal((await get('/api/build/nope/continue')).status, 405);
  });

  await t.test('continue: unknown id is 404; a finished build resumes; merge and drop are busy while it runs', async () => {
    process.env.YOLO_CLAUDE = fakeClaude(tmp);
    const first = await (await postJson('/api/build', { request: 'recipe box' })).json();
    const id = first.build.id;
    await waitState(id, 'pending');

    assert.equal((await postJson('/api/build/nope-0000/continue', { text: 'more' })).status, 404);
    assert.equal((await postJson(`/api/build/${id}/continue`, { text: 'more' }, {})).status, 403);
    assert.equal((await postJson(`/api/build/${id}/continue`, { text: '' })).status, 409);
    assert.equal((await postJson(`/api/build/${id}/continue`, { text: 5 })).status, 400);

    const hold = path.join(tmp, 'hold-continue');
    process.env.YOLO_CLAUDE = fakeClaude(tmp, { hold });
    const c = await postJson(`/api/build/${id}/continue`, { text: 'add tags' });
    assert.equal(c.status, 200);
    assert.equal((await c.json()).build.state, 'building');

    assert.equal((await postJson(`/api/build/${id}/continue`, { text: 'again' })).status, 409);
    for (const verb of ['merge', 'drop']) {
      const r = await post(`/api/build/${id}/${verb}`);
      assert.equal(r.status, 409, verb);
      assert.deepEqual(await r.json(), { ok: false, error: 'busy' });
    }
    fs.writeFileSync(hold, '');
    await waitState(id, 'pending');
    await until('the drop went through', async () => (await post(`/api/build/${id}/drop`)).status === 200);
  });
});

test('launcher carries the composer and the build strings', async () => {
  const t = await (await get('/')).text() + await (await get('/launcher/model.js')).text() + await (await get('/launcher/launcher.js')).text();
  assert.ok(t.includes('id="composer"'));
  assert.ok(t.includes('id="text"'));
  for (const s of ['Describe your app', 'Describe your change', 'Queued', 'Building', 'Ready to merge', 'Failed', 'Merge', 'Drop', 'Preview', '/api/build', '/continue', 'Remove the app']) assert.ok(t.includes(s), s);
  assert.ok(!t.includes('—'));
});

test('a run in flight does not hold the restart, and the next host adopts it', async (t) => {
  const phone = pairedPhone(newDevicesDir());
  const savedHome = process.env.HOME;
  const savedClaude = process.env.YOLO_CLAUDE;
  const fakeHome = path.join(tmp, 'home-adopt');
  accepted(fakeHome);
  process.env.HOME = fakeHome;
  const hold = path.join(tmp, 'hold-adopt');
  process.env.YOLO_CLAUDE = fakeClaude(tmp, { hold });
  t.after(() => {
    process.env.HOME = savedHome;
    if (savedClaude === undefined) delete process.env.YOLO_CLAUDE;
    else process.env.YOLO_CLAUDE = savedClaude;
  });
  let restarts = 0;
  const s = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), ...phone.options, autoMerge: false, install: () => ({ ok: true }), restart: () => { restarts++; return true; } });
  const sBase = await listen(s);
  const postTo2 = (b0, p, body) => fetch(b0 + p, { method: 'POST', headers: { ...bearer(), 'Content-Type': 'application/json', 'X-Yolo-Build': '1' }, body: JSON.stringify(body) });
  const stateOn = async (b0, id) => (await (await fetch(b0 + '/api/history')).json()).find((b) => b.id === id);
  let s2 = null;
  try {
    const r = await postTo2(sBase, '/api/build', { request: 'slow one' });
    assert.equal(r.status, 200);
    const run = (await r.json()).build;
    assert.equal(run.state, 'building');
    const pid = await until('the runner pid', async () => (await stateOn(sBase, run.id)).pid);

    const b = await start({ cwd: repo, request: 'host change', by: 'laptop' });
    fs.mkdirSync(path.join(b.worktree, 'host'), { recursive: true });
    fs.writeFileSync(path.join(b.worktree, 'host', 'y.mjs'), 'y');
    git(b.worktree, 'config', 'user.email', 't@example.com');
    git(b.worktree, 'config', 'user.name', 't');
    commitAll(b.worktree, 'host y');
    assert.equal((await ready({ cwd: repo, id: b.id })).state, 'pending');
    const m = await phone.merge(sBase, b.id);
    assert.equal((await m.json()).build.state, 'merged');
    const d = await (await fetch(sBase + '/api/deploy')).json();
    assert.equal(d.restart, 'restarting');
    assert.equal(d.busy, false);
    assert.equal(restarts, 1);
    assert.equal((await stateOn(sBase, run.id)).state, 'building');
    assert.doesNotThrow(() => process.kill(pid, 0));

    s2 = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), install: () => ({ ok: true }), restart: () => true });
    const b2 = await listen(s2);
    const { adopted, failed, merging } = s2.adopt();
    assert.deepEqual(adopted.map((x) => x.id), [run.id]);
    assert.deepEqual(failed, []);
    assert.deepEqual(merging, []);
    fs.writeFileSync(hold, '');
    const merged = await waitOn(b2, run.id, 'merged');
    assert.ok(merged.commit);
    assert.ok(fs.existsSync(path.join(repo, 'apps', 'fake')));

    const s4 = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), autoMerge: false, install: () => ({ ok: true }), restart: () => true });
    const b4 = await listen(s4);
    const s3 = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, ...identity(), install: () => ({ ok: true }), restart: () => true });
    const b3 = await listen(s3);
    try {
      process.env.YOLO_CLAUDE = fakeClaude(tmp);
      const r3 = await postTo2(b4, '/api/build', { request: 'ended alone' });
      assert.equal(r3.status, 200, await r3.clone().text());
      const run3 = (await r3.json()).build;
      await waitOn(b4, run3.id, 'pending');
      assert.deepEqual(s3.adopt().merging.map((x) => x.id), [run3.id]);
      await waitOn(b3, run3.id, 'merged');
    } finally { s3.close(); s4.close(); }
  } finally {
    s.close();
    if (s2) s2.close();
  }
});
