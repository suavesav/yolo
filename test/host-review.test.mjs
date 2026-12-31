import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { reviewPath } from '../host/review.mjs';
import { closeBuilds, closeServers } from './lifecycle.mjs';
import { accepted } from './accepted.mjs';

let tmp, repo, tokenPath, token, home, fake, savedHome;
const servers = [];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AUTH = () => ({ 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` });

function fakeAgent() {
  const file = path.join(tmp, `agent-${crypto.randomBytes(4).toString('hex')}`);
  fs.writeFileSync(file, `#!/bin/sh
ROLE=build
for a in "$@"; do case "$a" in "You are the reviewer"*) ROLE=review;; esac; done
SID=
while [ $# -gt 0 ]; do [ "$1" = --session-id ] && SID=$2; [ "$1" = --resume ] && SID=$2; shift; done
[ $ROLE = review ] && echo x >> "${tmp}/reviewed"
echo "$ROLE $$" >> apps/one/log.txt
git add -A; git -c user.email=t@t -c user.name=t commit -q -m "$ROLE"
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`, { mode: 0o755 });
  return file;
}

const reviewed = () => { try { return fs.readFileSync(path.join(tmp, 'reviewed'), 'utf8').trim().split('\n').length; } catch { return 0; } };

async function host(opts = {}) {
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, editLock: false, queuePoll: 100, autoMerge: false, soloUrl: '',
    tailnet: { owner: async () => 'me@example.com', login: async () => null },
    runWith: { bin: fake, home }, ...opts,
  });
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const call = (p, body, headers = AUTH()) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body || {}) });
  const read = async (p) => (await fetch(base + p)).json();
  const record = async (id) => (await read('/api/history')).find((b) => b.id === id);
  const until = async (what, fn, ms = 120000) => {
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
  return { s, base, call, read, record, state, idle, until };
}

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-hostreview-')));
  tokenPath = path.join(tmp, 'host-token');
  token = `tok-${crypto.randomBytes(16).toString('hex')}`;
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  repo = path.join(tmp, 'repo');
  git(tmp, 'init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node -e 0' } }));
  fs.mkdirSync(path.join(repo, 'apps', 'one'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'index.html'), '<h1>one</h1>');
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'manifest.json'), JSON.stringify({ name: 'One' }));
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'), 'BRIEF\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  savedHome = process.env.HOME;
  home = path.join(tmp, 'home');
  process.env.HOME = home;
  accepted(home);
  delete process.env.YOLO_REVIEW_FILE;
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

test('the setting: medium on a fresh host, changed only by an admitted POST naming a level a build can run at', async () => {
  const h = await host();
  assert.deepEqual(await h.read('/api/settings/review'), { ok: true, level: 'medium', levels: ['low', 'medium'], soon: ['high'] });
  assert.ok(!fs.existsSync(reviewPath(home)));

  assert.equal((await h.call('/api/settings/review', { level: 'low' }, {})).status, 403);
  assert.equal((await h.call('/api/settings/review', { level: 'low' }, { 'X-Yolo-Build': '1' })).status, 401);
  assert.equal((await h.call('/api/settings/review', { level: 'low' }, { 'X-Yolo-Build': '1', Authorization: 'Bearer nope' })).status, 401);
  assert.equal((await h.call('/api/settings/review', { level: 'low' }, { ...AUTH(), Origin: 'https://evil.example' })).status, 403);
  assert.ok(!fs.existsSync(reviewPath(home)));

  for (const bad of [{ level: 'high' }, { level: 'none' }, { level: '' }, { level: null }, { level: 1 }, { level: ['low'] }, {}]) {
    const r = await h.call('/api/settings/review', bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.deepEqual(await r.json(), { ok: false, error: 'bad level' });
  }
  assert.equal((await h.call('/api/settings/review', 'not json')).status, 400);
  assert.equal((await h.call('/api/settings/review', { level: 'low', pad: 'x'.repeat(2000) })).status, 413);
  assert.ok(!fs.existsSync(reviewPath(home)));

  const ok = await h.call('/api/settings/review', { level: 'low' });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, level: 'low', levels: ['low', 'medium'], soon: ['high'] });
  assert.equal(fs.statSync(reviewPath(home)).mode & 0o777, 0o600);
  assert.equal((await h.read('/api/settings/review')).level, 'low');
  assert.equal((await (await host()).read('/api/settings/review')).level, 'low');

  for (const method of ['PUT', 'DELETE']) assert.equal((await fetch(h.base + '/api/settings/review', { method, headers: AUTH() })).status, 405);
  assert.equal((await h.call('/api/settings/review', { level: 'medium' })).status, 200);
});

test('a build runs at the setting, or at the level its request names, and a level that is not one starts nothing', async () => {
  const h = await host();
  assert.equal((await h.call('/api/settings/review', { level: 'low' })).status, 200);
  const before = reviewed();

  const a = await (await h.call('/api/build', { request: 'first thing' })).json();
  assert.equal(a.ok, true, a.error);
  assert.deepEqual({ level: a.build.review.level, by: a.build.review.by }, { level: 'low', by: 'setting' });
  await h.state(a.build.id, 'pending');
  assert.equal(reviewed(), before);

  const b = await (await h.call('/api/build', { request: 'second thing', review: 'medium' })).json();
  assert.equal(b.ok, true, b.error);
  assert.deepEqual({ level: b.build.review.level, by: b.build.review.by }, { level: 'medium', by: 'chip' });
  const done = await h.state(b.build.id, 'pending');
  assert.equal(reviewed(), before + 1);
  assert.equal(done.review.state, 'done');
  assert.equal(done.review.commits.length, 1);

  const n = (await h.read('/api/history')).length;
  for (const bad of ['high', 'none', '', null, 2, true]) {
    const r = await h.call('/api/build', { request: 'third thing', review: bad });
    assert.equal(r.status, 400, String(bad));
    assert.deepEqual(await r.json(), { ok: false, error: 'bad review' });
    const q = await h.call('/api/queue', { text: 'third thing', review: bad });
    assert.equal(q.status, 400, String(bad));
  }
  assert.equal((await h.read('/api/history')).length, n, 'no build was started');

  const c = await (await h.call(`/api/build/${a.build.id}/continue`, { text: 'more', review: 'medium' })).json();
  assert.equal(c.ok, true, c.error);
  assert.equal(c.build.review.level, 'low');
  await h.state(a.build.id, 'pending');
  assert.equal(reviewed(), before + 1);
  await h.idle();
});

test('a queued item keeps the level it was sent with', async () => {
  const h = await host();
  assert.equal((await h.call('/api/settings/review', { level: 'low' })).status, 200);
  const before = reviewed();
  const q = await (await h.call('/api/queue', { text: 'queued thing', review: 'medium' })).json();
  assert.equal(q.ok, true, q.error);
  const id = q.build ? q.build.id : (await h.until('the item started', async () => (await h.read('/api/history')).find((r) => r.request === 'queued thing'))).id;
  const done = await h.state(id, 'pending');
  assert.deepEqual({ level: done.review.level, by: done.review.by, state: done.review.state }, { level: 'medium', by: 'chip', state: 'done' });
  assert.equal(reviewed(), before + 1);
  await h.idle();
});
