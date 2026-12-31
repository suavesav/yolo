import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALPHABET, MAX_TRIES, PairError, startPairing, redeemPairing, listDevices, removeDevice,
  deviceForBearer, deviceForNode, hasDevices, normalizeCode, cleanName, withLock, LOCK_NAME,
} from '../host/devices.mjs';
import { parseArgs, pairMessage, deviceLines } from '../host/setup.mjs';

const SETUP = fileURLToPath(new URL('../host/setup.mjs', import.meta.url));
const tmps = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });
const tmpDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-devices-'));
  tmps.push(d);
  return path.join(d, 'yolo');
};
const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const NODE = 'nABC123CNTRL';

function paired(dir, { name, node = NODE } = {}) {
  const { code } = startPairing({ name, dir });
  return redeemPairing({ code, node, dir });
}

test('a code is 8 characters of the unambiguous alphabet, shown as XXXX-XXXX', () => {
  assert.doesNotMatch(ALPHABET, /[0O1IL]/);
  const dir = tmpDir();
  const seen = new Set();
  let last;
  for (let i = 0; i < 50; i++) {
    const { code, expires, name } = startPairing({ dir, now: 1000 });
    last = code;
    assert.match(code, new RegExp(`^[${ALPHABET}]{4}-[${ALPHABET}]{4}$`));
    assert.equal(expires, new Date(1000 + 10 * 60e3).toISOString());
    assert.equal(name, 'phone');
    seen.add(code);
  }
  assert.ok(seen.size > 45, 'codes differ');
  const p = read(dir, 'pairing.json');
  assert.deepEqual(Object.keys(p).sort(), ['expires', 'hash', 'name', 'tries']);
  assert.equal(p.tries, 0);
  assert.equal(p.hash, sha(normalizeCode(last)));
  assert.ok(!JSON.stringify(p).includes(last));
  assert.ok(!JSON.stringify(p).includes(normalizeCode(last)));
  assert.equal(normalizeCode(' abcd-efgh '), 'ABCDEFGH');
  assert.equal(normalizeCode('ab cd\tef-gh'), 'ABCDEFGH');
});

test('names: default, trimmed, limited to 40 of the allowed characters', () => {
  assert.equal(cleanName(undefined), 'phone');
  assert.equal(cleanName('   '), 'phone');
  assert.equal(cleanName('  my phone_2.b-c '), 'my phone_2.b-c');
  assert.equal(cleanName('x'.repeat(40)), 'x'.repeat(40));
  for (const bad of ['x'.repeat(41), 'ph/one', 'emoji \u{1F600}', 'a\nb']) {
    assert.throws(() => cleanName(bad), (e) => e instanceof PairError && e.code === 'name', JSON.stringify(bad));
  }
  assert.throws(() => startPairing({ name: 'no/slash', dir: tmpDir() }), /name:/);
});

test('the code redeems once for a token that is returned once and stored as a hash', () => {
  const dir = tmpDir();
  const { code } = startPairing({ name: 'iPhone', dir, now: 5000 });
  const r = redeemPairing({ code: code.toLowerCase().replace('-', ' '), node: NODE, dir, now: 6000 });
  assert.match(r.id, /^[0-9a-f]{8}$/);
  assert.equal(r.name, 'iPhone');
  assert.match(r.token, /^[A-Za-z0-9_-]{43}$/, '32 bytes, base64url');
  assert.ok(!fs.existsSync(path.join(dir, 'pairing.json')), 'the code is spent');
  const stored = read(dir, 'devices.json');
  assert.deepEqual(stored.devices, [{ id: r.id, name: 'iPhone', hash: sha(r.token), node: NODE, added: new Date(6000).toISOString(), seen: null }]);
  assert.ok(!fs.readFileSync(path.join(dir, 'devices.json'), 'utf8').includes(r.token));
  assert.deepEqual(listDevices({ dir }), [{ id: r.id, name: 'iPhone', node: NODE, added: new Date(6000).toISOString(), seen: null, signs: false }]);
  assert.equal(hasDevices({ dir }), true);
  assert.throws(() => redeemPairing({ code, node: NODE, dir }), (e) => e instanceof PairError && e.code === 'none');
  assert.throws(() => redeemPairing({ code, node: null, dir }), TypeError, 'a device is always bound to a node');
});

