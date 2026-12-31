import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { start, drop } from '../host/build.mjs';
import { createQueue, QUEUE_MAX } from '../host/queue.mjs';
import { closeBuilds, closeServers, tempDir } from './lifecycle.mjs';
import { pairedPhone } from './phone.mjs';
import { accepted } from './accepted.mjs';

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');
process.env.YOLO_AUTOMERGE_FILE = path.join(path.dirname(process.env.YOLO_REVIEW_FILE), 'automerge.json');
fs.writeFileSync(process.env.YOLO_AUTOMERGE_FILE, '{"auto":true,"apps":{}}\n');

let tmp, repo, tokenPath, token, savedHome, savedClaude;
const servers = [];

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WAIT = 120000;
const dropped = (e) => e instanceof TypeError && e.message === 'fetch failed';

async function host(opts = {}) {
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, editLock: false, queuePoll: 100,
    tailnet: { owner: async () => 'me@example.com', login: async () => null }, ...opts,
  });
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const call = (p, body, headers = { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` }) => fetch(base + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}),
  });
  const read = async (p) => (await fetch(base + p)).json();
  const record = async (id) => (await read('/api/history')).find((b) => b.id === id);
  const until = async (what, fn, ms = WAIT) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      let v = null;
      try { v = await fn(); } catch (e) { if (!dropped(e)) throw e; }
      if (v) return v;
      await sleep(100);
    }
    assert.fail(`timed out: ${what}`);
  };
  const state = (id, want) => until(`${id} ${want}`, async () => { const r = await record(id); return r && r.state === want ? r : null; });
  const idle = () => until('host idle', async () => !(await read('/api/deploy')).busy);
  return { s, base, call, read, record, until, state, idle };
}

function fakeClaude(root, sleepSec = 0, hold = null) {
  const file = path.join(root, `claude-${crypto.randomBytes(4).toString('hex')}`);
  fs.writeFileSync(file, `#!/bin/sh
SID=; P=
while [ $# -gt 0 ]; do [ "$1" = -p ] && P=$2; [ "$1" = --session-id ] && SID=$2; shift; done
${sleepSec ? `sleep ${sleepSec}` : ''}
${hold ? `while [ -d "${path.dirname(hold)}" ] && [ ! -f "${hold}" ]; do sleep 0.1; done` : ''}
LINE=$(printf '%s\\n' "$P" | head -1)
case "$LINE" in yolo*) echo "$LINE" >> yolo.txt;; *) echo "$LINE" >> apps/one/log.txt;; esac
git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`, { mode: 0o755 });
  return file;
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-queue-'));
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
  fs.mkdirSync(path.join(repo, 'apps', 'one'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'index.html'), '<h1>one</h1>');
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'manifest.json'), JSON.stringify({ name: 'One' }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  savedHome = process.env.HOME;
  savedClaude = process.env.YOLO_CLAUDE;
  process.env.HOME = path.join(tmp, 'home');
  accepted(process.env.HOME);
  process.env.YOLO_CLAUDE = fakeClaude(tmp, 1);
});

afterEach(async () => {
  closeServers(servers);
  await closeBuilds(repo);
});

after(() => {
  process.env.HOME = savedHome;
  if (savedClaude === undefined) delete process.env.YOLO_CLAUDE;
  else process.env.YOLO_CLAUDE = savedClaude;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the queue file keeps items and the yolo pointer across a reload', () => {
  const file = path.join(tmp, 'conf', 'queue.json');
  const q = createQueue(file);
  const a = q.add({ text: 'one', app: 'tuner' });
  const b = q.add({ text: 'two' });
  assert.match(a.id, /^q-[0-9a-f]{6}$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  q.fail(a.id, 'refused');
  assert.equal(q.items()[0].error, 'refused');
  const again = createQueue(file);
  assert.deepEqual(again.items().map((i) => [i.id, i.app, i.text, i.error]), [[a.id, 'tuner', 'one', null], [b.id, null, 'two', null]]);
  assert.deepEqual([a.agent, a.attach], [null, []]);
  const held = again.add({ text: 'three', app: 'tuner', agent: 'codex', model: 'opus', effort: 'max', ask: true, attach: ['0123456789abcdef.jpg'], build: 'tuner-0009' });
  assert.deepEqual(createQueue(file).items().find((i) => i.id === held.id), { ...held }, 'agent, effort, ask, attach and build survive a reload');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.items.find((i) => i.id === held.id).attach = ['../x.jpg', '0123456789abcdef.png', 7];
  fs.writeFileSync(file, JSON.stringify(raw));
  assert.deepEqual(createQueue(file).items().find((i) => i.id === held.id).attach, ['0123456789abcdef.png'], 'an id that does not fit is dropped on load');
  again.unbind(held.id, 'gone');
  const loose = createQueue(file).items().find((i) => i.id === held.id);
  assert.equal(loose.build, null);
  assert.equal(again.items().find((i) => i.id === held.id).error, 'gone');
  again.remove(held.id);
  again.started(a.id, 'tuner-0001');
  assert.equal(again.yolo(), null, 'an app item leaves the yolo pointer alone');
  again.started(b.id, 'two-0002');
  assert.equal(again.yolo(), 'two-0002');
  assert.equal(again.remove('q-nope'), false);
  const last = createQueue(file);
  assert.deepEqual(last.items(), []);
  assert.equal(last.yolo(), 'two-0002');
  for (let i = 0; i < QUEUE_MAX; i++) last.add({ text: `t${i}` });
  assert.equal(last.full(), true);
  fs.writeFileSync(file, 'not json');
  assert.deepEqual(createQueue(file).items(), [], 'an unreadable file is an empty queue');
});

test('a change to the queue that cannot be saved stays, and is saved later', () => {
  const dir = path.join(tmp, 'conf-full');
  const file = path.join(dir, 'queue.json');
  const q = createQueue(file);
  const [started, removed, held, moved] = [{}, {}, { build: 'one-0001' }, { app: 'cam' }].map((o, i) => q.add({ text: `t${i}`, ...o }).id);
  const now = (from) => [from.items().map((i) => [i.id, i.app, i.build]), from.yolo()];
  const before = now(q);
  fs.chmodSync(dir, 0o500);
  try {
    q.started(started, 't0-0001');
    q.remove(removed);
    q.unbind(held);
    q.retarget(moved, 'camera');
    q.flush();
    assert.equal(q.unsaved(), true);
    assert.deepEqual(now(createQueue(file)), before);
  } finally { fs.chmodSync(dir, 0o700); }
  const after = [[[held, null, null], [moved, 'camera', null]], 't0-0001'];
  assert.deepEqual(now(q), after);
  q.flush();
  assert.equal(q.unsaved(), false);
  assert.deepEqual(now(createQueue(file)), after);
});

test('POST /api/queue is held to the same checks as the build routes', async () => {
  const h = await host({ autoMerge: false });
  assert.equal((await h.call('/api/queue', { text: 'x' }, { Authorization: `Bearer ${token}` })).status, 403, 'no X-Yolo-Build');
  assert.equal((await h.call('/api/queue', { text: 'x' }, { 'X-Yolo-Build': '1' })).status, 401, 'no bearer');
  assert.equal((await h.call('/api/queue', { text: 'x' }, { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}`, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await h.call('/api/queue/q-000000/remove', {}, { 'X-Yolo-Build': '1' })).status, 401);
  for (const [body, why] of [[{ text: '   ' }, /empty/], [{ text: 7 }, /string/], [{ text: '!!! ???' }, /first words/], [{ text: 'x', app: 'Bad Slug' }, /bad app slug/], [{ text: 'x', model: 'a b' }, /bad model/], [{ text: 'x', agent: 'gpt' }, /^bad agent$/], [{ text: 'x', agent: 3 }, /^bad agent$/], [{ text: 'x', attach: ['nope.jpg'] }, /^bad attach$/], [{ text: 'x', attach: '0123456789abcdef.jpg' }, /^bad attach$/], [{ text: 'x', attach: ['0123456789abcdef.jpg'] }, /^bad attach$/]]) {
    const r = await h.call('/api/queue', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match((await r.json()).error, why);
  }
  assert.equal((await fetch(h.base + '/api/queue', { method: 'PUT' })).status, 405);
  assert.deepEqual(await h.read('/api/queue'), { items: [], yolo: null, appsLocked: false });
  const granted = await fetch(h.base + '/api/queue', { headers: { Origin: 'yolo://local' } });
  assert.equal(granted.headers.get('access-control-allow-origin'), 'yolo://local');
});

