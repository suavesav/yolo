import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isTailnetIP, canonicalIP, tailnetAddresses, parseStatus, tailnetDirectory,
  ensureToken, readToken, bearerMatches,
} from '../host/identity.mjs';

const tmps = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });
const tmpDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-identity-'));
  tmps.push(d);
  return d;
};

const STATUS = {
  Self: { UserID: 1, TailscaleIPs: ['100.1.1.1', 'fd7a:115c:a1e0::1'] },
  User: { 1: { LoginName: 'me@example.com' }, 2: { LoginName: 'other@example.com' } },
  Peer: {
    k1: { ID: 'nK1CNTRL', UserID: 1, TailscaleIPs: ['100.2.2.2'] },
    k2: { ID: 12345, UserID: 2, TailscaleIPs: ['100.3.3.3'] },
    k3: { UserID: 9, TailscaleIPs: ['100.4.4.4'] },
  },
};

test('isTailnetIP covers 100.64.0.0/10 and fd7a:115c:a1e0::/48', () => {
  for (const ip of ['100.64.0.1', '100.101.102.103', '100.127.255.255', 'fd7a:115c:a1e0::1234:abcd']) assert.equal(isTailnetIP(ip), true, ip);
  for (const ip of ['100.63.255.255', '100.128.0.0', '127.0.0.1', '10.0.0.1', 'fd7a:115c:a1e1::1', '::1', 'nope', undefined]) assert.equal(isTailnetIP(ip), false, String(ip));
});

test('canonicalIP gives one spelling per address', () => {
  assert.equal(canonicalIP('::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(canonicalIP('FD7A:115C:A1E0:0:0:0:1234:ABCD'), 'fd7a:115c:a1e0::1234:abcd');
  assert.equal(canonicalIP('fe80::1%utun4'), 'fe80::1');
  assert.equal(canonicalIP('x'), null);
  assert.equal(canonicalIP(5), null);
});

test('tailnetAddresses picks tailnet addresses and ignores the rest', () => {
  const interfaces = {
    lo0: [{ address: '127.0.0.1' }, { address: '::1' }],
    en0: [{ address: '192.168.1.5' }, { address: 'fe80::1' }, { address: '100.63.0.1' }],
    utun4: [
      { address: '100.101.102.103' },
      { address: 'FD7A:115C:A1E0:0:0:0:1234:ABCD' },
      { address: 'fe80::abcd%utun4' },
    ],
    utun5: undefined,
  };
  assert.deepEqual(tailnetAddresses(interfaces), ['100.101.102.103', 'fd7a:115c:a1e0::1234:abcd']);
  assert.deepEqual(tailnetAddresses({}), []);
});

test('parseStatus reads the owner, this node and each peer address', () => {
  const p = parseStatus(STATUS);
  assert.equal(p.owner, 'me@example.com');
  assert.deepEqual([...p.self].sort(), ['100.1.1.1', 'fd7a:115c:a1e0::1']);
  assert.equal(p.peers.get('100.2.2.2'), 'me@example.com');
  assert.equal(p.peers.get('100.3.3.3'), 'other@example.com');
  assert.equal(p.peers.has('100.4.4.4'), true);
  assert.equal(p.peers.get('100.4.4.4'), null);
  for (const empty of [null, {}]) {
    const e = parseStatus(empty);
    assert.equal(e.owner, null);
    assert.equal(e.self.size, 0);
    assert.equal(e.peers.size, 0);
  }
});

test('parseStatus keeps each peer address\'s node id, non-empty only', () => {
  const p = parseStatus(STATUS);
  assert.equal(p.nodes.get('100.2.2.2'), 'nK1CNTRL');
  assert.equal(p.nodes.get('100.3.3.3'), '12345', 'kept as a string');
  assert.equal(p.nodes.has('100.4.4.4'), false, 'a peer with no ID');
  assert.equal(p.nodes.has('100.1.1.1'), false, 'not this node');
  const blank = parseStatus({ ...STATUS, Peer: { k: { ID: '', UserID: 1, TailscaleIPs: ['100.5.5.5'] } } });
  assert.equal(blank.nodes.size, 0);
  assert.equal(blank.peers.get('100.5.5.5'), 'me@example.com');
  assert.equal(parseStatus(null).nodes.size, 0);
});

test('parseStatus: a tagged node has no owner and a tagged peer no login', () => {
  const tagged = { ...STATUS, Self: { ...STATUS.Self, Tags: ['tag:server'] } };
  assert.equal(parseStatus(tagged).owner, null);
  const emptyTags = { ...STATUS, Self: { ...STATUS.Self, Tags: [] } };
  assert.equal(parseStatus(emptyTags).owner, 'me@example.com');

  const pseudo = { ...STATUS, User: { ...STATUS.User, 1: { LoginName: 'tagged-devices' } } };
  const p = parseStatus(pseudo);
  assert.equal(p.owner, null, 'self user is the tagged-devices pseudo-user');
  assert.equal(p.peers.get('100.2.2.2'), null);
  assert.equal(p.peers.get('100.3.3.3'), 'other@example.com');

  const peerTagged = { ...STATUS, User: { ...STATUS.User, 2: { LoginName: 'tagged-devices' } } };
  const q = parseStatus(peerTagged);
  assert.equal(q.owner, 'me@example.com');
  assert.equal(q.peers.get('100.3.3.3'), null);
  assert.equal(q.peers.has('100.3.3.3'), true);
});

const NET = {
  Self: { UserID: 1, TailscaleIPs: ['100.64.0.1', 'fd7a:115c:a1e0::1'] },
  User: STATUS.User,
  Peer: {
    k1: { ID: 'nK1CNTRL', UserID: 1, TailscaleIPs: ['100.64.2.2'] },
    k2: { UserID: 2, TailscaleIPs: ['100.64.3.3'] },
    k3: { UserID: 9, TailscaleIPs: ['100.64.4.4'] },
  },
};

function directory(overrides = {}) {
  const clock = { t: 1000 };
  const calls = { n: 0 };
  let status = NET;
  const d = tailnetDirectory({
    ttl: 100,
    now: () => clock.t,
    fetch: async () => { calls.n++; return typeof status === 'function' ? status() : status; },
    ...overrides,
  });
  return { d, clock, calls, set: (s) => { status = s; } };
}

test('tailnetDirectory answers owner and peer logins from one status', async () => {
  const { d, calls } = directory();
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 1);
  assert.equal(await d.login('100.64.2.2'), 'me@example.com');
  assert.equal(await d.login('100.64.3.3'), 'other@example.com');
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 1, 'known peers within the ttl do not refetch');
});

