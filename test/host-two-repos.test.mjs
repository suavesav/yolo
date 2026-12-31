import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { attachDir, getBuild, mergeLockPath, ready, saveAttach, start, transition } from '../host/build.mjs';
import { setModels } from '../host/agents.mjs';
import { createQueue } from '../host/queue.mjs';
import { ROOT_KEY } from '../host/repos.mjs';
import { commit, git, write } from './build-fixture.mjs';
import { closeBuilds, closeServers, tempDir } from './lifecycle.mjs';
import { pairedPhone } from './phone.mjs';
import { makeTwoRepos } from './two-repos-fixture.mjs';
import { accepted } from './accepted.mjs';

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');
const HOME = accepted(fs.realpathSync(tempDir('yolo-two-home-')));
process.env.HOME = HOME;

const servers = [];
const made = [];
const token = crypto.randomBytes(16).toString('hex');
const tokenPath = path.join(tempDir('yolo-two-token-'), 'host-token');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(16)]);
const AUTH = { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const AGENT = `#!/bin/sh
SID=; P=
while [ $# -gt 0 ]; do
  [ "$1" = -p ] && P=$2
  [ "$1" = --session-id ] && SID=$2
  [ "$1" = --resume ] && SID=$2
  shift
done
printf '%s\\n' "$P" > "$HOME/prompt"
printf '%s\\n' "$P" | sed -n 's/^Attached file (read it): //p' | while read -r f; do [ -f "$f" ] && echo "$f" >> "$HOME/attached"; done
case "$P" in
  "yolo's own checks"*) echo run >> "$HOME/fixes"; [ -e "$HOME/stubborn" ] || git rm -q apps/bad/BAD;;
  *bad*) mkdir -p apps/bad; echo "$P" | head -1 >> apps/bad/index.html; touch apps/bad/BAD;;
  yolo*) echo x >> yolo.txt;;
  "The folder name"*) echo run >> "$HOME/renames"; [ -e "$HOME/stubborn" ] || git mv apps/tip apps/tip2;;
  *tip*) mkdir -p apps/tip; echo mine > apps/tip/index.html;;
  *) mkdir -p apps/one; echo "$P" | head -1 >> apps/one/log.txt;;
esac
git add -A; git -c user.email=t@t -c user.name=t commit -q --allow-empty -m "$(date +%s%N)"
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`;
let bin;

before(() => {
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  bin = path.join(HOME, 'agent');
  fs.writeFileSync(bin, AGENT, { mode: 0o755 });
});

afterEach(async () => {
  closeServers(servers);
  for (const r of made.splice(0)) { await closeBuilds(r.yolo); await closeBuilds(r.apps); }
  for (const f of ['prompt', 'attached', 'renames', 'fixes', 'stubborn']) fs.rmSync(path.join(HOME, f), { force: true });
});

function repos({ live = true } = {}) {
  const r = makeTwoRepos();
  made.push(r);
  if (!live) git(r.apps, 'config', '--unset', ROOT_KEY);
  return { ...r, goLive: () => git(r.apps, 'config', ROOT_KEY, r.yolo) };
}

async function host({ yolo }, opts = {}) {
  const s = createServer({
    appsDir: path.join(yolo, 'apps'), repoDir: yolo, tokenPath, editLock: false, queuePoll: 100, autoMerge: false, soloUrl: '',
    tailnet: { owner: async () => 'me@example.com', login: async () => null }, restart: () => true, install: async () => ({ ok: true }),
    runWith: { bin, home: HOME }, ...opts,
  });
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const get = (p) => fetch(base + p);
  const read = async (p) => (await get(p)).json();
  const call = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...AUTH }, body: JSON.stringify(body || {}) });
    return { status: r.status, ...(await r.json()) };
  };
  const upload = async () => (await (await fetch(`${base}/api/attach`, { method: 'POST', headers: { 'Content-Type': 'image/png', ...AUTH }, body: PNG })).json()).id;
  return { s, base, get, read, call, upload };
}

async function until(what, fn, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(50);
  }
  return assert.fail(`timed out: ${what}`);
}
const settled = (repo, id) => until(`${id} ends`, () => { const r = getBuild(repo, id); return ['pending', 'failed', 'merged'].includes(r.state) ? r : null; });

async function pending(repo, file, text = 'x', request = `edit ${file} ${crypto.randomBytes(3).toString('hex')}`) {
  const rec = await start({ cwd: repo, request, by: 'launcher' });
  commit(rec.worktree, file, text);
  return ready({ cwd: repo, id: rec.id });
}