test('an app\'s instructions run one after another, each on the merge before it', async (t) => {
  const queuePath = path.join(tmp, 'conf-app', 'queue.json');
  const h = await host({ queuePath });
  const hold = path.join(tmp, 'hold-first');
  const timed = process.env.YOLO_CLAUDE;
  process.env.YOLO_CLAUDE = fakeClaude(tmp, 0, hold);
  t.after(() => { process.env.YOLO_CLAUDE = timed; });
  const r1 = await (await h.call('/api/queue', { text: 'first', app: 'one' })).json();
  assert.equal(r1.ok, true);
  assert.equal(r1.item, null);
  assert.equal(r1.build.state, 'building', 'a free lane starts at once');
  assert.equal(r1.build.app, 'one');
  const r2 = await (await h.call('/api/queue', { text: 'second', app: 'one' })).json();
  assert.equal(r2.build, null);
  assert.equal(r2.item.text, 'second');
  const r3 = await (await h.call('/api/queue', { text: 'third', app: 'one' })).json();
  const r4 = await (await h.call('/api/queue', { text: 'never', app: 'one' })).json();
  assert.deepEqual((await h.read('/api/queue')).items.map((i) => i.text), ['second', 'third', 'never']);
  assert.deepEqual(JSON.parse(fs.readFileSync(queuePath, 'utf8')).items.map((i) => i.text), ['second', 'third', 'never']);
  assert.equal((await h.call(`/api/queue/${r4.item.id}/remove`)).status, 200);
  assert.equal((await h.call(`/api/queue/${r4.item.id}/remove`)).status, 404);
  assert.equal((await h.record(r1.build.id)).state, 'building', 'the queue filled while the first ran');
  fs.writeFileSync(hold, '');

  await h.state(r1.build.id, 'merged');
  await h.until('queue drained', async () => (await h.read('/api/queue')).items.length === 0);
  const all = await h.until('three merged', async () => {
    const mine = (await h.read('/api/history')).filter((b) => b.app === 'one');
    return mine.length === 3 && mine.every((b) => b.state === 'merged') ? mine : null;
  });
  await h.idle();
  assert.deepEqual(all.map((b) => b.request).sort(), ['first', 'second', 'third']);
  assert.ok(all.every((b) => b.by === 'launcher'));
  assert.equal(fs.readFileSync(path.join(repo, 'apps', 'one', 'log.txt'), 'utf8'), 'first\nsecond\nthird\n', 'each built on the one before');
  assert.equal(r3.item.text, 'third');
  assert.deepEqual(JSON.parse(fs.readFileSync(queuePath, 'utf8')).items, []);
});