test('an expired code is none and its file is deleted', () => {
  const dir = tmpDir();
  const { code } = startPairing({ dir, now: 0, ttlMs: 1000 });
  assert.throws(() => redeemPairing({ code, node: NODE, dir, now: 1000 }), (e) => e.code === 'none');
  assert.ok(!fs.existsSync(path.join(dir, 'pairing.json')));
  assert.throws(() => redeemPairing({ code, node: NODE, dir, now: 0 }), (e) => e.code === 'none', 'no code at all');
  assert.equal(hasDevices({ dir }), false);
});

test('wrong codes count; the fifth spends the pending code until it expires', () => {
  const dir = tmpDir();
  const { code, expires } = startPairing({ dir, now: 0 });
  for (let i = 1; i < MAX_TRIES; i++) {
    assert.throws(() => redeemPairing({ code: 'AAAA-AAAA', node: NODE, dir, now: 1 }), (e) => e instanceof PairError && e.code === 'bad');
    assert.equal(read(dir, 'pairing.json').tries, i);
  }
  assert.throws(() => redeemPairing({ code: 'AAAA-AAAA', node: NODE, dir, now: 1 }), (e) => e.code === 'spent');
  assert.deepEqual(read(dir, 'pairing.json'), { name: 'phone', expires, tries: MAX_TRIES, spent: true }, 'the hash is gone');
  assert.throws(() => redeemPairing({ code, node: NODE, dir, now: 2 }), (e) => e.code === 'spent', 'the right code too');
  assert.throws(() => redeemPairing({ code, node: NODE, dir, now: Date.parse(expires) }), (e) => e.code === 'none', 'then expired');
  assert.ok(!fs.existsSync(path.join(dir, 'pairing.json')));
  assert.equal(hasDevices({ dir }), false);
  const again = startPairing({ dir });
  assert.equal(redeemPairing({ code: again.code, node: NODE, dir }).name, 'phone');
});

test('a name already paired gets " 2", " 3"', () => {
  const dir = tmpDir();
  assert.equal(paired(dir, { name: 'phone', node: 'n1' }).name, 'phone');
  assert.equal(paired(dir, { name: 'phone', node: 'n2' }).name, 'phone 2');
  assert.equal(paired(dir, { name: 'phone', node: 'n3' }).name, 'phone 3');
  assert.equal(paired(dir, { name: 'ipad', node: 'n4' }).name, 'ipad');
  const ids = listDevices({ dir }).map((d) => d.id);
  assert.equal(new Set(ids).size, 4);
});

test('deviceForBearer matches the token from its node only', () => {
  const dir = tmpDir();
  assert.equal(deviceForBearer('Bearer x', { node: NODE, dir }), null, 'no devices file');
  const a = paired(dir, { name: 'a' });
  const b = paired(dir, { name: 'b', node: 'nOTHER' });
  const hit = deviceForBearer(`Bearer ${a.token}`, { node: NODE, dir });
  assert.equal(hit.id, a.id);
  assert.equal(hit.hash, undefined);
  assert.equal(deviceForBearer(`bearer ${a.token} `, { node: NODE, dir }).id, a.id);
  assert.equal(deviceForBearer(`Bearer ${b.token}`, { node: 'nOTHER', dir }).id, b.id);
  assert.equal(deviceForBearer(`Bearer ${a.token}`, { node: 'nOTHER', dir }), null, 'another node');
  assert.equal(deviceForBearer(`Bearer ${a.token}`, { node: null, dir }), null, 'no node');
  assert.equal(deviceForBearer(`Bearer ${a.token}`, { dir }), null, 'node left out');
  assert.equal(deviceForBearer(`Bearer ${a.token}x`, { node: NODE, dir }), null);
  assert.equal(deviceForBearer(a.token, { node: NODE, dir }), null, 'no scheme');
  assert.equal(deviceForBearer(`Basic ${a.token}`, { node: NODE, dir }), null);
  assert.equal(deviceForBearer(undefined, { node: NODE, dir }), null);
  const before = fs.statSync(path.join(dir, 'devices.json')).mtimeMs;
  deviceForBearer(`Bearer ${a.token}`, { node: NODE, dir });
  assert.equal(fs.statSync(path.join(dir, 'devices.json')).mtimeMs, before, 'no write');
});

