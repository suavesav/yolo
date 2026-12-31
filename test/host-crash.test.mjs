import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logPath, readBuilds, start, transition } from '../host/build.mjs';
import { UNLOCK_DUE } from '../host/unlocks.mjs';
import { accepted } from './accepted.mjs';
import { makeRepo, write } from './build-fixture.mjs';
import { closeBuilds, tempDir } from './lifecycle.mjs';
import { pairedPhone } from './phone.mjs';

const CHILD = fileURLToPath(new URL('./host-child.mjs', import.meta.url));
const HOME = accepted(fs.realpathSync(tempDir('yolo-crash-home-')));
const token = crypto.randomBytes(16).toString('hex');
const tokenPath = path.join(tempDir('yolo-crash-token-'), 'host-token');
fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
const bin = path.join(HOME, 'agent');
fs.writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const mine = { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` };
const odd = { toString: 1, valueOf: 1 };
let repo;
let phone;
let page;
let child;

beforeEach(() => {
  repo = makeRepo().repo;
  const devicesDir = tempDir('yolo-devices-');
  phone = { ...pairedPhone(devicesDir), devicesDir };
  page = path.join(tempDir('yolo-crash-page-'), 'does');
});

afterEach(async () => {
  child.kill('SIGKILL');
  await closeBuilds(repo);
});

async function until(what, fn) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  return assert.fail(`timed out: ${what}`);
}

async function boot() {
  const opts = { repoDir: repo, appsDir: path.join(repo, 'apps'), tokenPath, queuePath: path.join(tempDir('yolo-crash-queue-'), 'queue.json'), queuePoll: 50, runWith: { bin, home: HOME }, devicesDir: phone.devicesDir, page };
  child = spawn(process.execPath, [CHILD, JSON.stringify(opts)], { env: { ...process.env, HOME, YOLO_LAUNCHD: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const kid = child;
  let out = '';
  let err = '';
  kid.stdout.on('data', (d) => { out += d; });
  kid.stderr.on('data', (d) => { err += d; });
  const up = () => assert.equal(kid.exitCode, null, `the host ended:\n${err}`);
  const [, port, impatient] = await until('the host is up', () => { up(); return /^ports (\d+) (\d+)$/m.exec(out); });
  const base = `http://127.0.0.1:${port}`;
  const failures = () => err.split('\n').filter((l) => l.startsWith('request failed: '));
  return {
    base, port, impatient, failures, up,
    said: () => err,
    failsNext: async (what, act) => {
      const n = failures().length;
      const got = await act();
      await until(`${what} is logged`, () => { up(); return failures().length > n; });
      return [failures().slice(n), got];
    },
    answers: async () => { up(); assert.equal((await fetch(`${base}/api/queue`)).status, 200); },
    post: async (p, body, headers = mine) => { const r = await fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, ...await r.json() }; },
  };
}

function connect(port, method, p, headers, body, length = Buffer.byteLength(body)) {
  const socket = net.connect(port, '127.0.0.1');
  const answer = new Promise((resolve) => {
    let got = '';
    socket.on('data', (d) => { got += d; });
    socket.on('error', () => {});
    socket.on('close', () => resolve(got.split('\r\n')[0]));
  });
  const lines = Object.entries({ Host: `127.0.0.1:${port}`, ...headers, 'Content-Length': length }).map(([k, v]) => `${k}: ${v}\r\n`).join('');
  const sent = new Promise((r) => { socket.write(`${method} ${p} HTTP/1.1\r\n${lines}\r\n${body}`, r); });
  return { socket, answer, sent };
}

test('a request that breaks off in the middle of its body does not end the host', async () => {
  const h = await boot();
  const shell = { 'X-Yolo-Shell': '1' };
  const routes = [
    ...['/api/queue', '/api/queue/q-1/unlock', '/api/build', '/api/settings/review', '/api/settings/merge', ...['continue', 'retry', 'rebase', 'restore', 'merge'].map((x) => `/api/build/one-0000/${x}`)].map((p) => ['POST', p, mine]),
    ['PUT', '/api/brief', { ...mine, ...shell }],
    ['POST', '/api/consent', { ...phone.headers, ...shell }],
    ['POST', '/api/pair', { 'X-Test-Peer': '1', ...shell }],
  ];
  const body = '{"text":"some private wor';
  for (const [method, p, headers] of routes) {
    for (const end of ['destroy', 'resetAndDestroy']) {
      const [lines] = await h.failsNext(`${method} ${p}`, async () => {
        const c = connect(h.port, method, p, headers, body, 500);
        await c.sent;
        await new Promise((r) => setTimeout(r, 50));
        c.socket[end]();
      });
      assert.deepEqual(lines, [`request failed: ${method} ${p}: broke off`]);
      await h.answers();
    }
  }
  const [lines, first] = await h.failsNext('the body that never comes', () => connect(h.impatient, 'POST', '/api/queue', mine, body, 500).answer);
  assert.deepEqual([first, lines], ['HTTP/1.1 408 Request Timeout', ['request failed: POST /api/queue: broke off']]);
  await h.answers();
  for (const words of ['private', token, phone.device.token]) assert.ok(!h.said().includes(words), 'the log has what was sent');
});