test('the yolo lane holds the next instruction until the last one is merged or dropped', async () => {
  const phone = pairedPhone(tempDir('yolo-devices-'));
  const h = await host({ autoMerge: false, ...phone.options });
  const r1 = await (await h.call('/api/queue', { text: 'yolo change one' })).json();
  assert.equal(r1.build.state, 'building');
  assert.equal(r1.build.app, null);
  assert.equal((await h.read('/api/queue')).yolo, r1.build.id);
  const r2 = await (await h.call('/api/queue', { text: 'yolo change two' })).json();
  assert.equal(r2.build, null);
  assert.equal(r2.item.app, null);
  const other = await (await h.call('/api/queue', { text: 'app change', app: 'one' })).json();
  assert.equal(other.build.state, 'building');

  await h.state(r1.build.id, 'pending');
  await h.state(other.build.id, 'pending');
  await h.s.pump();
  await sleep(400);
  assert.deepEqual((await h.read('/api/queue')).items.map((i) => i.text), ['yolo change two'], 'a pending build still holds its lane');

  assert.equal((await phone.merge(h.base, r1.build.id)).status, 200);
  const second = await h.until('the second started', async () => (await h.read('/api/builds')).find((b) => b.request === 'yolo change two'));
  assert.equal((await h.read('/api/queue')).yolo, second.id);
  assert.deepEqual((await h.read('/api/queue')).items, []);
  const r3 = await (await h.call('/api/queue', { text: 'yolo change three' })).json();
  assert.equal(r3.build, null, 'queued behind the second');
  await h.state(second.id, 'pending');
  assert.equal(fs.readFileSync(path.join(second.worktree, 'yolo.txt'), 'utf8'), 'yolo change one\nyolo change two\n', 'the second started from the merged first');

  assert.equal((await h.call(`/api/build/${second.id}/drop`)).status, 200);
  const third = await h.until('the third started', async () => (await h.read('/api/builds')).find((b) => b.request === 'yolo change three'));
  await h.state(third.id, 'pending');
  for (const id of [third.id, other.build.id]) assert.equal((await h.call(`/api/build/${id}/drop`)).status, 200);
});

test('a start the builder refuses stays queued with the reason and is tried again', async () => {
  const h = await host({ autoMerge: false, queuePoll: 60000 });
  const taken = await start({ cwd: repo, request: 'yolo same words here', by: 'laptop' });
  const r = await (await h.call('/api/queue', { text: 'yolo same words here again' })).json();
  assert.equal(r.build, null);
  assert.match(r.item.error, /already uses yolo-same-words-here/);
  assert.match((await h.read('/api/queue')).items[0].error, /already uses/);
  await drop({ cwd: repo, id: taken.id, by: 'laptop' });
  const started = await h.s.pump();
  assert.equal(started.length, 1);
  assert.equal(started[0].build.request, 'yolo same words here again');
  assert.deepEqual((await h.read('/api/queue')).items, []);
  await h.state(started[0].build.id, 'pending');
  assert.equal((await h.call(`/api/build/${started[0].build.id}/drop`)).status, 200);
});