test('a device with no node recorded never matches', () => {
  const dir = tmpDir();
  const a = paired(dir, { name: 'a' });
  const file = path.join(dir, 'devices.json');
  const v = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const node of [null, '']) {
    v.devices[0].node = node;
    fs.writeFileSync(file, JSON.stringify(v));
    for (const from of [null, undefined, NODE, '']) assert.equal(deviceForBearer(`Bearer ${a.token}`, { node: from, dir }), null, `${node} from ${from}`);
  }
});

test('pairing again from the same node replaces that device and retires its token', () => {
  const dir = tmpDir();
  const first = paired(dir, { name: 'phone' });
  const other = paired(dir, { name: 'ipad', node: 'nIPAD' });
  const second = paired(dir, { name: 'phone' });
  assert.equal(second.name, 'phone', 'the old entry no longer takes the name');
  assert.notEqual(second.id, first.id);
  assert.deepEqual(listDevices({ dir }).map((d) => [d.name, d.node]).sort(), [['ipad', 'nIPAD'], ['phone', NODE]]);
  assert.equal(deviceForBearer(`Bearer ${first.token}`, { node: NODE, dir }), null);
  assert.equal(deviceForBearer(`Bearer ${second.token}`, { node: NODE, dir }).id, second.id);
  assert.equal(deviceForBearer(`Bearer ${other.token}`, { node: 'nIPAD', dir }).id, other.id);
  assert.equal(deviceForNode(NODE, { dir }).id, second.id);
  assert.equal(deviceForNode('nNONE', { dir }), null);
  assert.equal(deviceForNode(null, { dir }), null);
});

test('a read-modify-write waits for the lock, and a stale lock is broken', () => {
  const dir = tmpDir();
  startPairing({ dir });
  const lock = path.join(dir, LOCK_NAME);
  fs.writeFileSync(lock, '1\n');
  const t0 = Date.now();
  assert.throws(() => startPairing({ dir, lock: { wait: 150 } }), /devices locked/);
  assert.ok(Date.now() - t0 >= 150, 'it waited');
  assert.throws(() => redeemPairing({ code: 'AAAA-AAAA', node: NODE, dir, lock: { wait: 50 } }), /devices locked/);
  assert.throws(() => removeDevice('x', { dir, lock: { wait: 50 } }), /devices locked/);
  assert.equal(read(dir, 'pairing.json').tries, 0, 'nothing written while locked');
  const old = new Date(Date.now() - 60e3);
  fs.utimesSync(lock, old, old);
  const { code } = startPairing({ dir, lock: { wait: 50 } });
  assert.ok(!fs.existsSync(lock), 'released');
  assert.equal(withLock(dir, () => 7), 7);
  assert.throws(() => withLock(dir, () => { throw new Error('boom'); }), /boom/);
  assert.ok(!fs.existsSync(lock), 'released after a throw');
  assert.equal(redeemPairing({ code, node: NODE, dir }).name, 'phone');
});

test('removeDevice by id or name; the token stops matching', () => {
  const dir = tmpDir();
  const a = paired(dir, { name: 'a' });
  const b = paired(dir, { name: 'b', node: 'nB' });
  assert.equal(removeDevice('nope', { dir }), null);
  const gone = removeDevice(a.id, { dir });
  assert.equal(gone.name, 'a');
  assert.equal(gone.hash, undefined);
  assert.equal(deviceForBearer(`Bearer ${a.token}`, { node: NODE, dir }), null);
  assert.equal(removeDevice('b', { dir }).id, b.id);
  assert.deepEqual(listDevices({ dir }), []);
  assert.equal(hasDevices({ dir }), false);
});

