import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { getBuild, readBuilds, start, transition } from '../host/build.mjs';
import { createQueue } from '../host/queue.mjs';
import { UNLOCK_DUE } from '../host/unlocks.mjs';
import { closeBuilds, closeServers, tempDir } from './lifecycle.mjs';
import { accepted } from './accepted.mjs';
import { commit } from './build-fixture.mjs';
import { pairedPhone } from './phone.mjs';
import { makeTwoRepos } from './two-repos-fixture.mjs';

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');
const HOME = accepted(fs.realpathSync(tempDir('yolo-lock-two-home-')));
process.env.HOME = HOME;

const SESSION = '11111111-1111-4111-8111-111111111111';
const LOCKED = { status: 409, ok: false, error: UNLOCK_DUE, unlock: true };
const AGENT = `#!/bin/sh
SID=; P=
while [ $# -gt 0 ]; do
  [ "$1" = -p ] && P=$2
  [ "$1" = --session-id ] && SID=$2
  [ "$1" = --resume ] && SID=$2
  shift
done
case "$P" in
  yolo*) echo x >> yolo.txt;;
  *) mkdir -p apps/one; echo "$P" | head -1 >> apps/one/log.txt;;
esac
git add -A; git -c user.email=t@t -c user.name=t commit -q --allow-empty -m fake
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`;
const servers = [];
const phone = pairedPhone(tempDir('yolo-devices-'));
const bin = path.join(HOME, 'agent');
let r;
let busy = [];

before(() => { fs.writeFileSync(bin, AGENT, { mode: 0o755 }); });
beforeEach(() => { r = makeTwoRepos(); });
afterEach(async () => {
  closeServers(servers);
  for (const [repo, id] of busy.splice(0)) if (getBuild(repo, id).state === 'building') ends(repo, id);
  await closeBuilds(r.yolo);
  await closeBuilds(r.apps);
});