test('tailnetDirectory.node answers by the rules login follows', async () => {
  const { d, calls, set } = directory();
  assert.equal(await d.node('100.64.2.2'), 'nK1CNTRL');
  assert.equal(calls.n, 1);
  assert.equal(await d.node('100.64.3.3'), null, 'a listed peer with no ID');
  assert.equal(await d.node('100.64.0.1'), null, 'this node');
  assert.equal(await d.node('127.0.0.1'), null, 'a local address');
  assert.equal(calls.n, 1);
  assert.equal(await d.node('100.64.9.9'), null, 'unknown');
  assert.equal(calls.n, 2, 'an unknown address triggers one refresh');
  set({ ...NET, Peer: { ...NET.Peer, k9: { ID: 'nK9CNTRL', UserID: 1, TailscaleIPs: ['100.64.9.9'] } } });
  assert.equal(await d.node('100.64.9.9'), 'nK9CNTRL');
  assert.equal(await d.login('100.64.9.9'), 'me@example.com');
  assert.equal(calls.n, 3);
});

test('tailnetDirectory: this node and local addresses have no login', async () => {
  const { d, calls } = directory();
  await d.owner();
  assert.equal(await d.login('100.64.0.1'), null);
  const before = calls.n;
  assert.equal(await d.login('127.0.0.1'), null);
  assert.equal(await d.login('::1'), null);
  assert.equal(await d.login(undefined), null);
  assert.equal(calls.n, before, 'a non-tailnet address never fetches');
  const fresh = directory();
  assert.equal(await fresh.d.login('127.0.0.1'), null);
  assert.equal(fresh.calls.n, 0, 'and does not fetch even when nothing is loaded');
});

test('tailnetDirectory refreshes for an unknown address and after the ttl', async () => {
  const { d, clock, calls, set } = directory();
  await d.owner();
  assert.equal(calls.n, 1);
  assert.equal(await d.login('100.64.9.9'), null);
  assert.equal(calls.n, 2, 'an unknown address triggers one refresh');

  set({ ...NET, Peer: { ...NET.Peer, k9: { UserID: 1, TailscaleIPs: ['100.64.9.9'] } } });
  assert.equal(await d.login('100.64.9.9'), 'me@example.com');
  assert.equal(calls.n, 3);

  clock.t += 50;
  await d.owner();
  assert.equal(calls.n, 3, 'inside the ttl');
  clock.t += 51;
  await d.owner();
  assert.equal(calls.n, 4, 'past the ttl');
});

test('tailnetDirectory keeps the previous status when a refresh fails', async () => {
  const { d, clock, calls, set } = directory();
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 1);
  set(null);
  clock.t += 500;
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 2, 'the stale status is refreshed once');
  assert.equal(await d.login('100.64.3.3'), 'other@example.com');
  assert.equal(calls.n, 2, 'the failed refresh restarted the ttl');
  set(() => { throw new Error('spawn failed'); });
  clock.t += 500;
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 3);
});