const record = (repo, id, patch) => {
  const rec = transition(repo, { id, slug: id.slice(0, -5), app: null, request: id, branch: `build/${id}`, worktree: path.join(repo, 'gone'), touched: [], apps: [], changes: [], by: 'launcher', note: null }, patch);
  return rec;
};

test('the apps a running host serves move to the apps repo in one step', async () => {
  const r = repos({ live: false });
  commit(r.yolo, 'apps/old/index.html', 'old');
  commit(r.apps, 'apps/one/manifest.json', '{"name":"One"}');
  const h = await host(r);
  const elsewhere = await host(r, { appsDir: path.join(tempDir('yolo-other-'), 'apps') });
  const dirs = async (x = h) => (await x.read('/api/apps')).map((a) => a.dir);
  assert.deepEqual(await dirs(), ['old']);
  assert.ok(!JSON.stringify(await h.read('/api/app-checks')).includes('"one"'));
  r.goLive();
  assert.deepEqual(await dirs(), ['one']);
  assert.deepEqual(h.s.apps().map((a) => a.dir), ['one']);
  assert.equal(await (await h.get('/a/one/')).text(), 'one\n');
  assert.equal((await h.get('/a/old/')).status, 404);
  const files = (await h.read('/api/manifest')).files.map((f) => f.path);
  assert.ok(files.includes('a/one/index.html') && !files.some((f) => f.startsWith('a/old/')));
  assert.ok((await (await h.get('/')).text()).includes('"dir":"one"'));
  assert.ok(!JSON.stringify(await h.read('/api/app-checks')).includes('"old"'), 'the checks kept for the old folder are not served');
  assert.deepEqual(await dirs(elsewhere), [], 'a folder that is not the repo\'s own apps stays');
  assert.equal((await h.call('/api/settings/merge', { app: 'one', auto: false })).apps.one, false);
  assert.equal((await h.call('/api/settings/merge', { app: 'old', auto: false })).status, 400);
});

test('one builds list and one history, and the apps repo\'s record of an id wins', async () => {
  const r = repos();
  const h = await host(r);
  record(r.yolo, 'old-0001', { state: 'merged', touched: ['apps'], apps: ['old'], commit: 'a'.repeat(40) });
  record(r.yolo, 'moved-0001', { state: 'pending', touched: ['apps'], apps: ['moved'] });
  await sleep(5);
  record(r.apps, 'moved-0001', { state: 'merged', touched: ['apps'], apps: ['moved'], note: 'moved' });
  await sleep(5);
  record(r.yolo, 'host-0001', { state: 'failed', touched: ['host'] });
  await sleep(5);
  record(r.apps, 'tip-0001', { state: 'failed' });
  const all = await h.read('/api/history');
  assert.deepEqual(all.map((b) => b.id), ['tip-0001', 'host-0001', 'moved-0001', 'old-0001']);
  assert.equal(all[2].note, 'moved');
  assert.deepEqual((await h.read('/api/builds')).map((b) => b.id).sort(), ['host-0001', 'tip-0001'], 'a build closed in the apps repo is not open through its old record');
});

