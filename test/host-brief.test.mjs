import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { ownerBriefPath, buildBrief, writeOwnerBrief, BRIEF_MAX } from '../host/brief.mjs';
import { startPairing, redeemPairing } from '../host/devices.mjs';

let tmp, repo, home, tokenPath, token, server, base;
const PEER = '100.64.1.2';

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-host-brief-')));
  repo = path.join(tmp, 'repo');
  home = path.join(tmp, 'home');
  execFileSync('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo]);
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'apps'));
  fs.writeFileSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'), 'CORE\n');
  tokenPath = path.join(tmp, 'host-token');
  token = 'a'.repeat(43);
  fs.writeFileSync(tokenPath, token);
  server = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, soloUrl: '', autoMerge: false, runWith: { home }, tailnet: { owner: async () => 'me@example.com', login: async () => null } });
  base = await listen(server);
});

after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function listen(s) {
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${s.address().port}`;
}

const call = (b0, method, headers, body) => new Promise((resolve, reject) => {
  const u = new URL(b0 + '/api/brief');
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers }, (res) => {
    let text = '';
    res.on('data', (c) => { text += c; });
    res.on('end', () => {
      let j = null;
      try { j = JSON.parse(text); } catch {}
      resolve({ status: res.statusCode, body: j, text });
    });
  });
  req.on('error', reject);
  req.end(body);
});
const AUTH = () => ({ 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` });
const SHELL = () => ({ ...AUTH(), 'X-Yolo-Shell': '1', 'Content-Type': 'application/json' });
const get = (headers = AUTH()) => call(base, 'GET', headers);
const hashNow = () => buildBrief({ repoDir: repo, home }).hash;
const put = (body, headers = SHELL()) => call(base, 'PUT', headers, typeof body === 'string' ? body : JSON.stringify(body));

test('GET answers the core, the notes, the hash and the cap, to the owner only', async () => {
  assert.equal((await get({ Authorization: `Bearer ${token}` })).status, 403, 'no X-Yolo-Build');
  assert.equal((await get({ 'X-Yolo-Build': '1' })).status, 401, 'no bearer');
  assert.equal((await get({ 'X-Yolo-Build': '1', Authorization: 'Bearer nope' })).status, 401);
  assert.equal((await get({ ...AUTH(), Origin: 'https://evil.example' })).status, 403);
  const r = await get();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, core: 'CORE\n', owner: '', hash: hashNow(), max: BRIEF_MAX });
  assert.equal((await call(base, 'POST', AUTH(), '{}')).status, 405);
});

test('PUT saves the notes at the hash it was read at, and empty resets', async () => {
  const before = (await get()).body.hash;
  const r = await put({ owner: 'Use km.\0', base: before });
  assert.equal(r.status, 200);
  assert.equal(r.body.owner, 'Use km.');
  assert.notEqual(r.body.hash, before);
  assert.equal(r.body.hash, hashNow());
  assert.equal(fs.readFileSync(ownerBriefPath(home), 'utf8'), 'Use km.');
  assert.equal(fs.statSync(ownerBriefPath(home)).mode & 0o777, 0o600);
  assert.equal((await get()).body.owner, 'Use km.');
  const reset = await put({ owner: '', base: r.body.hash });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.owner, '');
  assert.equal(reset.body.hash, before);
  assert.ok(!fs.existsSync(ownerBriefPath(home)));
});

test('PUT with a stale base is 409 with the current brief, and writes nothing', async () => {
  const read = (await get()).body.hash;
  writeOwnerBrief('From the other phone.', { home });
  const r = await put({ owner: 'From this one.', base: read });
  assert.equal(r.status, 409);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error, 'notes changed');
  assert.equal(r.body.owner, 'From the other phone.');
  assert.equal(r.body.hash, hashNow());
  assert.equal(fs.readFileSync(ownerBriefPath(home), 'utf8'), 'From the other phone.');
  const now = hashNow();
  fs.writeFileSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'), 'CORE 2\n');
  assert.equal((await put({ owner: 'x', base: now })).status, 409);
  fs.writeFileSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'), 'CORE\n');
  assert.equal((await put({ owner: '', base: hashNow() })).status, 200);
});

