import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { bindTailnet } from '../host/serve.mjs';
import { ensureMacKey, macCredentials, macKeyPath, macPublicKey } from '../host/mac-key.mjs';
import { HTTPS_ONLY, createTailnetServer } from '../host/tailnet-listener.mjs';
import { tempDir } from './lifecycle.mjs';

const secret = macCredentials({ dir: path.join(tempDir('yolo-listen-'), 'yolo') });
const credentials = () => secret;

const handler = (req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('hi'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeLog() {
  const calls = { log: [], error: [] };
  return { calls, log: (m) => calls.log.push(m), error: (m) => calls.error.push(m) };
}

async function freePort(host = '127.0.0.1') {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, host, r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function until(fn, ms = 1000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(5);
  }
  return await fn();
}

const request = (host, port, { over = https, method = 'GET', body } = {}) => new Promise((resolve, reject) => {
  const req = over.request({ host, port, method, path: '/', agent: false, rejectUnauthorized: false, headers: { Connection: 'close' } }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', reject);
  req.end(body);
});

test('binds each tailnet address, serves the handler and closes cleanly', async () => {
  const port = await freePort();
  const bound = [];
  const l = fakeLog();
  const t = bindTailnet({ handler, credentials, port, bound, addresses: () => ['127.0.0.1'], retry: 20, log: l });
  try {
    assert.ok(await until(() => bound.length === 1), 'bound');
    assert.deepEqual(bound, ['127.0.0.1']);
    assert.deepEqual(await request('127.0.0.1', port), { status: 200, body: 'hi' });
    assert.deepEqual(l.calls.log, [`tailnet listener on https://127.0.0.1:${port}/`]);
    assert.deepEqual(l.calls.error, []);
    await sleep(80);
    assert.deepEqual(bound, ['127.0.0.1']);
    assert.equal(l.calls.log.length, 1);
  } finally { t.close(); }
  assert.deepEqual(bound, []);
  await assert.rejects(request('127.0.0.1', port), { code: 'ECONNREFUSED' });
});

test('with no tailnet address it logs once and binds when one appears', async () => {
  const port = await freePort();
  const bound = [];
  const l = fakeLog();
  let addrs = [];
  const t = bindTailnet({ handler, credentials, port, bound, addresses: () => addrs, retry: 20, log: l });
  try {
    assert.deepEqual(l.calls.error, ['no tailnet address yet; retrying']);
    await sleep(100);
    assert.equal(l.calls.error.length, 1, 'logged once over several retries');
    assert.deepEqual(bound, []);
    addrs = ['127.0.0.1'];
    assert.ok(await until(() => bound.length === 1), 'bound on a later attempt');
    assert.deepEqual(await request('127.0.0.1', port), { status: 200, body: 'hi' });
    assert.equal(l.calls.log.length, 1);
    assert.equal(l.calls.error.length, 1);
  } finally { t.close(); }
});

test('an address that cannot be bound is logged once and retried', async () => {
  const port = await freePort();
  const bound = [];
  const l = fakeLog();
  const t = bindTailnet({ handler, credentials, port, bound, addresses: () => ['203.0.113.1'], retry: 20, log: l });
  try {
    await sleep(150);
    assert.equal(l.calls.error.length, 1, 'the failure is logged once');
    assert.match(l.calls.error[0], new RegExp(`^tailnet listener 203\\.0\\.113\\.1:${port}: .*EADDRNOTAVAIL.*; retrying$`));
    assert.deepEqual(bound, []);
    assert.deepEqual(l.calls.log, []);
  } finally { t.close(); }
  const seen = l.calls.error.length;
  await sleep(60);
  assert.equal(l.calls.error.length, seen);
});

test('one bad address does not stop the others', async () => {
  const port = await freePort();
  const bound = [];
  const l = fakeLog();
  const t = bindTailnet({ handler, credentials, port, bound, addresses: () => ['203.0.113.1', '127.0.0.1'], retry: 20, log: l });
  try {
    assert.ok(await until(() => bound.length === 1), 'bound');
    assert.deepEqual(bound, ['127.0.0.1']);
    assert.deepEqual(await request('127.0.0.1', port), { status: 200, body: 'hi' });
    await sleep(60);
    assert.equal(l.calls.error.length, 1);
  } finally { t.close(); }
});

test('an IPv6 address is logged with brackets', async (ctx) => {
  const port = await freePort('::1').catch(() => null);
  if (port === null) return ctx.skip('no IPv6 loopback');
  const bound = [];
  const l = fakeLog();
  const t = bindTailnet({ handler, credentials, port, bound, addresses: () => ['::1'], retry: 20, log: l });
  try {
    assert.ok(await until(() => bound.length === 1), 'bound');
    assert.deepEqual(bound, ['::1']);
    assert.deepEqual(l.calls.log, [`tailnet listener on https://[::1]:${port}/`]);
    assert.deepEqual(await request('::1', port), { status: 200, body: 'hi' });
  } finally { t.close(); }
});

test('without a usable Mac key an old app still gets plain http, a new one gets nothing, and TLS starts when the key is there', async () => {
  const port = await freePort();
  const bound = [];
  const l = fakeLog();
  let ready = false;
  let plain = true;
  const t = bindTailnet({ handler, credentials: () => { if (!ready) throw new Error('unreadable'); return secret; }, plain: () => plain, port, bound, addresses: () => ['127.0.0.1'], retry: 20, log: l });
  try {
    assert.ok(await until(() => bound.length === 1));
    await sleep(100);
    assert.deepEqual(l.calls.error, ['Mac key: unreadable; no app that checks for this Mac can connect, retrying']);
    assert.equal((await request('127.0.0.1', port, { over: http })).status, 200);
    await assert.rejects(request('127.0.0.1', port));
    plain = false;
    assert.equal((await request('127.0.0.1', port, { over: http })).status, 426, 'a missing key does not bring plain http back');
    ready = true;
    assert.ok(await until(async () => { try { return (await request('127.0.0.1', port)).status === 200; } catch { return false; } }), 'TLS on the same listener');
    assert.equal(bound.length, 1);
  } finally { t.close(); }
});

const shownKey = (port) => new Promise((resolve, reject) => {
  const c = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
    const { raw } = c.getPeerCertificate();
    c.destroy();
    resolve(new crypto.X509Certificate(raw).publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('base64'));
  });
  c.on('error', reject);
});

test('a Mac key that was replaced is used without a restart; one that is gone or damaged changes nothing', async () => {
  const port = await freePort();
  const dir = path.join(tempDir('yolo-listen-new-'), 'yolo');
  const l = fakeLog();
  const bound = [];
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(macKeyPath(dir), secret.key, { mode: 0o600 });
  const t = bindTailnet({ handler, credentials: () => macCredentials({ dir }), publicKey: () => macPublicKey({ dir }), port, bound, addresses: () => ['127.0.0.1'], retry: 20, log: l });
  try {
    assert.ok(await until(() => bound.length === 1));
    assert.equal(await shownKey(port), secret.publicKey);
    fs.writeFileSync(macKeyPath(dir), 'junk');
    await sleep(100);
    assert.equal(await shownKey(port), secret.publicKey);
    fs.rmSync(macKeyPath(dir));
    await sleep(100);
    assert.equal(await shownKey(port), secret.publicKey);
    assert.equal(macPublicKey({ dir }), null, 'the host does not make a second key by itself');
    const { publicKey } = ensureMacKey({ dir });
    assert.ok(await until(async () => await shownKey(port) === publicKey, 5000), 'the new key is shown');
    assert.equal(bound.length, 1);
    assert.deepEqual(l.calls.error, []);
  } finally { t.close(); }
});

async function tailnet(options) {
  const seen = [];
  const s = createTailnetServer({ credentials: secret, handler: async (req, res) => {
    let bytes = 0;
    for await (const c of req) bytes += c.length;
    seen.push({ encrypted: req.socket.encrypted === true, from: req.socket.remoteAddress, port: req.socket.localPort, bytes });
    res.end('hi');
  }, ...options });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { s, seen, port: s.address().port, close: () => { s.close(); s.closeAllConnections(); } };
}

test('one port answers TLS always and plain http only while it is allowed', async () => {
  let plain = true;
  const t = await tailnet({ plain: () => plain });
  try {
    const body = Buffer.alloc(3 * 1024 * 1024);
    assert.equal((await request('127.0.0.1', t.port, { method: 'POST', body })).body, 'hi');
    assert.equal((await request('127.0.0.1', t.port, { over: http, method: 'POST', body })).body, 'hi');
    assert.deepEqual(t.seen, [true, false].map((encrypted) => ({ encrypted, from: '127.0.0.1', port: t.port, bytes: body.length })));
    plain = false;
    assert.deepEqual(await request('127.0.0.1', t.port, { over: http }), { status: 426, body: HTTPS_ONLY });
    assert.equal((await request('127.0.0.1', t.port)).status, 200);
    assert.equal(t.seen.length, 3, 'a refused http request reaches no handler');
  } finally { t.close(); }
});

test('a connection that sends nothing, or half a request, is closed', async () => {
  const t = await tailnet({ plain: () => true, firstByte: 50, limits: { handshakeTimeout: 100, headersTimeout: 100, requestTimeout: 100, connectionsCheckingInterval: 20 } });
  const held = (text) => new Promise((resolve, reject) => {
    const c = net.connect(t.port, '127.0.0.1', () => { if (text) c.write(text); });
    const late = setTimeout(() => { c.destroy(); reject(new Error(`still open after ${JSON.stringify(text)}`)); }, 3000);
    c.on('error', () => {});
    c.on('close', () => { clearTimeout(late); resolve(true); });
    c.resume();
  });
  try {
    assert.deepEqual(await Promise.all([held(''), held('GET / HTTP/1.1\r\nHost: x\r\n'), held('\x16\x03\x01')]), [true, true, true]);
    assert.equal((await request('127.0.0.1', t.port)).status, 200, 'the listener still answers');
  } finally { t.close(); }
});