test('files are 0600 in a 0700 directory, and a symlink or hard link is refused', () => {
  const dir = tmpDir();
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  const { code } = startPairing({ dir });
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'the directory is narrowed');
  assert.equal(fs.statSync(path.join(dir, 'pairing.json')).mode & 0o777, 0o600);
  const a = redeemPairing({ code, node: NODE, dir });
  const file = path.join(dir, 'devices.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ['devices.json'], 'no temp files left');

  const elsewhere = path.join(path.dirname(dir), 'planted.json');
  fs.copyFileSync(file, elsewhere);
  fs.rmSync(file);
  fs.symlinkSync(elsewhere, file);
  assert.throws(() => deviceForBearer(`Bearer ${a.token}`, { node: NODE, dir }));
  assert.throws(() => hasDevices({ dir }));
  assert.throws(() => listDevices({ dir }));
  fs.rmSync(file);
  fs.linkSync(elsewhere, file);
  assert.throws(() => hasDevices({ dir }), /links/);
  fs.rmSync(file);

  const target = path.join(path.dirname(dir), 'target.json');
  fs.writeFileSync(target, 'keep');
  fs.symlinkSync(target, path.join(dir, 'pairing.json'));
  assert.throws(() => redeemPairing({ code: 'AAAA-AAAA', node: NODE, dir }));
  startPairing({ dir });
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
  assert.equal(fs.lstatSync(path.join(dir, 'pairing.json')).isFile(), true);
});

test('a symlinked config directory is refused', () => {
  const real = tmpDir();
  fs.mkdirSync(real);
  const link = `${real}-link`;
  fs.symlinkSync(real, link);
  assert.throws(() => startPairing({ dir: link }), /not a directory/);
  assert.throws(() => hasDevices({ dir: link }), /not a directory/);
});

test('setup parses --pair [name], --devices and --unpair <x>', () => {
  assert.deepEqual(parseArgs(['--pair']).values, {});
  assert.ok(parseArgs(['--pair']).flags.has('--pair'));
  assert.deepEqual(parseArgs(['--pair', 'my phone']).values, { '--pair': 'my phone' });
  assert.ok(parseArgs(['--pair', '--yes']).flags.has('--yes'));
  assert.ok(parseArgs(['--devices']).flags.has('--devices'));
  assert.deepEqual(parseArgs(['--unpair', 'ab12cd34']).values, { '--unpair': 'ab12cd34' });
  assert.throws(() => parseArgs(['--unpair']), /--unpair needs a value/);
  const row = "on Yolo's home screen, swipe in from the right edge, tap the Settings button at the top, then Pair this phone";
  assert.equal(pairMessage({ name: 'phone', code: 'ABCD-EFGH' }, 60000),
    `Pairing code for phone: ABCD-EFGH (expires in 1 minute). On the phone, open Yolo and enter the code in the Pair prompt. If no prompt shows: ${row}.`);
  assert.deepEqual(deviceLines([]), ['no paired devices']);
  assert.deepEqual(deviceLines([{ id: 'ab12cd34', name: 'phone', node: 'n1', added: '2026-12-09T00:00:00.000Z' }]),
    ['phone  id ab12cd34  node n1  added 2026-12-09T00:00:00.000Z  pair again to merge yolo changes  not seen over https yet']);
});

test('setup --pair, --devices and --unpair from a terminal', () => {
  const dir = tmpDir();
  const env = { ...process.env, YOLO_DEVICES_DIR: dir };
  const run = (...args) => spawnSync(process.execPath, [SETUP, ...args], { env, encoding: 'utf8' });
  const out = execFileSync(process.execPath, [SETUP, '--pair', 'desk'], { env, encoding: 'utf8' });
  const code = /: ([A-Z0-9]{4}-[A-Z0-9]{4}) \(/.exec(out)[1];
  assert.match(out, /^Pairing code for desk: /);
  const d = redeemPairing({ code, node: NODE, dir });
  assert.match(run('--devices').stdout, new RegExp(`^desk  id ${d.id}  node ${NODE}  added `));
  const bad = run('--unpair', 'nope');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no paired device nope/);
  const ok = run('--unpair', 'desk');
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, `removed desk (id ${d.id})\n`);
  assert.equal(run('--devices').stdout, 'no paired devices\n');
  assert.equal(run('--pair', 'bad/name').status, 1);
});