test('an unlock in a request that broke off still sends one message, and one that was stored sends no second', async () => {
  const h = await boot();
  const requests = () => [...readBuilds(repo).values()].map((r) => r.request);
  const say = (text, unlock) => phone.post(h.base, '/api/queue', { text, app: null, unlock }).then((r) => ({ status: r.status, ...r.json() }));
  const locked = { status: 409, ok: false, error: UNLOCK_DUE, unlock: true };
  const unlock = await phone.unlock(h.base);
  const whole = JSON.stringify({ text: 'the first one', unlock });
  await h.failsNext('the message', async () => {
    const c = connect(h.port, 'POST', '/api/queue', phone.headers, whole.slice(0, -1), whole.length);
    await c.sent;
    await new Promise((r) => setTimeout(r, 50));
    c.socket.destroy();
  });
  assert.deepEqual(requests(), []);
  assert.equal((await say('the first one', unlock)).build.request, 'the first one');
  assert.deepEqual(await say('the first one again', unlock), locked);

  const next = await phone.unlock(h.base);
  const [{ id }] = readBuilds(repo).values();
  await until('the first run is over', () => readBuilds(repo).get(id).state === 'failed');
  assert.equal((await phone.post(h.base, `/api/build/${id}/drop`, {})).status, 200);
  const c = connect(h.port, 'POST', '/api/queue', phone.headers, JSON.stringify({ text: 'the second one', unlock: next }));
  await until('it is stored', () => requests().length === 2);
  c.socket.destroy();
  assert.deepEqual(await say('the second one again', next), locked);
  await h.answers();
  assert.deepEqual(requests(), ['the first one', 'the second one']);
});

test('odd values in a request or in a build\'s log get a proper answer', async () => {
  const rec = await start({ cwd: repo, request: 'one thing', by: 'launcher' });
  transition(repo, rec, { state: 'failed', note: 'broke' });
  fs.mkdirSync(path.dirname(logPath(repo, rec.id)), { recursive: true });
  fs.writeFileSync(logPath(repo, rec.id), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: odd } }] } })}\n`);
  const h = await boot();
  const bad = { status: 400, ok: false, error: 'bad model' };
  for (const model of [odd, 5, true, ['opus'], 'a b', '']) {
    assert.deepEqual(await h.post('/api/queue', { text: 'x y', model }), bad, JSON.stringify(model));
    assert.deepEqual(await h.post('/api/build', { request: 'x y', model }), bad, JSON.stringify(model));
  }
  assert.notEqual((await h.post('/api/queue', { text: 'x y', model: null })).error, 'bad model');
  assert.deepEqual((await (await fetch(`${h.base}/api/build/${rec.id}/log`)).json()).lines, [{ kind: 'tool', text: 'Grep' }]);
  assert.deepEqual(h.failures(), []);
  await h.answers();
});

test('an error nobody expected answers 500, or ends an answer that has begun, and the host goes on', async () => {
  const h = await boot();
  const wrong = 'Something went wrong on your Mac';
  fs.writeFileSync(page, 'throws');
  const [home, r] = await h.failsNext('the page', () => fetch(`${h.base}/?secret=1`));
  assert.deepEqual([r.status, await r.text()], [500, wrong]);
  const [api, j] = await h.failsNext('the list', () => fetch(`${h.base}/api/manifest`, { headers: { Origin: 'yolo://local' } }));
  assert.deepEqual([j.status, await j.json(), j.headers.get('access-control-allow-origin')], [500, { ok: false, error: wrong }, 'yolo://local']);
  fs.writeFileSync(page, 'breaks');
  const [begun, first] = await h.failsNext('the half answer', () => connect(h.port, 'GET', '/', {}, '').answer);
  assert.equal(first, '', 'the connection is closed');
  for (const [lines, p] of [[home, '/'], [api, '/api/manifest'], [begun, '/']]) {
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`^request failed: GET ${p}: \\w+ at [\\w-]+\\.mjs:\\d+$`));
  }
  assert.ok(!/secret|words from inside/.test(h.said()));
  fs.rmSync(page);
  assert.equal((await fetch(h.base)).status, 200);
  await h.answers();
});

test('an app whose manifest is not an object is listed by its folder, and the host starts', async () => {
  const odds = { nothing: 'null', list: '[]', number: '1', text: '"x"', broken: '{', empty: '' };
  for (const [dir, text] of Object.entries(odds)) write(repo, `apps/${dir}/manifest.json`, text);
  const h = await boot();
  const apps = await (await fetch(`${h.base}/api/apps`)).json();
  assert.deepEqual(apps.map((a) => [a.dir, a.name]), ['one', ...Object.keys(odds)].sort().map((d) => [d, d]));
  for (const p of ['/', '/api/manifest', '/api/app-checks']) assert.equal((await fetch(h.base + p)).status, 200, p);
  assert.equal((await fetch(`${h.base}/a/nothing/`)).status, 404);
  await h.answers();
});
