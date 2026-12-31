import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { drop, logPath } from '../host/build.mjs';
import { closeBuilds, closeServers, tempDir } from './lifecycle.mjs';

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');
import { accepted } from './accepted.mjs';

let tmp, repo, attachDir, tokenPath, token, home, fake, savedHome;
const servers = [];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AUTH = () => ({ 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` });

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(64)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(16)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
const heif = (brand) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp'), Buffer.from(brand), Buffer.alloc(12)]);

function fakeAgent() {
  const file = path.join(tmp, `agent-${crypto.randomBytes(4).toString('hex')}`);
  fs.writeFileSync(file, `#!/bin/sh
SID=; CODEX=
[ "$1" = exec ] && CODEX=1
while [ $# -gt 0 ]; do [ "$1" = --session-id ] && SID=$2; [ "$1" = --resume ] && SID=$2; shift; done
[ -n "$CODEX" ] && echo '{"type":"thread.started","thread_id":"t-codex-1"}'
echo "run $$" >> apps/one/log.txt
git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake
[ -z "$CODEX" ] && echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
exit 0
`, { mode: 0o755 });
  return file;
}

async function host(opts = {}) {
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, editLock: false, queuePoll: 100, autoMerge: false, soloUrl: '',
    tailnet: { owner: async () => 'me@example.com', login: async () => null },
    runWith: { bin: fake, home }, ...opts,
  });
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const call = (p, body, headers = AUTH()) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
  const upload = (body, type = 'image/jpeg', headers = AUTH()) => fetch(base + '/api/attach', { method: 'POST', headers: { 'Content-Type': type, ...headers }, body });
  const stored = async (body, type) => {
    const r = await upload(body, type);
    assert.equal(r.status, 200);
    return (await r.json()).id;
  };
  const read = async (p) => (await fetch(base + p)).json();
  const record = async (id) => (await read('/api/history')).find((b) => b.id === id);
  const until = async (what, fn, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await sleep(100);
    }
    assert.fail(`timed out: ${what}`);
  };
  const state = (id, want) => until(`${id} ${want}`, async () => { const r = await record(id); return r && r.state === want ? r : null; });
  const idle = () => until('host idle', async () => !(await read('/api/deploy')).busy);
  return { s, base, call, upload, stored, read, record, state, idle };
}

function rawPost(base, { size, length }) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + '/api/attach');
    const headers = { 'Content-Type': 'image/jpeg', ...AUTH(), ...(length ? { 'Content-Length': String(length) } : {}) };
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers });
    req.on('response', (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      const done = () => { resolve({ status: res.statusCode, body }); req.destroy(); };
      res.on('end', done);
      res.on('error', done);
    });
    req.on('error', (e) => setTimeout(() => reject(e), 500));
    const chunk = Buffer.alloc(1024 * 1024, 0xff);
    chunk[1] = 0xd8;
    let sent = 0;
    const pump = () => {
      while (sent < size) {
        const n = Math.min(chunk.length, size - sent);
        sent += n;
        if (!req.write(chunk.subarray(0, n))) return void req.once('drain', pump);
      }
      if (!length) req.end();
    };
    pump();
  });
}

const lastRun = (id) => fs.readFileSync(logPath(repo, id), 'utf8').split('\n--- ').at(-1);

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-attach-')));
  tokenPath = path.join(tmp, 'host-token');
  token = `tok-${crypto.randomBytes(16).toString('hex')}`;
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  repo = path.join(tmp, 'repo');
  git(tmp, 'init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  attachDir = path.join(repo, 'gitdir', 'attach');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node -e 0' } }));
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'), 'BRIEF\n');
  fs.mkdirSync(path.join(repo, 'apps', 'one'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'index.html'), '<h1>one</h1>');
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'manifest.json'), JSON.stringify({ name: 'One' }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  savedHome = process.env.HOME;
  home = path.join(tmp, 'home');
  process.env.HOME = home;
  accepted(home);
  fake = fakeAgent();
});

afterEach(async () => {
  closeServers(servers);
  await closeBuilds(repo);
});

after(() => {
  process.env.HOME = savedHome;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('an upload is stored 0600 under a 0700 attach dir and served back', async () => {
  const h = await host();
  const r = await h.upload(JPG, 'image/jpeg; charset=binary');
  assert.equal(r.status, 200);
  const { ok, id } = await r.json();
  assert.equal(ok, true);
  assert.match(id, /^[a-f0-9]{16}\.jpg$/);
  assert.equal(fs.statSync(attachDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(attachDir, id)).mode & 0o777, 0o600);
  assert.deepEqual(fs.readFileSync(path.join(attachDir, id)), JPG);
  for (const [body, type, ext] of [[PNG, 'image/png', 'png'], [WEBP, 'image/webp', 'webp'], [heif('heic'), 'image/heic', 'heic'], [heif('mif1'), 'image/heic', 'heic']]) {
    assert.match(await h.stored(body, type), new RegExp(`^[a-f0-9]{16}\\.${ext}$`));
  }
  const g = await fetch(`${h.base}/api/attach/${id}`, { headers: { Origin: 'yolo://local' } });
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('content-type'), 'image/jpeg');
  assert.equal(g.headers.get('cache-control'), 'private, max-age=86400');
  assert.equal(g.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(g.headers.get('access-control-allow-origin'), 'yolo://local');
  assert.deepEqual(Buffer.from(await g.arrayBuffer()), JPG);
  for (const bad of ['nope', id.toUpperCase(), `${id.slice(0, 16)}.gif`, '..%2Fhost-token', '%2e%2e', `${'0'.repeat(16)}.jpg`]) {
    assert.equal((await fetch(`${h.base}/api/attach/${bad}`)).status, 404, bad);
  }
  assert.equal((await fetch(`${h.base}/api/attach`)).status, 405);
});

test('an upload is refused: no header 403, no token 401, wrong type 415, bad magic 400, too large 413', async () => {
  const h = await host();
  assert.equal((await h.upload(JPG, 'image/jpeg', { Authorization: `Bearer ${token}` })).status, 403);
  assert.equal((await h.upload(JPG, 'image/jpeg', { ...AUTH(), Origin: 'https://evil.example' })).status, 403);
  assert.equal((await h.upload(JPG, 'image/jpeg', { 'X-Yolo-Build': '1' })).status, 401);
  assert.equal((await h.upload(JPG, 'image/jpeg', { 'X-Yolo-Build': '1', Authorization: 'Bearer nope' })).status, 401);
  for (const type of ['text/plain', 'image/gif', 'application/octet-stream']) assert.equal((await h.upload(JPG, type)).status, 415, type);
  for (const [body, type] of [[JPG, 'image/png'], [PNG, 'image/jpeg'], [heif('avif'), 'image/heic'], [Buffer.from('RIFF....WAVE'), 'image/webp'], [Buffer.alloc(0), 'image/jpeg']]) {
    const r = await h.upload(body, type);
    assert.equal(r.status, 400, type);
    assert.deepEqual(await r.json(), { ok: false, error: 'not an image' });
  }
  const limit = 12 * 1024 * 1024;
  const declared = await rawPost(h.base, { size: 16, length: limit + 1 });
  assert.equal(declared.status, 413);
  const streamed = await rawPost(h.base, { size: limit + 2 * 1024 * 1024 });
  assert.equal(streamed.status, 413);
  assert.equal(JSON.parse(streamed.body).error, 'image too large');
  assert.equal((await rawPost(h.base, { size: limit })).status, 200, 'the limit itself is taken');
});

test('a link planted in the attach dir is neither served nor taken by a run route', async () => {
  const h = await host();
  fs.mkdirSync(attachDir, { recursive: true, mode: 0o700 });
  const planted = 'abcdefabcdefabcd.jpg';
  fs.symlinkSync(tokenPath, path.join(attachDir, planted));
  const hard = 'abcdefabcdef0000.jpg';
  fs.linkSync(tokenPath, path.join(attachDir, hard));
  for (const id of [planted, hard]) {
    assert.equal((await fetch(`${h.base}/api/attach/${id}`)).status, 404, id);
    const r = await h.call('/api/build', { request: 'linked pic', attach: [id] });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, 'bad attach');
  }
  assert.equal(fs.readFileSync(tokenPath, 'utf8'), `${token}\n`);
  fs.rmSync(path.join(attachDir, planted));
  fs.rmSync(path.join(attachDir, hard));
});

test('bad attach on build, continue and queue: malformed, too many, missing, not a list', async () => {
  const h = await host();
  const id = await h.stored(JPG);
  for (const attach of [['../../host-token'], [`${id}/x`], [id, id, id, id, id], ['0000000000000000.jpg'], id, [7], {}]) {
    for (const [p, body] of [['/api/build', { request: 'pics' }], ['/api/build/nope-0000/continue', { text: 'pics' }], ['/api/queue', { text: 'pics' }]]) {
      const r = await h.call(p, { ...body, attach });
      assert.equal(r.status, 400, `${p} ${JSON.stringify(attach)}`);
      assert.equal((await r.json()).error, 'bad attach');
    }
  }
  assert.deepEqual(await h.read('/api/queue'), { items: [], yolo: null, appsLocked: false });
  assert.deepEqual(await h.read('/api/builds'), []);
});

test('a run\'s prompt names its attachments by absolute path; a follow-up\'s names only its own', async () => {
  const h = await host();
  const a = await h.stored(JPG);
  const b = await h.stored(PNG, 'image/png');
  const r = await h.call('/api/build', { request: 'draw it', app: 'one', attach: [a] });
  assert.equal(r.status, 200);
  const build = (await r.json()).build;
  assert.deepEqual(build.attach, [a]);
  await h.state(build.id, 'pending');
  assert.ok(lastRun(build.id).includes(`draw it\n\nAttached file (read it): ${path.join(attachDir, a)}\n\nThis is yolo build`));
  await h.idle();
  const c = await h.call(`/api/build/${build.id}/continue`, { text: 'and this', attach: [b] });
  assert.equal(c.status, 200);
  const done = await h.state(build.id, 'pending').then(() => h.record(build.id));
  const run2 = lastRun(build.id);
  assert.ok(run2.includes(`and this\n\nAttached file (read it): ${path.join(attachDir, b)}\n\nCommit as you go`));
  assert.ok(!run2.includes(a));
  assert.deepEqual(done.attach, [a]);
  assert.deepEqual(done.changes.map((x) => x.attach), [[b]]);
  await h.idle();
  assert.equal((await h.call(`/api/build/${build.id}/drop`)).status, 200);
});

test('a queued item with agent codex runs codex with its attachment; a missing one is dropped and the item runs', async () => {
  const h = await host();
  const pic = await h.stored(JPG);
  const q = await (await h.call('/api/queue', { text: 'codex pic', app: 'one', agent: 'codex', attach: [pic] })).json();
  assert.equal(q.ok, true);
  assert.equal(q.build.agent, 'codex');
  const rec = await h.state(q.build.id, 'pending');
  assert.equal(rec.session, 't-codex-1');
  assert.deepEqual(rec.attach, [pic]);
  const run = lastRun(rec.id);
  assert.ok(run.split('\n')[0].includes(`${fake} exec --json`), run.split('\n')[0]);
  assert.ok(run.includes(`codex pic\n\nAttached file (read it): ${path.join(attachDir, pic)}\n\n`));
  await h.idle();
  assert.equal((await h.call(`/api/build/${rec.id}/drop`)).status, 200);

  const queuePath = path.join(tmp, 'conf-missing', 'queue.json');
  fs.mkdirSync(path.dirname(queuePath), { recursive: true });
  fs.writeFileSync(queuePath, JSON.stringify({ items: [{ id: 'q-bbbbbb', app: 'one', text: 'missing pic', agent: null, model: null, effort: null, ask: null, attach: ['0123456789abcdef.png'], build: null, at: new Date().toISOString() }], yolo: null }));
  const later = await host({ queuePath, queuePoll: 60000 });
  const [started] = await later.s.pump();
  assert.equal(started.item.id, 'q-bbbbbb');
  assert.equal(started.build.agent, 'claude');
  const ran = await later.state(started.build.id, 'pending');
  assert.ok(!('attach' in ran));
  assert.doesNotMatch(lastRun(ran.id), /Attached file/);
  await later.idle();
  await drop({ cwd: repo, id: ran.id });
});

test('the cleanup removes attachments older than a week, links included, and keeps the rest', async () => {
  const h = await host();
  const fresh = await h.stored(JPG);
  const old = await h.stored(PNG, 'image/png');
  const outside = path.join(tmp, 'outside.txt');
  fs.writeFileSync(outside, 'keep');
  const link = 'fedcba9876543210.jpg';
  fs.symlinkSync(outside, path.join(attachDir, link));
  const week = Date.now() / 1000 - 8 * 24 * 3600;
  fs.utimesSync(path.join(attachDir, old), week, week);
  fs.lutimesSync(path.join(attachDir, link), week, week);
  assert.deepEqual(h.s.cleanAttach().sort(), [link, old].sort());
  assert.ok(fs.existsSync(path.join(attachDir, fresh)));
  assert.ok(!fs.existsSync(path.join(attachDir, old)));
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.deepEqual(h.s.cleanAttach(), []);
});