test('PUT refuses a non-string, a missing base, bad JSON, notes over the cap and a body over its cap', async () => {
  const b = () => hashNow();
  for (const owner of [5, null, ['a'], { a: 1 }]) assert.equal((await put({ owner, base: b() })).status, 400, JSON.stringify(owner));
  assert.equal((await put({ base: b() })).status, 400, 'no owner');
  assert.equal((await put({ owner: 'x' })).status, 400, 'no base');
  assert.equal((await put({ owner: 'x', base: 5 })).status, 400);
  assert.equal((await put('not json')).status, 400);
  const over = await put({ owner: 'x'.repeat(BRIEF_MAX + 1), base: b() });
  assert.equal(over.status, 413);
  assert.equal(over.body.error, `notes are over ${BRIEF_MAX} characters`);
  assert.equal((await put({ owner: 'x'.repeat(40 * 1024), base: b() })).status, 413);
  assert.equal((await put({ owner: 'x'.repeat(BRIEF_MAX), base: b() })).status, 200);
  assert.equal((await put({ owner: '', base: b() })).status, 200);
});

test('PUT is native-only: any page, the launcher in a browser included, is refused', async () => {
  const body = () => ({ owner: 'from a page', base: hashNow() });
  for (const [name, headers] of [
    ['same-origin page', { ...SHELL(), Origin: base }],
    ['launcher origin', { ...SHELL(), Origin: 'yolo://local' }],
    ['opaque origin', { ...SHELL(), Origin: 'null' }],
    ['no X-Yolo-Shell', { ...AUTH(), 'Content-Type': 'application/json' }],
    ['sec-fetch', { ...SHELL(), 'Sec-Fetch-Mode': 'cors' }],
  ]) {
    const r = await put(body(), headers);
    assert.equal(r.status, 403, name);
    assert.deepEqual(r.body, { ok: false, error: 'forbidden' }, name);
  }
  assert.equal((await put(body(), { 'X-Yolo-Shell': '1', 'X-Yolo-Build': '1', 'Content-Type': 'application/json' })).status, 401, 'native without the bearer');
  assert.ok(!fs.existsSync(ownerBriefPath(home)));
});

test('from a paired phone, its device token admits both; the host token from the peer does not', async () => {
  const devicesDir = fs.mkdtempSync(path.join(tmp, 'devices-'));
  const { code } = startPairing({ name: 'iPhone', dir: devicesDir });
  const dev = redeemPairing({ code, node: 'nPHONE', dir: devicesDir });
  const phone = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, soloUrl: '', autoMerge: false, runWith: { home }, devicesDir,
    remoteAddress: () => PEER,
    tailnet: { owner: async () => 'me@example.com', login: async (ip) => (ip === PEER ? 'me@example.com' : null), node: async (ip) => (ip === PEER ? 'nPHONE' : null) },
  });
  const b0 = await listen(phone);
  try {
    const page = { 'X-Yolo-Build': '1', Origin: 'yolo://local', Authorization: `Bearer ${dev.token}` };
    assert.equal((await call(b0, 'GET', page)).status, 200);
    const shell = { 'X-Yolo-Build': '1', 'X-Yolo-Shell': '1', Authorization: `Bearer ${dev.token}`, 'Content-Type': 'application/json' };
    const r = await call(b0, 'PUT', shell, JSON.stringify({ owner: 'from the phone', base: hashNow() }));
    assert.equal(r.status, 200);
    assert.equal(r.body.owner, 'from the phone');
    assert.equal((await call(b0, 'GET', { ...page, Authorization: `Bearer ${token}` })).status, 401);
    assert.equal((await call(b0, 'PUT', { ...shell, Authorization: 'Bearer not-a-device' }, JSON.stringify({ owner: 'x', base: hashNow() }))).status, 401);
  } finally {
    phone.close();
    fs.rmSync(ownerBriefPath(home), { force: true });
  }
});

test('the launcher page has no opener', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin');
});