async function host(opts = {}) {
  const s = createServer({
    appsDir: path.join(r.yolo, 'apps'), repoDir: r.yolo, tokenPath: path.join(HOME, 'host-token'), queuePoll: 50, autoMerge: false, soloUrl: '',
    restart: () => true, install: async () => ({ ok: true }), runWith: { bin, home: HOME }, ...phone.options, ...opts,
  });
  servers.push(s);
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${s.address().port}`;
  const say = async (p, body) => { const a = await phone.post(base, p, body); return { status: a.status, ...a.json() }; };
  const read = async (p) => (await fetch(base + p)).json();
  return { s, say, read, unlock: () => phone.unlock(base) };
}

async function until(what, fn) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  return assert.fail(`timed out: ${what}`);
}
const settled = (repo, id) => until(`${id} ends`, () => { const b = getBuild(repo, id); return ['pending', 'failed'].includes(b.state) ? b : null; });

async function running(repo, request, app) {
  const rec = await start({ cwd: repo, request, app, by: 'launcher' });
  commit(rec.worktree, app ? `apps/${app}/index.html` : 'yolo.txt', 'two');
  busy.push([repo, rec.id]);
  return transition(repo, rec, { state: 'building', pid: process.pid, session: SESSION, started: new Date().toISOString() });
}
const ends = (repo, id) => transition(repo, getBuild(repo, id), { state: 'pending', pid: null });

function waiting(items) {
  const file = path.join(tempDir('yolo-lock-queue-'), 'queue.json');
  const q = createQueue(file);
  for (const i of items) q.add(i);
  return file;
}
const line = async (h) => (await h.read('/api/queue')).items.map((i) => [i.text, i.locked]);

test('an app\'s messages need no unlock', async () => {
  const h = await host();
  assert.equal((await h.read('/api/queue')).appsLocked, false);
  const { build } = await h.say('/api/queue', { text: 'change one', app: 'one' });
  await settled(r.apps, build.id);
  assert.equal((await h.say(`/api/build/${build.id}/continue`, { text: 'more' })).build.state, 'building');
  await settled(r.apps, build.id);
  const plus = await h.say('/api/build', { request: 'a new app' });
  assert.equal(plus.build.state, 'building');
  await settled(r.apps, plus.build.id);
  const rec = await running(r.apps, 'busy app', 'tip');
  assert.equal((await h.say('/api/queue', { text: 'and this', app: 'tip', build: rec.id })).item.locked, false);
  assert.equal(readBuilds(r.yolo).size, 0);
  assert.ok((await h.read('/api/history')).every((b) => b.inYolo === undefined));
});

test('Yolo\'s own messages need one, and so does its page\'s', async () => {
  const h = await host();
  assert.deepEqual(await h.say('/api/queue', { text: 'yolo change' }), LOCKED);
  const { build } = await h.say('/api/queue', { text: 'yolo change', unlock: await h.unlock() });
  await settled(r.yolo, build.id);
  assert.equal((await h.read('/api/history')).find((b) => b.id === build.id).inYolo, true);
  assert.deepEqual(await h.say(`/api/build/${build.id}/continue`, { text: 'more' }), LOCKED);
  assert.deepEqual(await h.say('/api/queue', { text: 'next', app: build.slug }), LOCKED, 'typed on the open change\'s page');
  assert.equal((await h.say('/api/queue', { text: 'yolo next', app: build.slug, unlock: await h.unlock() })).item.locked, false);
  assert.equal((await h.say(`/api/build/${build.id}/drop`, {})).status, 200);
  await until('the next one starts', async () => (await h.read('/api/builds')).find((b) => b.request === 'yolo next'));
  assert.deepEqual(await h.say('/api/queue', { text: 'later', app: build.slug }), LOCKED, 'typed there after it ended');
});

test('a message held for a run is judged by that run, whatever app it names', async () => {
  const h = await host();
  const own = await running(r.yolo, 'yolo busy');
  const app = await running(r.apps, 'busy app', 'one');
  assert.deepEqual(await h.say('/api/queue', { text: 'x', app: 'one', build: own.id }), LOCKED);
  assert.deepEqual(await h.say('/api/queue', { text: 'x', build: own.id }), LOCKED);
  assert.deepEqual(await h.say('/api/queue', { text: 'x', build: app.id }), LOCKED, 'with no app it would go on to Yolo');
  assert.equal((await h.say('/api/queue', { text: 'x', app: 'one', build: app.id })).item.build, app.id);
});

test('messages from before the lock never reach Yolo by themselves', async () => {
  const own = await running(r.yolo, 'yolo busy');
  const app = await running(r.apps, 'busy app', 'one');
  const old = await running(r.yolo, 'yolo page');
  transition(r.yolo, old, { state: 'dropped', pid: null });
  const queuePath = waiting([
    { text: 'yolo plain' },
    { text: 'yolo held for its run', build: own.id },
    { text: 'yolo held, naming an app', app: 'one', build: own.id },
    { text: 'yolo held for an app\'s run', build: app.id },
    { text: 'yolo from the page of a change that ended', app: old.slug },
  ]);
  const h = await host({ queuePath });
  h.s.adopt();
  const before = readBuilds(r.yolo).size;
  ends(r.yolo, own.id);
  ends(r.apps, app.id);
  await until('nothing is held any more', async () => (await h.read('/api/queue')).items.every((i) => !i.build));
  await h.s.pump();
  const left = await line(h);
  for (const text of ['yolo plain', 'yolo held for its run', 'yolo held for an app\'s run', 'yolo from the page of a change that ended']) assert.ok(left.some(([t, locked]) => t === text && locked), `${text}: ${JSON.stringify(left)}`);
  assert.ok(left.some(([t, locked]) => t === 'yolo held, naming an app' && !locked), 'it goes on to that app');
  assert.equal(readBuilds(r.yolo).size, before);
  assert.deepEqual(getBuild(r.yolo, own.id).changes || [], []);
  assert.deepEqual(getBuild(r.apps, app.id).changes || [], []);
});

test('a message that waits for Face ID does not hold up an app\'s', async () => {
  const h = await host({ queuePath: waiting([{ text: 'yolo waits' }, { text: 'an app goes on', app: 'one' }]) });
  await h.s.pump();
  await until('the app\'s starts', () => [...readBuilds(r.apps).values()].some((b) => b.request === 'an app goes on'));
  assert.deepEqual(await line(h), [['yolo waits', true]]);
});