test('every build route acts in the repo that holds the id', async () => {
  const r = repos();
  let restarts = 0;
  const installs = [];
  const phone = pairedPhone(tempDir('yolo-devices-'));
  const h = await host(r, { ...phone.options, restart: () => { restarts++; return false; }, install: async (o) => { installs.push(o); return { ok: true }; } });
  const a = await pending(r.apps, 'apps/tip/manifest.json', '{"name":"Tip","bridges":["photos"]}');
  const b = await pending(r.apps, 'apps/drop/index.html', 'drop me');
  const y = await pending(r.yolo, 'host/a.mjs', 'export const a = 2;\n');
  assert.equal(await (await h.get(`/preview/${b.id}/a/drop/`)).text(), 'drop me');
  const man = await h.get(`/preview/${a.id}/a/tip/manifest.json`);
  assert.equal(man.status, 200);
  assert.equal(man.headers.get('x-yolo-asks-at'), a.tested);
  assert.equal((await h.read(`/api/build/${a.id}/log`)).state, 'pending');
  assert.match(await (await h.get(`/api/build/${a.id}/stream`)).text(), /"state":"pending"/);
  assert.equal((await h.call(`/api/build/${b.id}/stop`)).error, 'not building');
  assert.equal((await h.call(`/api/build/${b.id}/retry`)).error, `build ${b.id} is pending; retry needs failed`);
  assert.match((await h.call(`/api/build/${b.id}/rebase`)).error, /needs needs-rebase/);
  assert.equal((await h.call(`/api/build/${b.id}/drop`)).build.state, 'dropped');
  assert.equal(getBuild(r.apps, b.id).state, 'dropped');

  const lock = mergeLockPath(r.yolo);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, id: 'x' }));
  const yoloHead = git(r.yolo, 'rev-parse', 'main');
  assert.equal((await h.call(`/api/build/${a.id}/merge`)).build.state, 'merged', 'the yolo repo\'s merge lock does not hold an app');
  assert.equal(git(r.yolo, 'rev-parse', 'main'), yoloHead);
  fs.rmSync(lock);
  assert.deepEqual([installs.length, restarts, (await h.read('/api/deploy')).restart], [0, 0, 'idle']);
  assert.deepEqual((await h.read('/api/apps')).map((x) => x.dir), ['one', 'tip']);

  const again = await pending(r.apps, 'apps/tip/manifest.json', '{"name":"Tip two"}');
  assert.equal((await h.call(`/api/build/${again.id}/merge`)).build.state, 'merged');
  const back = await h.call(`/api/build/${a.id}/restore`, { app: 'tip' });
  assert.equal(back.build.state, 'pending');
  assert.ok(getBuild(r.apps, back.build.id));

  assert.equal((await phone.merge(h.base, y.id)).json().build.state, 'merged');
  assert.equal(git(r.yolo, 'show', 'main:host/a.mjs'), 'export const a = 2;');
  assert.equal(restarts, 1);
  for (const what of ['merge', 'drop', 'stop', 'restore', 'continue', 'retry', 'rebase']) {
    assert.equal((await h.call(`/api/build/nope-0000/${what}`, { app: 'tip', text: 'x' })).status, 404, what);
  }
  for (const what of ['log', 'stream']) assert.equal((await h.get(`/api/build/nope-0000/${what}`)).status, 404, what);
});

test('a new app and an app\'s change start in the apps repo, yolo\'s own in yolo', async () => {
  const r = repos({ live: false });
  const h = await host(r);
  const first = (await h.call('/api/build', { request: 'make tip' })).build;
  assert.equal((await settled(r.yolo, first.id)).state, 'pending');
  await h.call(`/api/build/${first.id}/drop`);
  r.goLive();
  const plus = (await h.call('/api/build', { request: 'make tip' })).build;
  assert.equal((await settled(r.apps, plus.id)).state, 'pending');
  const more = await h.call(`/api/build/${plus.id}/continue`, { text: 'more tip' });
  assert.equal(more.status, 200);
  assert.equal((await settled(r.apps, plus.id)).changes.length, 1);
  const change = (await h.call('/api/queue', { text: 'change it', app: 'one' })).build;
  assert.equal((await settled(r.apps, change.id)).state, 'pending');
  await h.call(`/api/build/${change.id}/drop`);
  const remove = (await h.call('/api/build', { request: 'Remove the app One (apps/one)', app: 'one' })).build;
  assert.equal((await settled(r.apps, remove.id)).app, 'one');
  const own = (await h.call('/api/queue', { text: 'yolo change now' })).build;
  assert.equal((await settled(r.yolo, own.id)).state, 'pending');
  assert.equal((await h.read('/api/queue')).yolo, own.id);

  const held = (await h.call('/api/queue', { text: 'yolo change two', app: own.slug })).item;
  assert.equal(held.app, own.slug, 'typed on the page of an open yolo build, it waits for that build');
  assert.equal((await h.call(`/api/build/${own.id}/drop`)).status, 200);
  const next = await until('the item starts', async () => (await h.read('/api/builds')).find((b) => b.request === 'yolo change two'));
  assert.equal((await settled(r.yolo, next.id)).app, null);
});

test('a follow-up held for an app build is delivered in the apps repo', async () => {
  const r = repos();
  const rec = await start({ cwd: r.apps, request: 'change one', app: 'one', by: 'launcher' });
  commit(rec.worktree, 'apps/one/index.html', 'two');
  transition(r.apps, rec, { state: 'building', pid: process.pid, session: '11111111-1111-4111-8111-111111111111', started: new Date().toISOString() });
  const h = await host(r);
  assert.equal(h.s.adopt().adopted[0].id, rec.id);
  const item = (await h.call('/api/queue', { text: 'and this', app: 'one', build: rec.id })).item;
  assert.equal(item.build, rec.id);
  transition(r.apps, getBuild(r.apps, rec.id), { state: 'pending', pid: null });
  const done = await until('the follow-up ran', () => { const b = getBuild(r.apps, rec.id); return b.changes.length && b.state === 'pending' ? b : null; });
  assert.equal(done.changes[0].text, 'and this');
});