test('tailnetDirectory: a failed fetch counts as a refresh until the ttl passes', async () => {
  const { d, clock, calls, set } = directory();
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 1);
  set(null);
  clock.t += 101;
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 2);
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(await d.login('100.64.2.2'), 'me@example.com');
  assert.equal(await d.login('100.64.3.3'), 'other@example.com');
  assert.equal(calls.n, 2, 'inside the ttl after a failure');
  clock.t += 100;
  await d.owner();
  assert.equal(calls.n, 2, 'at the ttl boundary');
  clock.t += 1;
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 3, 'past the ttl after a failure');
  set(NET);
  clock.t += 101;
  assert.equal(await d.owner(), 'me@example.com');
  assert.equal(calls.n, 4);
});

test('tailnetDirectory: no status yet means no owner, asked once per ttl from the start', async () => {
  const { d, clock, calls } = directory({ fetch: async () => { calls.n++; return null; } });
  assert.equal(await d.owner(), null);
  assert.equal(await d.login('100.64.2.2'), null);
  assert.equal(await d.owner(), null);
  assert.equal(calls.n, 1, 'a CLI that never answered is not asked per request');
  clock.t += 101;
  assert.equal(await d.login('100.64.2.2'), null);
  assert.equal(calls.n, 2);
});

test('tailnetDirectory: concurrent callers share one fetch', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const d = tailnetDirectory({ fetch: async () => { calls++; await gate; return NET; } });
  const pending = [d.owner(), d.owner(), d.login('100.64.2.2'), d.login('100.64.3.3')];
  await new Promise((r) => setTimeout(r, 10));
  release();
  assert.deepEqual(await Promise.all(pending), ['me@example.com', 'me@example.com', 'me@example.com', 'other@example.com']);
  assert.equal(calls, 1);
});

test('ensureToken creates a 0600 file in a 0700 directory and then reuses it', () => {
  const file = path.join(tmpDir(), 'cfg', 'yolo', 'host-token');
  const t = ensureToken(file);
  assert.match(t, /^[0-9a-f]{64}$/);
  assert.equal(fs.readFileSync(file, 'utf8'), `${t}\n`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  const before = fs.statSync(file);
  assert.equal(ensureToken(file), t);
  const after = fs.statSync(file);
  assert.equal(after.ino, before.ino, 'the file is not replaced');
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(readToken(file), t);
});

test('ensureToken tightens an existing directory to 0700', () => {
  const dir = path.join(tmpDir(), 'cfg');
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o755);
  const file = path.join(dir, 'host-token');
  const t = ensureToken(file);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(readToken(file), t);
});

test('ensureToken narrows an existing token file and its directory at every boot', () => {
  const dir = path.join(tmpDir(), 'cfg');
  const file = path.join(dir, 'host-token');
  const t = ensureToken(file);
  fs.chmodSync(dir, 0o755);
  fs.chmodSync(file, 0o644);
  const before = fs.statSync(file);
  assert.equal(ensureToken(file), t);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(file).ino, before.ino, 'the file is not replaced');
  fs.chmodSync(file, 0o400);
  assert.equal(ensureToken(file), t);
  assert.equal(fs.statSync(file).mode & 0o777, 0o400);
});

test('ensureToken replaces a file that holds only whitespace', () => {
  const file = path.join(tmpDir(), 'host-token');
  fs.writeFileSync(file, ' \n');
  const t = ensureToken(file);
  assert.match(t, /^[0-9a-f]{64}$/);
  assert.equal(readToken(file), t);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('readToken is null for a missing or blank file', () => {
  const dir = tmpDir();
  assert.equal(readToken(path.join(dir, 'missing')), null);
  const blank = path.join(dir, 'blank');
  fs.writeFileSync(blank, '  \n\t\n');
  assert.equal(readToken(blank), null);
  const tok = path.join(dir, 'tok');
  fs.writeFileSync(tok, '  abc\n');
  assert.equal(readToken(tok), 'abc');
});

test('bearerMatches compares the whole token, case-insensitive on the scheme', () => {
  assert.equal(bearerMatches('Bearer abc', 'abc'), true);
  assert.equal(bearerMatches('bearer abc', 'abc'), true);
  assert.equal(bearerMatches('Bearer abd', 'abc'), false);
  assert.equal(bearerMatches('Basic abc', 'abc'), false);
  assert.equal(bearerMatches(undefined, 'abc'), false);
  assert.equal(bearerMatches('Bearer abc', null), false);
  assert.equal(bearerMatches('Bearer abcd', 'abc'), false);
  assert.equal(bearerMatches('Bearer ab', 'abc'), false);
  assert.equal(bearerMatches('Bearer ', 'abc'), false);
  assert.equal(bearerMatches('Bearer abc def', 'abc'), false);
});
