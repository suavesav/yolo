import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { getBuild, logPath, readBuilds, start, transition } from '../host/build.mjs';
import { createQueue, QUEUE_MAX } from '../host/queue.mjs';
import { PHONE_ONLY, UNLOCK_DUE } from '../host/unlocks.mjs';
import { closeBuilds, closeServers, tempDir } from './lifecycle.mjs';
import { accepted } from './accepted.mjs';
import { makeRepo } from './build-fixture.mjs';
import { pairedPhone } from './phone.mjs';

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');
const HOME = accepted(fs.realpathSync(tempDir('yolo-lock-home-')));
process.env.HOME = HOME;

const token = crypto.randomBytes(16).toString('hex');
const tokenPath = path.join(tempDir('yolo-lock-token-'), 'host-token');
const servers = [];
const LOCKED = { status: 409, ok: false, error: UNLOCK_DUE, unlock: true };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(16)]);
const AGENT = `#!/bin/sh
SID=; P=
while [ $# -gt 0 ]; do
  [ "$1" = -p ] && P=$2
  [ "$1" = --session-id ] && SID=$2
  [ "$1" = --resume ] && SID=$2
  shift
done
case "$P" in ask*)
  printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"QUESTION: Which color?\\nOPTION: Red\\nOPTION: Blue"}]}}'
  echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
  exit 0;;
esac
echo "$P" | head -1 >> yolo.txt
git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`;
let bin;
let repo;
let phone;

before(() => {
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  bin = path.join(HOME, 'agent');
  fs.writeFileSync(bin, AGENT, { mode: 0o755 });
});

beforeEach(() => {
  repo = makeRepo().repo;
  phone = pairedPhone(tempDir('yolo-devices-'));
});

afterEach(async () => {
  closeServers(servers);
  await closeBuilds(repo);
});

async function host(opts = {}) {
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, queuePoll: 50, autoMerge: false, soloUrl: '',
    restart: () => true, install: async () => ({ ok: true }), runWith: { bin, home: HOME }, ...phone.options, ...opts,
  });
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const say = async (p, body, extra) => { const r = await phone.post(base, p, body, extra); return { status: r.status, ...r.json() }; };
  const queue = async () => (await fetch(`${base}/api/queue`)).json();
  return { s, base, say, queue, unlock: () => phone.unlock(base) };
}

async function until(what, fn) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  return assert.fail(`timed out: ${what}`);
}
const reaches = (id, state) => until(`${id} ${state}`, () => { const r = getBuild(repo, id); return r.state === state ? r : null; });
const all = () => readBuilds(repo).size;
const requests = () => [...readBuilds(repo).values()].map((r) => r.request);
const texts = (id) => getBuild(repo, id).changes.map((c) => c.text);
const fromTerminal = (id) => {
  const rec = getBuild(repo, id);
  transition(repo, rec, { state: 'building', pid: process.pid, changes: [...rec.changes, { text: 'from a terminal', at: new Date().toISOString() }] });
};
function whenOpened(t, name, act) {
  const open = fs.openSync;
  const { mock } = t.mock.method(fs, 'openSync', (file, ...rest) => {
    if (String(file).endsWith(name)) {
      mock.restore();
      act();
    }
    return open.call(fs, file, ...rest);
  });
}
async function broken(request, patch = {}) {
  const rec = await start({ cwd: repo, request, by: 'launcher' });
  return transition(repo, rec, { state: 'failed', note: 'broke', ...patch });
}