test('a photo is found by the repo that runs the build, and both stores are read and cleaned', async () => {
  const r = repos();
  const h = await host(r);
  const id = await h.upload();
  const plus = (await h.call('/api/build', { request: 'make tip', attach: [id] })).build;
  assert.deepEqual((await settled(r.apps, plus.id)).attach, [id]);
  const file = path.join(attachDir(r.apps), id);
  assert.equal(fs.readFileSync(path.join(HOME, 'attached'), 'utf8'), `${file}\n`);
  const queued = await h.upload();
  const change = (await h.call('/api/queue', { text: 'change it', app: 'one', attach: [queued] })).build;
  assert.deepEqual((await settled(r.apps, change.id)).attach, [queued]);
  const later = await h.upload();
  await h.call(`/api/build/${change.id}/continue`, { text: 'again', attach: [later] });
  assert.deepEqual((await settled(r.apps, change.id)).changes[0].attach, [later]);
  const only = saveAttach(r.apps, 'png', PNG);
  assert.equal((await h.get(`/api/attach/${only}`)).status, 200);
  const unused = await h.upload();
  assert.equal((await h.get(`/api/attach/${unused}`)).status, 200);
  assert.equal((await h.call('/api/build', { request: 'x', attach: ['0123456789abcdef.png'] })).error, 'bad attach');
  const gone = h.s.cleanAttach({ maxAge: -1 });
  assert.ok(gone.includes(only) && gone.includes(unused));
  assert.deepEqual([fs.readdirSync(attachDir(r.apps)), fs.readdirSync(attachDir(r.yolo))], [[], []]);
});

test('a host that starts adopts the runs of both repos', async () => {
  const r = repos();
  const now = new Date().toISOString();
  const running = { state: 'building', pid: process.pid, started: now };
  record(r.apps, 'app-0001', running);
  record(r.yolo, 'yolo-0001', running);
  record(r.apps, 'dead-0001', { ...running, pid: 999999 });
  record(r.yolo, 'both-0001', running);
  record(r.apps, 'both-0001', { state: 'merged' });
  const h = await host(r);
  const { adopted, failed } = h.s.adopt();
  assert.deepEqual(adopted.map((b) => b.id).sort(), ['app-0001', 'yolo-0001']);
  assert.deepEqual(failed.map((b) => b.id), ['dead-0001']);
  for (const [repo, id] of [[r.apps, 'app-0001'], [r.yolo, 'yolo-0001'], [r.yolo, 'both-0001']]) transition(repo, getBuild(repo, id), { state: 'dropped' });
});

test('an app build merges on its own, and an app set to Off waits', async () => {
  const r = repos();
  const h = await host(r, { autoMerge: true });
  await h.call('/api/settings/merge', { auto: true });
  const on = (await h.call('/api/build', { request: 'make tip' })).build;
  await until('merged', () => getBuild(r.apps, on.id).state === 'merged');
  assert.equal(git(r.apps, 'show', 'main:apps/tip/index.html'), 'mine');
  await h.call('/api/settings/merge', { app: 'one', auto: false });
  const off = (await h.call('/api/queue', { text: 'change it', app: 'one' })).build;
  await until('held', () => /auto-merge off/.test(getBuild(r.apps, off.id).note || ''));
  await h.call('/api/settings/merge', { app: 'one', auto: null });
});

test('a new app whose folder was taken is renamed by one more run', async () => {
  const r = repos();
  const h = await host(r);
  await pending(r.apps, 'apps/tip/index.html', 'first');
  const b = (await h.call('/api/build', { request: 'make tip as well' })).build;
  const done = await until('renamed', () => { const x = getBuild(r.apps, b.id); return x.state === 'pending' ? x : null; });
  assert.deepEqual(done.apps, ['tip2']);
  assert.equal(done.changes.length, 1);
  assert.match(done.changes[0].text, /apps\/tip/);
});

