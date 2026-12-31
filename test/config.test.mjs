import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readConfig, writeConfig, validateConfig, serverHost, configPath, ConfigError } from '../scripts/config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmps = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-config-')); tmps.push(d); return d; };
const good = { server: 'https://mac.tail1234.ts.net:4790/', team: 'ABCDE12345', bundleId: 'yolo.alice' };

test('the committed example validates', () => {
  const ex = JSON.parse(fs.readFileSync(path.join(root, 'yolo.config.example.json'), 'utf8'));
  assert.deepEqual(validateConfig(ex), { ...ex, solo: null, notify: null });
});

test('a missing file says to copy the example', () => {
  assert.throws(() => readConfig(tmp()), (e) => e instanceof ConfigError && /copy yolo.config.example.json/.test(e.message));
});

test('write then read round-trips, trims, adds the trailing slash and nulls an empty solo', () => {
  const d = tmp();
  writeConfig({ ...good, server: ' http://mac.tail1234.ts.net:4790 ', solo: '' }, d);
  assert.deepEqual(readConfig(d), { ...good, solo: null, notify: null, agent: 'claude' });
  assert.ok(fs.readFileSync(configPath(d), 'utf8').endsWith('\n'));
});

test('notify keeps an http(s) url, nulls empty, refuses the rest', () => {
  assert.equal(validateConfig({ ...good, notify: 'http://127.0.0.1:4747/api/notify' }).notify, 'http://127.0.0.1:4747/api/notify');
  assert.equal(validateConfig({ ...good, notify: '' }).notify, null);
  assert.throws(() => validateConfig({ ...good, notify: '127.0.0.1:4747' }), /notify must be/);
});

test('solo keeps an http(s) url without its trailing slash', () => {
  assert.equal(validateConfig({ ...good, solo: 'https://solo.example/' }).solo, 'https://solo.example');
  assert.throws(() => validateConfig({ ...good, solo: 'solo.example' }), /solo must be/);
});

test('each field is checked', () => {
  assert.throws(() => validateConfig({ ...good, team: 'abc' }), /team must be/);
  assert.throws(() => validateConfig({ ...good, bundleId: 'yolo' }), /bundleId must be/);
  assert.throws(() => validateConfig({ ...good, bundleId: 'yolo..x' }), /bundleId must be/);
  assert.throws(() => validateConfig({ ...good, server: 'ftp://mac.ts.net/' }), /http or https/);
  assert.throws(() => validateConfig({ ...good, server: 'http://10.0.0.2:4790/' }), /DNS name/);
  assert.throws(() => validateConfig({ ...good, server: undefined }), /server is required/);
  assert.throws(() => validateConfig({ ...good, server: '   ' }), /server is required/);
  for (const s of ['http://mac.ts.net:4790/x', 'http://mac.ts.net:4790?x', 'http://mac.ts.net:4790/#x', 'http://mac.ts.net:4790/%20/']) {
    assert.throws(() => validateConfig({ ...good, server: s }), /nothing after/, s);
  }
  assert.throws(() => validateConfig([]), /JSON object/);
  assert.throws(() => validateConfig({ ...good, bundleId: 123 }), /bundleId must be/);
});

test('the server is always https on the host\'s port, however it is written; localhost keeps http', () => {
  const server = (s) => validateConfig({ ...good, server: s }).server;
  for (const s of ['http://mac.tail1234.ts.net:4790/', 'http://mac.tail1234.ts.net', 'https://mac.tail1234.ts.net', 'https://Mac.tail1234.ts.net:4790']) {
    assert.equal(server(s), 'https://mac.tail1234.ts.net:4790/', s);
  }
  assert.equal(server('http://mac.tail1234.ts.net:5000'), 'https://mac.tail1234.ts.net:5000/');
  assert.equal(server('http://localhost:4790'), 'http://localhost:4790/');
});

test('serverHost takes the host out of the URL', () => {
  assert.equal(serverHost('https://Mac.Tail1234.ts.net:4790/'), 'mac.tail1234.ts.net');
  assert.equal(serverHost('http://mac.ts.net:4790'), 'mac.ts.net');
});

test('the CLI prints one value and fails on an unknown key', () => {
  const d = tmp();
  writeConfig(good, d);
  fs.mkdirSync(path.join(d, 'scripts'));
  fs.copyFileSync(path.join(root, 'scripts', 'config.mjs'), path.join(d, 'scripts', 'config.mjs'));
  const cli = (...a) => execFileSync(process.execPath, [path.join(d, 'scripts', 'config.mjs'), ...a], { encoding: 'utf8' });
  assert.equal(cli('bundleId'), 'yolo.alice\n');
  assert.equal(cli('serverHost'), 'mac.tail1234.ts.net\n');
  assert.equal(cli('solo'), '\n');
  assert.deepEqual(JSON.parse(cli()), { ...good, solo: null, notify: null, agent: 'claude' });
  assert.throws(() => cli('nope'), /unknown key nope/);
  assert.throws(() => cli('toString'), /unknown key toString/);
});
