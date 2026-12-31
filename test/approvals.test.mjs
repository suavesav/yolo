import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { start, ready, merge, getBuild } from '../host/build.mjs';
import { APPROVAL_PREFIX, FILES_SHOWN, createApprovals, publicKeyFrom } from '../host/approvals.mjs';
import { deviceKey, listDevices, removeDevice, startPairing, redeemPairing } from '../host/devices.mjs';
import { tempDir } from './lifecycle.mjs';
import { newKey, pairedPhone, request } from './phone.mjs';

process.env.YOLO_AUTOMERGE_FILE = path.join(tempDir('yolo-automerge-'), 'automerge.json');
process.env.YOLO_TRUST_FILE = path.join(tempDir('yolo-trust-'), 'trusted-main.json');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const commit = (dir, message) => {
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', message);
};

let repo;
let dir;
let phone;
let server;
let base;
let n = 0;

before(async () => {
  repo = path.join(tempDir('yolo-approvals-'), 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  write(repo, 'package.json', JSON.stringify({ type: 'module', scripts: { test: 'node -e 0' } }));
  write(repo, 'apps/one/index.html', 'one');
  write(repo, 'apps/one/manifest.json', '{"name":"One"}');
  commit(repo, 'init');
  dir = tempDir('yolo-devices-');
  fs.writeFileSync(path.join(dir, 'host-token'), 'first-token\n', { mode: 0o600 });
  phone = pairedPhone(dir);
  server = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath: path.join(dir, 'host-token'), autoMerge: false, soloUrl: '', install: async () => ({ ok: true }), restart: () => false, ...phone.options });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function build(files) {
  const b = await start({ cwd: repo, request: `change ${++n}`, by: 'laptop' });
  for (const [file, text] of Object.entries(files)) write(b.worktree, file, text);
  commit(b.worktree, `change ${n}`);
  return ready({ cwd: repo, id: b.id });
}
const state = (b) => getBuild(repo, b.id).state;
const mac = () => ({ 'X-Yolo-Build': '1', Authorization: `Bearer ${fs.readFileSync(path.join(dir, 'host-token'), 'utf8').trim()}` });

test('a public key is a P-256 point in base64 and nothing else', () => {
  assert.ok(publicKeyFrom(newKey().key));
  const offCurve = Buffer.alloc(65, 1);
  offCurve[0] = 4;
  for (const bad of [null, '', 'x', 5, Buffer.alloc(65).toString('base64'), offCurve.toString('base64'), newKey().key.slice(4)]) assert.equal(publicKeyFrom(bad), null);
});

test('an approval counts once, for its build, its phone and its key, until it expires', () => {
  let at = 0;
  const mine = newKey();
  const approvals = createApprovals({ ttl: 100, now: () => at });
  const issue = () => approvals.issue({ device: 'd1', id: 'b-1', head: 'abc', request: 'x', files: [{ path: 'host/a.mjs', add: 1, del: 0 }] });
  const redeem = (a, over = {}) => approvals.redeem({ nonce: a.nonce, signature: mine.sign(a.text), device: 'd1', key: mine.key, id: 'b-1', ...over });
  const good = issue();
  assert.equal(redeem(good, { device: 'd2' }), null, 'another phone');
  assert.equal(redeem(good, { id: 'b-2' }), null, 'another build');
  assert.deepEqual(redeem(good), { head: 'abc', files: ['host/a.mjs'] });
  assert.equal(redeem(good), null, 'used');
  assert.equal(redeem(issue(), { signature: newKey().sign(good.text) }), null, 'another key');
  const other = issue();
  assert.equal(redeem(other, { signature: mine.sign(good.text) }), null, 'a signature of another approval');
  assert.equal(redeem(other), null, 'a bad signature spends it');
  for (const signature of [undefined, null, 5, '', 'nonsense', 'A'.repeat(500)]) assert.equal(redeem(issue(), { signature }), null);
  const late = issue();
  at = 100;
  assert.equal(redeem(late), null, 'expired');
  assert.equal(redeem({ nonce: '__proto__', text: '' }), null);
});

test('the signed text names the build, its commit and its files, and says how many it leaves out', () => {
  const files = Array.from({ length: FILES_SHOWN + 3 }, (_, i) => ({ path: `host/${i}.mjs`, add: 1, del: 2 }));
  const { text, nonce } = createApprovals().issue({ device: 'd', id: 'b-1', head: 'abc', request: 'do it', files });
  assert.ok(text.startsWith(APPROVAL_PREFIX));
  const said = JSON.parse(text.slice(APPROVAL_PREFIX.length));
  assert.deepEqual({ ...said, files: said.files.length }, { id: 'b-1', head: 'abc', request: 'do it', files: FILES_SHOWN, more: 3, nonce });
});

test('a change to yolo merges over the network only with the phone\'s signature', async () => {
  const b = await build({ 'host/a.mjs': 'export const a = 1;\n', 'docs/A.md': 'a\n' });
  const url = `/api/build/${b.id}/merge`;
  for (const body of [undefined, {}, { approval: null }]) {
    const r = await phone.post(base, url, body);
    assert.equal(r.status, 409);
    assert.equal(r.json().approve, true);
    assert.match(r.json().error, /Face ID/);
  }
  const fromMac = await request(base, url, mac(), {});
  assert.equal(fromMac.status, 409, 'the host token is not a signature');
  assert.match(fromMac.json().error, new RegExp(`node host/build\\.mjs merge ${b.id}`));

  const asked = (await phone.approval(base, b.id)).json();
  const said = JSON.parse(asked.text.slice(APPROVAL_PREFIX.length));
  assert.equal(said.id, b.id);
  assert.equal(said.head, b.tested);
  assert.deepEqual(said.files, [{ path: 'docs/A.md', add: 1, del: 0 }, { path: 'host/a.mjs', add: 1, del: 0 }]);
  const forged = await phone.post(base, url, { approval: { nonce: asked.nonce, signature: newKey().sign(asked.text) } });
  assert.equal(forged.status, 409);
  assert.equal(state(b), 'pending');

  const used = (await phone.approval(base, b.id)).json();
  const signed = { approval: { nonce: used.nonce, signature: phone.sign(used.text) } };
  assert.equal((await request(base, url, mac(), signed)).status, 409, 'a phone\'s signature sent from the Mac');
  assert.equal((await phone.post(base, url, signed)).status, 200);
  assert.equal(state(b), 'merged');
});

test('a build that changes after the tap is refused, and one rebased by the merge is not', async () => {
  const b = await build({ 'host/b.mjs': 'export const b = 1;\n' });
  const asked = (await phone.approval(base, b.id)).json();
  write(b.worktree, 'host/b.mjs', 'export const b = 2;\n');
  commit(b.worktree, 'swap');
  await ready({ cwd: repo, id: b.id });
  const r = await phone.post(base, `/api/build/${b.id}/merge`, { approval: { nonce: asked.nonce, signature: phone.sign(asked.text) } });
  assert.equal(r.status, 409);
  assert.match(r.json().error, /changed after it was approved/);
  assert.equal(state(b), 'pending');

  write(repo, 'docs/moved.md', 'main moved\n');
  commit(repo, 'main moved');
  fs.rmSync(process.env.YOLO_TRUST_FILE, { force: true });
  assert.equal((await phone.merge(base, b.id)).status, 200);
  assert.equal(state(b), 'merged');
});

test('the phone is told which files have no line counts and shown yolo\'s own first, and refuses more than it can list', async () => {
  const many = Object.fromEntries(Array.from({ length: FILES_SHOWN }, (_, i) => [`changelog/2026-01-01-${i}.md`, 'x\n']));
  const b = await build({ ...many, 'host/hidden.mjs': 'const a = "\0";\nexport const b = 1;\n', '.gitattributes': 'host/*.mjs -diff\n' });
  const { text } = (await phone.approval(base, b.id)).json();
  const said = JSON.parse(text.slice(APPROVAL_PREFIX.length));
  assert.deepEqual(said.files.slice(0, 2), [{ path: '.gitattributes', add: 1, del: 0 }, { path: 'host/hidden.mjs', add: 0, del: 0, binary: true }]);
  assert.equal(said.more, 2);
  assert.equal((await merge({ cwd: repo, id: b.id })).state, 'merged');

  const big = await build(Object.fromEntries(Array.from({ length: FILES_SHOWN + 1 }, (_, i) => [`docs/big/${i}.md`, 'x\n'])));
  const r = await phone.approval(base, big.id);
  assert.equal(r.status, 409);
  assert.match(r.json().error, /Too many files/);
  assert.equal((await merge({ cwd: repo, id: big.id })).state, 'merged');
});

test('a long request is cut between characters and says so', () => {
  const said = (request) => JSON.parse(createApprovals().issue({ device: 'd', id: 'b', head: 'a', request, files: [] }).text.slice(APPROVAL_PREFIX.length)).request;
  assert.equal(said('short'), 'short');
  assert.equal(said(`${'a'.repeat(299)}\u{1F600}b`), `${'a'.repeat(299)}\u{1F600}...`);
  assert.equal(said('bad \ud83d'), 'bad \ufffd');
});

test('test/ and top-level files count as yolo; an app or a changelog entry does not', async () => {
  for (const file of ['test/x.test.mjs', 'CLAUDE.md', 'scripts/x.mjs', '.claude/settings.json']) {
    const b = await build({ [file]: 'x\n' });
    assert.equal((await phone.post(base, `/api/build/${b.id}/merge`, {})).status, 409, file);
    assert.equal((await phone.merge(base, b.id)).status, 200, file);
  }
  const app = await build({ 'apps/one/index.html': 'two', 'changelog/2026-01-01-x.md': '# x\n' });
  assert.deepEqual((await phone.approval(base, app.id)).json(), { ok: true, needed: false });
  assert.equal((await phone.post(base, `/api/build/${app.id}/merge`, {})).status, 200);
});

test('merge called by the host with no approval refuses yolo; the terminal\'s does not ask', async () => {
  const b = await build({ 'host/c.mjs': 'export const c = 1;\n' });
  await assert.rejects(merge({ cwd: repo, id: b.id, approval: null }), (e) => e.code === 'approval');
  await assert.rejects(merge({ cwd: repo, id: b.id, approval: { head: 'f'.repeat(40), files: ['host/c.mjs'] } }), /changed after it was approved/);
  await assert.rejects(merge({ cwd: repo, id: b.id, approval: { head: b.tested, files: ['host/other.mjs'] } }), /changed after it was approved/);
  assert.equal((await merge({ cwd: repo, id: b.id })).state, 'merged');
});

test('only a paired phone\'s native request is given something to sign', async () => {
  const b = await build({ 'host/d.mjs': 'export const d = 1;\n' });
  for (const extra of [{ Origin: 'yolo://local' }, { 'X-Yolo-Shell': '0' }, { 'Sec-Fetch-Mode': 'cors' }, { 'X-Yolo-Build': '0' }]) {
    assert.equal((await phone.approval(base, b.id, extra)).status, 403, JSON.stringify(extra));
  }
  assert.equal((await phone.approval(base, b.id, { Authorization: 'Bearer nope' })).status, 401);
  assert.equal((await phone.approval(base, 'nope-0000')).status, 404);
  const fromMac = await request(base, `/api/build/${b.id}/approval`, { ...mac(), 'X-Yolo-Shell': '1' }, {});
  assert.equal(fromMac.status, 409);
  assert.equal(fromMac.json().text, undefined);
  assert.equal((await merge({ cwd: repo, id: b.id })).state, 'merged');
});

test('pairing: never paired, paired without a key, paired with one, removed, and an old copied token', async () => {
  const devicesDir = tempDir('yolo-devices-');
  const tokenPath = path.join(devicesDir, 'host-token');
  fs.writeFileSync(tokenPath, 'copied-token\n', { mode: 0o600 });
  const peer = { 'X-Test-Peer': '1' };
  const shell = { ...peer, 'X-Yolo-Shell': '1' };
  const s = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, autoMerge: false, soloUrl: '', ...phone.options, devicesDir });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${s.address().port}`;
  const drop = (headers) => request(at, '/api/build/nope-0000/drop', { 'X-Yolo-Build': '1', ...headers });
  const withToken = (t) => ({ Authorization: `Bearer ${t}` });
  try {
    const asked = await request(at, '/api/host-token', shell);
    assert.deepEqual([asked.status, asked.json()], [409, { ok: false, error: 'pair' }], 'never paired: no token');
    assert.equal((await drop({ ...peer, ...withToken('copied-token') })).status, 401, 'never paired: the token does not work from a peer');
    assert.equal((await drop(withToken('copied-token'))).status, 404, 'the Mac: past the token, the id is unknown');

    const pair = (body) => request(at, '/api/pair', shell, body);
    const { code } = startPairing({ dir: devicesDir });
    assert.equal((await pair({ code, key: 'junk' })).status, 400);
    const old = (await pair({ code })).json();
    assert.equal(deviceKey(old.id, { dir: devicesDir }), null);
    const b = await build({ 'host/e.mjs': 'export const e = 1;\n' });
    const noKey = await request(at, `/api/build/${b.id}/approval`, { ...shell, 'X-Yolo-Build': '1', ...withToken(old.token) }, {});
    assert.deepEqual([noKey.status, noKey.json().error], [409, 'no key']);

    const { key } = newKey();
    const paired = (await pair({ code: startPairing({ dir: devicesDir }).code, key })).json();
    assert.equal(deviceKey(paired.id, { dir: devicesDir }), key);
    const [listed] = listDevices({ dir: devicesDir });
    assert.equal(listed.signs, true);
    assert.ok(!JSON.stringify(listed).includes(key));
    assert.equal((await drop({ ...peer, ...withToken(paired.token) })).status, 404, 'paired');
    assert.equal((await drop({ ...peer, ...withToken(old.token) })).status, 401, 'pairing again retires the first token');

    removeDevice(paired.id, { dir: devicesDir });
    assert.equal((await drop({ ...peer, ...withToken(paired.token) })).status, 401, 'removed');
    assert.equal((await request(at, '/api/host-token', shell)).status, 409, 'removed: asked to pair');
    assert.notEqual(fs.readFileSync(tokenPath, 'utf8').trim(), 'copied-token');
    assert.equal(fs.statSync(tokenPath).mode & 0o777, 0o600);
    assert.equal((await drop(withToken('copied-token'))).status, 401, 'a copy of the old token is dead on the Mac too');
    assert.equal((await drop(withToken(fs.readFileSync(tokenPath, 'utf8').trim()))).status, 404, 'the new one works without a restart');
  } finally { s.close(); }
});

test('removing a name that is not paired leaves the host token alone', () => {
  const d = tempDir('yolo-devices-');
  fs.writeFileSync(path.join(d, 'host-token'), 'kept\n');
  redeemPairing({ code: startPairing({ dir: d }).code, node: 'n1', dir: d });
  assert.equal(removeDevice('nobody', { dir: d }), null);
  assert.equal(fs.readFileSync(path.join(d, 'host-token'), 'utf8'), 'kept\n');
});
