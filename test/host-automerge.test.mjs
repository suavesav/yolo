import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { automergePath } from '../host/automerge.mjs';
import { closeBuilds, closeServers } from './lifecycle.mjs';
import { accepted } from './accepted.mjs';

let tmp, repo, tokenPath, token, home, fake, savedHome;
const servers = [];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AUTH = () => ({ 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` });

function fakeAgent() {
  const file = path.join(tmp, 'agent');
  fs.writeFileSync(file, `#!/bin/sh
SID=; P=
while [ $# -gt 0 ]; do [ "$1" = -p ] && P=$2; [ "$1" = --session-id ] && SID=$2; [ "$1" = --resume ] && SID=$2; shift; done
for a in one two; do case "$(printf '%s\\n' "$P" | head -1)" in *$a*) echo "$$" >> apps/$a/log.txt;; esac; done
git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`, { mode: 0o755 });
  return file;
}

async function host(opts = {}) {
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, editLock: false, queuePoll: 100, soloUrl: '',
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
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-hostmerge-')));
  tokenPath = path.join(tmp, 'host-token');
  token = `tok-${crypto.randomBytes(16).toString('hex')}`;
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  repo = path.join(tmp, 'repo');
  git(tmp, 'init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node -e 0' } }));
  for (const dir of ['one', 'two']) {
    fs.mkdirSync(path.join(repo, 'apps', dir), { recursive: true });
    fs.writeFileSync(path.join(repo, 'apps', dir, 'index.html'), `<h1>${dir}</h1>`);
    fs.writeFileSync(path.join(repo, 'apps', dir, 'manifest.json'), JSON.stringify({ name: dir }));
  }
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'), 'BRIEF\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  savedHome = process.env.HOME;
  home = path.join(tmp, 'home');
  process.env.HOME = home;
  accepted(home);
  delete process.env.YOLO_AUTOMERGE_FILE;
  process.env.YOLO_REVIEW_FILE = path.join(tmp, 'review.json');
  fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');
  fake = fakeAgent();
});

afterEach(async () => {
  closeServers(servers);
  await closeBuilds(repo);
  fs.rmSync(automergePath(home), { force: true });
});

after(() => {
  process.env.HOME = savedHome;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const URL_ = '/api/settings/merge';
const HELD = 'waits for a tap: auto-merge off';
const built = async (h, request, app) => {
  const r = await h.call('/api/build', { request, app });
  assert.equal(r.status, 200);
  return (await r.json()).build.id;
};
const held = (h, id) => h.until(`${id} held`, async () => { const r = await h.record(id); assert.notEqual(r?.state, 'merged'); return r?.note === HELD ? r : null; });

test('the route: off at first, an admitted POST stores the yolo value or an app\'s', async () => {
  const h = await host();
  assert.deepEqual(await h.read(URL_), { ok: true, auto: false, apps: {} });
  assert.equal((await h.call(URL_, { auto: false }, {})).status, 403);
  assert.equal((await h.call(URL_, { auto: false }, { 'X-Yolo-Build': '1' })).status, 401);
  assert.equal((await h.call(URL_, { auto: false }, { ...AUTH(), Origin: 'https://evil.example' })).status, 403);
  for (const bad of [{}, { auto: null }, { auto: 'off' }, { app: 'one' }, { app: 'one', auto: 1 }, { app: 'none-such', auto: false }, { app: '../one', auto: false }, { app: null, auto: false }, 'not json']) {
    assert.equal((await h.call(URL_, bad)).status, 400, JSON.stringify(bad));
  }
  assert.ok(!fs.existsSync(automergePath(home)));
  assert.deepEqual(await (await h.call(URL_, { auto: true })).json(), { ok: true, auto: true, apps: {} });
  assert.deepEqual(await (await h.call(URL_, { app: 'one', auto: false })).json(), { ok: true, auto: true, apps: { one: false } });
  assert.deepEqual(await (await h.call(URL_, { auto: false })).json(), { ok: true, auto: false, apps: { one: false } });
  assert.deepEqual(await (await h.call(URL_, { app: 'one', auto: null })).json(), { ok: true, auto: false, apps: {} });
  assert.equal((await fetch(h.base + URL_, { method: 'PUT', headers: AUTH() })).status, 405);
  fs.writeFileSync(automergePath(home), '{"auto":false,"apps":{"gone":true,"two":true}}');
  assert.deepEqual((await h.read(URL_)).apps, { two: true });
  await h.call(URL_, { app: 'two', auto: null });
  await h.call(URL_, { auto: true });
});

test('an app turned off waits, a follow-up waits again, turning it on leaves it, the tap merges it', async () => {
  const pushes = [];
  const h = await host({ notifyUrl: 'http://notify.test/', fetchImpl: async (u, o) => { pushes.push(JSON.parse(o.body)); return { ok: true }; } });
  await h.call(URL_, { auto: true });
  await h.call(URL_, { app: 'one', auto: false });
  const id = await built(h, 'change one', 'one');
  const first = await held(h, id);
  assert.equal(first.state, 'pending');
  await h.until('push', () => pushes.length);
  assert.equal(pushes[0].body, 'change one', 'the request, not the note');
  await h.idle();

  const other = await built(h, 'change two', 'two');
  await h.state(other, 'merged');
  await h.idle();

  assert.equal((await h.call(`/api/build/${id}/continue`, { text: 'more one' })).status, 200);
  await h.until('second run', async () => { const r = await h.record(id); return r.tested !== first.tested && r.note === HELD; });
  await h.idle();

  await h.call(URL_, { app: 'one', auto: null });
  assert.deepEqual((await host()).s.adopt().merging, [], 'a host that starts leaves a held build');
  assert.equal((await h.record(id)).state, 'pending');
  const r = await h.call(`/api/build/${id}/merge`);
  assert.equal(r.status, 200, await r.text());
  assert.equal((await h.record(id)).state, 'merged');
});

test('off for yolo: an app turned on merges, one build over both apps waits, a restore merges', async () => {
  const h = await host();
  await h.call(URL_, { auto: false });
  await h.call(URL_, { app: 'one', auto: true });
  for (const request of ['change one', 'change one again']) {
    await h.state(await built(h, request, 'one'), 'merged');
    await h.idle();
  }
  const both = await built(h, 'change one and two', 'one');
  await held(h, both);
  await h.idle();
  assert.equal((await h.call(`/api/build/${both}/drop`)).status, 200);

  await h.call(URL_, { app: 'one', auto: false });
  const oldest = (await h.read('/api/history')).filter((b) => b.state === 'merged' && b.apps.includes('one')).at(-1);
  const r = await h.call(`/api/build/${oldest.id}/restore`, { app: 'one' });
  assert.equal(r.status, 200);
  await h.state((await r.json()).build.id, 'merged');
});