test('nothing typed for Yolo starts or waits in line without an unlock', async () => {
  const h = await host();
  const asking = await start({ cwd: repo, request: 'failed one', by: 'launcher' });
  transition(repo, asking, { state: 'failed', note: 'broke' });
  const n = all();
  const ways = [
    ['/api/queue', { text: 'yolo change' }],
    ['/api/queue', { text: 'for an app that is still inside yolo', app: 'one' }],
    ['/api/queue', { text: 'held', build: asking.id }],
    ['/api/build', { request: 'a new app' }],
    ['/api/build', { request: 'an app', app: 'one' }],
    [`/api/build/${asking.id}/continue`, { text: 'more' }],
  ];
  for (const [p, body] of ways) {
    assert.deepEqual(await h.say(p, body), LOCKED, `${p} ${JSON.stringify(body)}`);
    for (const unlock of [null, 'yes', true, {}, { nonce: 'f'.repeat(32), signature: phone.sign('x') }]) assert.deepEqual(await h.say(p, { ...body, unlock }), LOCKED);
    const mac = await fetch(h.base + p, { method: 'POST', headers: { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    assert.deepEqual([mac.status, await mac.json()], [409, { ok: false, error: PHONE_ONLY }], 'a browser on the Mac');
  }
  assert.equal(all(), n);
  assert.deepEqual(await h.queue(), { items: [], yolo: null, appsLocked: true });
});

test('one unlock sends one message, and a second send with it is refused', async () => {
  const h = await host();
  const unlock = await h.unlock();
  const [a, b] = await Promise.all([1, 2].map((n) => h.say('/api/queue', { text: `yolo change ${n}`, unlock })));
  assert.deepEqual([a.status, b.status].sort(), [200, 409], 'two at the same time');
  assert.equal([a, b].filter((r) => r.unlock).length, 1);
  const { build } = [a, b].find((r) => r.ok);
  assert.equal(build.state, 'building');
  assert.deepEqual(await h.say('/api/queue', { text: 'yolo change 3', unlock }), LOCKED);
  await reaches(build.id, 'pending');
  assert.deepEqual(await h.say(`/api/build/${build.id}/continue`, { text: 'more', unlock }), LOCKED);
  assert.equal((await h.say(`/api/build/${build.id}/continue`, { text: 'more', unlock: await h.unlock() })).build.state, 'building');
  const made = await reaches(build.id, 'pending');
  assert.deepEqual(made.changes.map((c) => c.text), ['more']);
  assert.equal((await h.say('/api/build', { request: 'an app', unlock: await h.unlock() })).build.state, 'building');
});

test('an unlock is for the phone that signed it', async () => {
  const h = await host();
  const other = pairedPhone(phone.options.devicesDir, { node: 'nOTHER' });
  const { nonce } = (await phone.post(h.base, '/api/unlock', {}, { 'X-Yolo-Shell': '1' })).json();
  assert.deepEqual(await h.say('/api/queue', { text: 'yolo change', unlock: { nonce, signature: other.sign(nonce) } }), LOCKED);
  assert.equal(all(), 0);
});

test('a refused message gives the unlock back, and no other refusal asks for one', async () => {
  const h = await host();
  const unlock = await h.unlock();
  const same = await start({ cwd: repo, request: 'the same words', by: 'laptop' });
  const no = await h.say('/api/build', { request: 'the same words', unlock });
  assert.equal(no.status, 409);
  assert.match(no.error, /already uses/);
  assert.equal(no.unlock, undefined);
  for (const [p, body, status] of [
    ['/api/build', { request: 'x', attach: ['0123456789abcdef.png'] }, 400],
    ['/api/queue', { text: '   ' }, 400],
    ['/api/queue', { text: 'x', effort: 'nope' }, 400],
    ['/api/build/nope-0000/continue', { text: 'x' }, 404],
    [`/api/build/${same.id}/continue`, { text: '  ' }, 409],
  ]) {
    const r = await h.say(p, { ...body, unlock });
    assert.deepEqual([r.status, r.unlock], [status, undefined], `${p} ${JSON.stringify(body)}`);
  }
  assert.equal((await h.say('/api/queue', { text: 'yolo change', unlock })).ok, true, 'still good');
});

test('a request that is stored keeps its unlock when its run does not start', async () => {
  const h = await host();
  const unlock = await h.unlock();
  const brief = path.join(repo, 'docs', 'BUILD-BRIEF.md');
  const words = fs.readFileSync(brief);
  fs.rmSync(brief);
  const no = await h.say('/api/build', { request: 'the first one', unlock });
  fs.writeFileSync(brief, words);
  assert.equal(no.status, 409);
  assert.match(no.error, /no build brief/);
  assert.deepEqual(requests(), ['the first one'], 'Retry can start it');
  for (const [p, body] of [['/api/build', { request: 'the second one' }], ['/api/queue', { text: 'the second one' }]]) assert.deepEqual(await h.say(p, { ...body, unlock }), LOCKED);
  assert.deepEqual(requests(), ['the first one']);
});

test('a follow-up that is stored keeps its unlock when its run does not start, and the build is failed, not building', async () => {
  const h = await host();
  const blocked = await broken('its log cannot be opened');
  fs.mkdirSync(logPath(repo, blocked.id), { recursive: true });
  const long = await broken('too long to start', { changes: [{ text: 'x'.repeat(1200000), at: new Date().toISOString() }] });
  for (const [id, why] of [[blocked.id, /^run log .*EISDIR/], [long.id, /^spawn runner: .*E2BIG/]]) {
    const unlock = await h.unlock();
    const no = await h.say(`/api/build/${id}/continue`, { text: 'more', unlock });
    assert.equal(no.status, 409);
    assert.match(no.error, why);
    assert.equal(texts(id).at(-1), 'more', 'Retry can send it');
    assert.equal(getBuild(repo, id).state, 'failed');
    assert.match(getBuild(repo, id).note, why);
    assert.deepEqual(await h.say('/api/queue', { text: 'another one', unlock }), LOCKED);
  }
  assert.equal(all(), 2);
});

test('a follow-up that is not stored gives its unlock back', async () => {
  const h = await host();
  const rec = await broken('failed one');
  const unlock = await h.unlock();
  const brief = path.join(repo, 'docs', 'BUILD-BRIEF.md');
  const words = fs.readFileSync(brief);
  fs.rmSync(brief);
  assert.equal((await h.say(`/api/build/${rec.id}/continue`, { text: 'more', unlock })).status, 409);
  fs.writeFileSync(brief, words);
  assert.deepEqual(texts(rec.id), []);
  assert.equal((await h.say(`/api/build/${rec.id}/continue`, { text: 'more', unlock })).ok, true);
});

test('a follow-up that is stored keeps its unlock also when the build cannot be marked as failed', async (t) => {
  const h = await host();
  const rec = await broken('failed one');
  const store = path.join(path.dirname(logPath(repo, rec.id)), '..', 'builds.jsonl');
  fs.mkdirSync(logPath(repo, rec.id), { recursive: true });
  const unlock = await h.unlock();
  whenOpened(t, `${rec.id}.log`, () => fs.chmodSync(store, 0o400));
  const no = await h.say(`/api/build/${rec.id}/continue`, { text: 'more', unlock });
  fs.chmodSync(store, 0o600);
  assert.equal(no.status, 409);
  assert.deepEqual([texts(rec.id), getBuild(repo, rec.id).state], [['more'], 'building']);
  assert.deepEqual(await h.say('/api/queue', { text: 'another one', unlock }), LOCKED);
});

test('a follow-up refused because a terminal was first gives its unlock back', async (t) => {
  const h = await host();
  const rec = await broken('failed one');
  const unlock = await h.unlock();
  whenOpened(t, 'BUILD-BRIEF.md', () => fromTerminal(rec.id));
  const no = await h.say(`/api/build/${rec.id}/continue`, { text: 'from the phone', unlock });
  assert.deepEqual([no.status, no.error, no.unlock], [409, `build ${rec.id} is building`, undefined]);
  assert.deepEqual(texts(rec.id), ['from a terminal']);
  transition(repo, getBuild(repo, rec.id), { state: 'failed', pid: null });
  assert.equal((await h.say(`/api/build/${rec.id}/continue`, { text: 'from the phone', unlock })).ok, true);
  assert.deepEqual(texts(rec.id), ['from a terminal', 'from the phone']);
});

test('a message that is removed stays gone when the file could not be saved at first, also with nothing else in the line', async () => {
  const dir = tempDir('yolo-lock-queue-');
  const queuePath = path.join(dir, 'queue.json');
  const { id } = createQueue(queuePath).add({ text: 'to remove' });
  const h = await host({ queuePath });
  fs.chmodSync(dir, 0o500);
  try {
    assert.equal((await h.say(`/api/queue/${id}/remove`, {})).status, 200);
    assert.deepEqual((await h.queue()).items, []);
    assert.equal(createQueue(queuePath).items().length, 1);
  } finally { fs.chmodSync(dir, 0o700); }
  await until('the file is saved', () => createQueue(queuePath).items().length === 0);
});

test('a message that started does not start again after a restart when the file could not be saved at first', async () => {
  const dir = tempDir('yolo-lock-queue-');
  const queuePath = path.join(dir, 'queue.json');
  createQueue(queuePath).add({ text: 'the first one', unlocked: true });
  const inFile = () => createQueue(queuePath).items().map((i) => i.text);
  const h = await host({ queuePath });
  fs.chmodSync(dir, 0o500);
  try {
    await h.s.pump();
    const [rec] = readBuilds(repo).values();
    await reaches(rec.id, 'pending');
    const { items, yolo } = await h.queue();
    assert.deepEqual([items, yolo], [[], rec.id]);
    assert.deepEqual(inFile(), ['the first one']);
  } finally { fs.chmodSync(dir, 0o700); }
  await until('the file is saved', () => inFile().length === 0);
  closeServers(servers);
  await closeBuilds(repo);
  const again = await host({ queuePath });
  await again.s.pump();
  assert.deepEqual(requests(), ['the first one']);
});

test('a line that cannot be saved keeps nothing of the message, and its unlock is given back', async () => {
  const dir = tempDir('yolo-lock-queue-');
  const queuePath = path.join(dir, 'queue.json');
  const old = createQueue(queuePath).add({ text: 'from before' });
  const h = await host({ queuePath });
  const unlock = await h.unlock();
  fs.chmodSync(dir, 0o500);
  try {
    for (const [p, body] of [['/api/queue', { text: 'the first one' }], [`/api/queue/${old.id}/unlock`, {}]]) assert.equal((await h.say(p, { ...body, unlock })).status, 500, p);
  } finally { fs.chmodSync(dir, 0o700); }
  assert.deepEqual((await h.queue()).items.map((i) => [i.text, i.locked]), [['from before', true]]);
  const sent = await h.say('/api/queue', { text: 'the second one', unlock });
  assert.equal(sent.build.state, 'building');
  await reaches(sent.build.id, 'pending');
  await h.s.pump();
  assert.deepEqual(requests(), ['the second one']);
});

test('a message held for a run goes out once, also when the run it is added to does not start', async () => {
  const rec = await start({ cwd: repo, request: 'running', by: 'launcher' });
  transition(repo, rec, { state: 'building', pid: process.pid, session: '11111111-1111-4111-8111-111111111111', started: new Date().toISOString() });
  const queuePath = path.join(tempDir('yolo-lock-queue-'), 'queue.json');
  createQueue(queuePath).add({ text: 'and this', build: rec.id, unlocked: true });
  const h = await host({ queuePath });
  h.s.adopt();
  fs.mkdirSync(logPath(repo, rec.id), { recursive: true });
  transition(repo, getBuild(repo, rec.id), { state: 'pending', pid: null });
  await until('it leaves the line', async () => (await h.queue()).items.length === 0);
  await h.s.pump();
  assert.deepEqual([texts(rec.id), getBuild(repo, rec.id).state], [['and this'], 'failed']);
  assert.deepEqual(requests(), ['running']);
});

test('a held message refused because a terminal was first stays in the line', async (t) => {
  const rec = await start({ cwd: repo, request: 'running', by: 'launcher' });
  transition(repo, rec, { state: 'building', pid: process.pid, session: '11111111-1111-4111-8111-111111111111', started: new Date().toISOString() });
  const queuePath = path.join(tempDir('yolo-lock-queue-'), 'queue.json');
  fs.writeFileSync(queuePath, JSON.stringify({ items: [{ id: 'q-1', text: 'and this', build: rec.id, unlocked: true }], yolo: rec.id }));
  const h = await host({ queuePath });
  h.s.adopt();
  whenOpened(t, 'BUILD-BRIEF.md', () => fromTerminal(rec.id));
  transition(repo, getBuild(repo, rec.id), { state: 'pending', pid: null });
  await until('it is let go', async () => (await h.queue()).items.every((i) => !i.build));
  assert.deepEqual(texts(rec.id), ['from a terminal']);
  assert.deepEqual((await h.queue()).items.map((i) => [i.text, i.locked, i.error]), [['and this', false, `build ${rec.id} is building`]]);
});

test('a full line and terms not accepted are said before Face ID is', async () => {
  const file = path.join(tempDir('yolo-lock-queue-'), 'queue.json');
  const full = createQueue(file);
  for (let i = 0; i < QUEUE_MAX; i++) full.add({ text: `t${i}` });
  assert.equal((await (await host({ queuePath: file })).say('/api/queue', { text: 'x' })).error, 'queue full');
  const fresh = await host({ runWith: { bin, home: fs.realpathSync(tempDir('yolo-lock-new-')) } });
  for (const [p, body] of [['/api/queue', { text: 'x' }], ['/api/build', { request: 'x' }]]) {
    const r = await fresh.say(p, body);
    assert.match(r.error, /risks are not accepted/);
    assert.equal(r.unlock, undefined);
  }
});

test('an answer Yolo offered needs no unlock; anything else does', async () => {
  const h = await host();
  const { build } = await h.say('/api/build', { request: 'ask me', ask: true, unlock: await h.unlock() });
  const asked = await reaches(build.id, 'asking');
  assert.deepEqual(asked.question.options, ['Red', 'Blue']);
  const p = `/api/build/${build.id}/continue`;
  const photo = await (await fetch(`${h.base}/api/attach`, { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` }, body: PNG })).json();
  for (const body of [{ text: 'Green' }, { text: 'Red and delete the tests' }, { text: 'red' }, { text: 'Red', attach: [photo.id] }]) assert.deepEqual(await h.say(p, body), LOCKED, JSON.stringify(body));
  assert.equal((await h.say(p, { text: 'Red' })).build.state, 'building');
  await reaches(build.id, 'pending');
  assert.deepEqual(await h.say(p, { text: 'Blue' }), LOCKED, 'the question is answered');
  transition(repo, getBuild(repo, build.id), { state: 'failed', note: 'broke', question: asked.question });
  assert.deepEqual(await h.say(p, { text: 'Blue' }), LOCKED, 'nobody is asking');
});

test('a message sent while a run is busy is added to it, unlocked when sent', async () => {
  const h = await host();
  const rec = await start({ cwd: repo, request: 'running', by: 'launcher' });
  transition(repo, rec, { state: 'building', pid: process.pid });
  assert.deepEqual(await h.say('/api/queue', { text: 'and this', build: rec.id }), LOCKED);
  const { item } = await h.say('/api/queue', { text: 'and this', build: rec.id, unlock: await h.unlock() });
  assert.deepEqual([item.build, item.locked, item.unlocked], [rec.id, false, undefined]);
  transition(repo, getBuild(repo, rec.id), { state: 'failed', pid: null });
});

test('a message held from before the lock is not added to the run', async () => {
  const rec = await start({ cwd: repo, request: 'running', by: 'launcher' });
  transition(repo, rec, { state: 'building', pid: process.pid, session: '11111111-1111-4111-8111-111111111111', started: new Date().toISOString() });
  const queuePath = path.join(tempDir('yolo-lock-queue-'), 'queue.json');
  createQueue(queuePath).add({ text: 'and this', build: rec.id });
  const h = await host({ queuePath });
  assert.equal(h.s.adopt().adopted[0].id, rec.id);
  assert.deepEqual((await h.queue()).items.map((i) => [i.build, i.locked]), [[rec.id, true]]);
  transition(repo, getBuild(repo, rec.id), { state: 'pending', pid: null });
  await until('it is let go', async () => (await h.queue()).items.every((i) => !i.build && i.locked));
  await h.s.pump();
  assert.deepEqual(getBuild(repo, rec.id).changes || [], []);
  assert.equal(all(), 1);
});

test('messages waiting from before the lock wait for Face ID, hold nothing up, and start once unlocked', async () => {
  const file = path.join(tempDir('yolo-lock-queue-'), 'queue.json');
  const old = createQueue(file);
  const a = old.add({ text: 'yolo from before' });
  const b = old.add({ text: 'for an app', app: 'one' });
  const c = old.add({ text: 'yolo to remove' });
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete raw.items[0].unlocked;
  raw.items[1].unlocked = 1;
  raw.items[2].unlocked = 'true';
  fs.writeFileSync(file, JSON.stringify(raw));
  const h = await host({ queuePath: file });
  await h.s.pump();
  assert.deepEqual((await h.queue()).items.map((i) => [i.text, i.locked]), [['yolo from before', true], ['for an app', true], ['yolo to remove', true]]);
  assert.equal(all(), 0);

  const { build } = await h.say('/api/queue', { text: 'yolo from now', unlock: await h.unlock() });
  assert.equal(build.state, 'building', 'the ones that wait for Face ID are not in the way');
  const p = `/api/queue/${a.id}/unlock`;
  assert.deepEqual(await h.say(p, {}), LOCKED);
  assert.equal((await h.say('/api/queue/q-nope/unlock', { unlock: await h.unlock() })).status, 404);
  const unlock = await h.unlock();
  assert.equal((await h.say(p, { unlock })).status, 200);
  assert.deepEqual(await h.say(`/api/queue/${b.id}/unlock`, { unlock }), LOCKED, 'one unlock, one message');
  assert.deepEqual((await h.queue()).items.map((i) => i.locked), [false, true, true]);
  assert.equal(createQueue(file).items()[0].unlocked, true, 'it outlives a restart');
  assert.equal((await h.say(`/api/queue/${c.id}/remove`, {})).status, 200, 'Remove needs none');
  await reaches(build.id, 'pending');
  assert.equal((await h.say(`/api/build/${build.id}/drop`, {})).status, 200, 'Drop needs none');
  await until('the unlocked one starts', () => [...readBuilds(repo).values()].some((r) => r.request === 'yolo from before'));
});

test('only the iPhone app on a paired phone with Face ID can ask for an unlock', async () => {
  const h = await host();
  const ask = (headers) => h.say('/api/unlock', {}, headers);
  const { nonce, text, seconds, ...rest } = await ask({ 'X-Yolo-Shell': '1' });
  assert.deepEqual(rest, { status: 200, ok: true });
  assert.match(text, /^yolo unlock v1\n/);
  assert.ok(text.includes(nonce) && seconds === 600);
  assert.equal((await ask({})).status, 403, 'a page');
  assert.equal((await ask({ 'X-Yolo-Shell': '1', Origin: 'yolo://local' })).status, 403);
  assert.equal((await ask({ 'X-Yolo-Shell': '1', 'Sec-Fetch-Mode': 'cors' })).status, 403);
  assert.equal((await ask({ 'X-Yolo-Shell': '1', Authorization: 'Bearer nope' })).status, 401);
  const mac = await fetch(`${h.base}/api/unlock`, { method: 'POST', headers: { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` } });
  assert.equal(mac.status, 403);
  const keyless = pairedPhone(tempDir('yolo-devices-'), { signs: false });
  const k = await host(keyless.options);
  const r = await keyless.post(k.base, '/api/unlock', {}, { 'X-Yolo-Shell': '1' });
  assert.deepEqual([r.status, r.json().error], [409, 'no key']);
});

test('a merge signature sends no message, and an unlock merges nothing', async () => {
  const h = await host();
  const { build } = await h.say('/api/queue', { text: 'yolo change', unlock: await h.unlock() });
  await reaches(build.id, 'pending');
  const asked = (await phone.approval(h.base, build.id)).json();
  const approval = { nonce: asked.nonce, signature: phone.sign(asked.text) };
  assert.deepEqual(await h.say('/api/queue', { text: 'yolo change', unlock: approval }), LOCKED);
  assert.equal((await h.say(`/api/build/${build.id}/merge`, { approval: await h.unlock() })).status, 409);
  assert.equal(getBuild(repo, build.id).state, 'pending');
});

test('Retry, Rebase and Stop need no unlock', async () => {
  const h = await host();
  const rec = await start({ cwd: repo, request: 'failed one', by: 'launcher' });
  transition(repo, rec, { state: 'failed', note: 'broke' });
  const r = await h.say(`/api/build/${rec.id}/retry`, {});
  assert.equal(r.build.state, 'building', JSON.stringify(r));
  const stop = await h.say(`/api/build/${rec.id}/stop`, {});
  assert.notEqual(stop.unlock, true);
  assert.notEqual((await h.say(`/api/build/${rec.id}/rebase`, {})).unlock, true);
});