test('an app that fails only yolo\'s checks goes back to its agent once, and once more after the owner writes', async () => {
  const r = repos();
  const h = await host(r);
  const runs = () => { try { return fs.readFileSync(path.join(HOME, 'fixes'), 'utf8').trim().split('\n').length; } catch { return 0; } };
  const good = (await h.call('/api/build', { request: 'make a bad app' })).build;
  const done = await until('fixed', () => { const x = getBuild(r.apps, good.id); return x.state === 'pending' ? x : null; });
  assert.deepEqual([done.changes.map((c) => c.auto), done.checks, runs()], [['checks'], [], 1]);
  await h.call(`/api/build/${good.id}/drop`);

  closeServers(servers);
  fs.writeFileSync(path.join(HOME, 'stubborn'), '');
  const told = [];
  const h2 = await host(r, { notifyUrl: 'http://notify.test/', fetchImpl: async (_, o) => { told.push(JSON.parse(o.body)); return { ok: true }; } });
  const b = (await h2.call('/api/build', { request: 'make a bad app too' })).build;
  await until('told', () => told.length === 1);
  const end = getBuild(r.apps, b.id);
  assert.deepEqual([end.state, end.checks, end.changes.length, runs()], ['failed', ['apps'], 1, 2]);
  h2.s.adopt();
  await sleep(300);
  assert.equal(runs(), 2, 'not again at boot');
  await h2.call(`/api/build/${b.id}/continue`, { text: 'still a bad one' });
  await until('told again', () => told.length === 2);
  assert.deepEqual(getBuild(r.apps, b.id).changes.map((c) => c.auto ?? 'owner'), ['checks', 'owner', 'checks']);
  assert.equal(runs(), 3);
});

test('a queued Codex change waits for the model list, so a retired model is not run', async (t) => {
  t.after(() => setModels('codex', []));
  const r = repos();
  const queuePath = path.join(tempDir('yolo-two-queue-'), 'queue.json');
  createQueue(queuePath).add({ text: 'change it', app: 'one', agent: 'codex', model: 'gpt-5.6-sol' });
  let asked = 0;
  const h = await host(r, { queuePath, codexModels: async () => { asked++; await sleep(600); return ['gpt-6.2-sol']; } });
  const [started] = await h.s.pump();
  assert.equal(asked, 1);
  assert.equal((await settled(r.apps, started.build.id)).model, 'gpt-6.2-sol');
});

test('a folder that stays taken is tried twice and then left failed, across a restart too', async () => {
  const r = repos();
  fs.writeFileSync(path.join(HOME, 'stubborn'), '');
  const told = [];
  const h = await host(r, { notifyUrl: 'http://notify.test/', fetchImpl: async (_, o) => { told.push(JSON.parse(o.body)); return { ok: true }; } });
  await pending(r.apps, 'apps/tip/index.html', 'first');
  const b = (await h.call('/api/build', { request: 'make tip as well' })).build;
  await until('the owner is told', () => told.length);
  const end = getBuild(r.apps, b.id);
  assert.deepEqual([end.state, end.taken, end.changes.length], ['failed', ['tip'], 2]);
  const runs = () => fs.readFileSync(path.join(HOME, 'renames'), 'utf8').trim().split('\n').length;
  assert.equal(runs(), 2);

  closeServers(servers);
  const after = await host(r);
  after.s.adopt();
  await sleep(500);
  assert.equal(runs(), 2, 'a spent build is not tried again at boot');
  transition(r.apps, end, { changes: end.changes.slice(0, 1) });
  after.s.adopt();
  await until('one more', () => runs() === 3);
  await until('failed again', () => { const x = getBuild(r.apps, b.id); return x.state === 'failed' && x.changes.length === 2; });
  await sleep(500);
  assert.equal(runs(), 3);
  assert.equal(told.length, 1);
});

test('an item queued for the page of an ended yolo build becomes yolo\'s own', async () => {
  const r = repos();
  const queuePath = path.join(tempDir('yolo-two-queue-'), 'queue.json');
  record(r.yolo, 'fix-the-host-0001', { state: 'dropped' });
  record(r.apps, 'tuner-0001', { state: 'dropped' });
  const q = createQueue(queuePath);
  q.add({ text: 'yolo again', app: 'fix-the-host' });
  q.add({ text: 'change tuner', app: 'tuner' });
  const h = await host(r, { queuePath });
  const started = await h.s.pump();
  assert.deepEqual(started.map((s) => s.build.app), [null, 'tuner']);
  await settled(r.yolo, started[0].build.id);
  await settled(r.apps, started[1].build.id);
});

test('with no apps repo an app\'s builds stay in yolo', async () => {
  const r = repos({ live: false });
  write(r.yolo, 'apps/one/index.html', 'one');
  commit(r.yolo, 'apps/one/manifest.json', '{"name":"One"}');
  const h = await host(r);
  const b = (await h.call('/api/queue', { text: 'change it', app: 'one' })).build;
  assert.equal((await settled(r.yolo, b.id)).state, 'pending');
  assert.equal((await h.call(`/api/build/${b.id}/merge`)).build.state, 'merged');
});
