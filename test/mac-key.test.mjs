import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureMacKey, installedKey, macCredentials, macKeyPath, macPublicKey } from '../host/mac-key.mjs';
import { startPairing, redeemPairing, markSecure, listDevices } from '../host/devices.mjs';
import { deviceLines, keyState } from '../host/setup.mjs';
import { tempDir } from './lifecycle.mjs';

const KEY = fileURLToPath(new URL('../host/mac-key.mjs', import.meta.url));
const INSTALL = fileURLToPath(new URL('../host/install.sh', import.meta.url));
const secrets = () => path.join(tempDir('yolo-key-'), 'yolo');
const mode = (f) => fs.statSync(f).mode & 0o777;

test('the key is made once, readable by the owner alone, and its public half is a P-256 point', () => {
  const dir = secrets();
  assert.equal(macPublicKey({ dir }), null);
  assert.ok(!fs.existsSync(dir), 'asking for the key makes nothing');
  const made = ensureMacKey({ dir });
  const point = Buffer.from(made.publicKey, 'base64');
  assert.equal(point.length, 65);
  assert.equal(point[0], 4);
  assert.equal(mode(macKeyPath(dir)), 0o600);
  assert.equal(mode(dir), 0o700);
  const before = fs.readFileSync(macKeyPath(dir), 'utf8');
  assert.equal(ensureMacKey({ dir }).publicKey, made.publicKey);
  assert.equal(macPublicKey({ dir }), made.publicKey);
  assert.equal(fs.readFileSync(macKeyPath(dir), 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), ['mac-key.pem']);
});

test('two processes that make the key at once end with the same one', async () => {
  const dir = secrets();
  const code = `const { ensureMacKey } = await import(${JSON.stringify(KEY)}); console.log(ensureMacKey({ dir: ${JSON.stringify(dir)} }).publicKey);`;
  const run = () => new Promise((resolve) => {
    let out = '';
    const c = spawn(process.execPath, ['--input-type=module', '-e', code]);
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => resolve(out.trim()));
  });
  const keys = await Promise.all([run(), run(), run(), run()]);
  assert.equal(new Set(keys).size, 1);
  assert.equal(keys[0], macPublicKey({ dir }));
});

test('a key file that is damaged, of another kind or a link is an error and is left as it is', () => {
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  for (const [text, why] of [['', /not a private key/], ['junk', /not a private key/], [rsa, /not a P-256 key/]]) {
    const dir = secrets();
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(macKeyPath(dir), text);
    assert.throws(() => ensureMacKey({ dir }), why);
    assert.throws(() => macCredentials({ dir }), why);
    assert.equal(fs.readFileSync(macKeyPath(dir), 'utf8'), text);
  }
  const dir = secrets();
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.symlinkSync(macKeyPath(secrets()), macKeyPath(dir));
  assert.throws(() => ensureMacKey({ dir }));
});

test('each start gets a new certificate for the same key, valid for years, with no name of the Mac in it', () => {
  const dir = secrets();
  const { publicKey } = ensureMacKey({ dir });
  const [one, two] = [macCredentials({ dir }), macCredentials({ dir })].map(({ cert }) => new crypto.X509Certificate(cert));
  assert.notEqual(one.serialNumber, two.serialNumber);
  for (const cert of [one, two]) {
    assert.equal(cert.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('base64'), publicKey);
    assert.ok(Date.parse(cert.validTo) > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);
    assert.equal(cert.subject, 'CN=yolo');
  }
  assert.deepEqual(fs.readdirSync(dir), ['mac-key.pem'], 'no certificate is kept');
});

test('setup says whether the installed app checks for this Mac', () => {
  const root = tempDir('yolo-root-');
  const read = () => 'KEY-1';
  assert.equal(installedKey(root), null);
  assert.equal(keyState(root, {}, () => null).installed, false, 'the next install makes the key');
  assert.equal(keyState(root, {}, () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); }).note, "the Mac's key is unreadable: EACCES");
  const link = Object.assign(new Error('ELOOP: too many symbolic links'), { code: 'ELOOP' });
  assert.equal(keyState(root, {}, () => { throw link; }).installed, false, 'a link is not a key either');
  const damaged = secrets();
  fs.mkdirSync(damaged, { mode: 0o700 });
  fs.writeFileSync(macKeyPath(damaged), 'junk');
  const bad = keyState(root, { dir: damaged });
  assert.deepEqual([bad.ok, bad.installed], [false, false]);
  assert.match(bad.note, /mac-key\.pem is not a private key; put a backup of it back, or delete it, then run npm run install-phone$/);
  assert.deepEqual(keyState(root, {}, read), { ok: true, installed: false, note: 'the installed app does not check for this Mac yet, run npm run install-phone' });
  fs.mkdirSync(path.join(root, 'build'));
  fs.writeFileSync(path.join(root, 'build', 'installed-key'), 'KEY-0\n');
  assert.match(keyState(root, {}, read).note, /^the installed app checks for another key, run/);
  fs.writeFileSync(path.join(root, 'build', 'installed-key'), 'KEY-1\n');
  assert.deepEqual(keyState(root, {}, read), { ok: true, installed: true, note: 'the installed app checks for this Mac' });
});

test('markSecure records a paired phone once; --devices names a phone still on http', () => {
  const dir = secrets();
  redeemPairing({ code: startPairing({ dir }).code, node: 'nPHONE', dir });
  assert.match(deviceLines(listDevices({ dir }))[0], /not seen over https yet$/);
  assert.equal(markSecure('nOTHER', { dir }), false);
  assert.equal(markSecure(undefined, { dir }), false);
  assert.equal(markSecure('nPHONE', { dir }), true);
  assert.equal(markSecure('nPHONE', { dir }), false);
  assert.doesNotMatch(deviceLines(listDevices({ dir }))[0], /https/);
  redeemPairing({ code: startPairing({ dir }).code, node: 'nPHONE', dir });
  assert.match(deviceLines(listDevices({ dir }))[0], /not seen over https yet$/, 'a new pairing starts over');
});

function installTree({ built, keyExit = 0 }) {
  const root = tempDir('yolo-install-');
  for (const d of ['host', 'scripts', 'bin', 'home']) fs.mkdirSync(path.join(root, d));
  fs.copyFileSync(INSTALL, path.join(root, 'host', 'install.sh'));
  fs.writeFileSync(path.join(root, 'host', 'mac-key.mjs'), `if (${keyExit}) { console.error('Mac key: EACCES'); process.exit(${keyExit}); } console.log('KEY-1');\n`);
  fs.writeFileSync(path.join(root, 'scripts', 'gen-xcodeproj.mjs'), '');
  fs.writeFileSync(path.join(root, 'scripts', 'config.mjs'), "console.log('yolo.alice');\n");
  const plist = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${built ? `<key>YoloKey</key><string>${built}</string>` : '<key>x</key><string>y</string>'}</dict></plist>`;
  const tool = (name, body) => fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  tool('mktemp', `f="${root}/tmp-$RANDOM"; : >"$f"; echo "$f"`);
  tool('xcodebuild', `app=build/Build/Products/Debug-iphoneos/Yolo.app; mkdir -p "$app"; echo profile >"$app/embedded.mobileprovision"; cat >"$app/Info.plist" <<'X'\n${plist}\nX`);
  tool('xcrun', `echo "$*" >>"${root}/xcrun.log"\nif [ "$2" = list ]; then echo '{"result":{"devices":[{"identifier":"U1","hardwareProperties":{"platform":"iOS","udid":"U1"},"connectionProperties":{"pairingState":"paired","tunnelState":"connected"}}]}}' >"$5"; fi`);
  const r = spawnSync('bash', [path.join(root, 'host', 'install.sh')], { encoding: 'utf8', env: { ...process.env, PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, HOME: path.join(root, 'home'), LAUNCH: '0', DEVICE: '' } });
  let calls = '';
  try { calls = fs.readFileSync(path.join(root, 'xcrun.log'), 'utf8'); } catch {}
  return { ...r, installed: /install app/.test(calls), key: installedKey(root) };
}

test('install.sh installs only an app that holds this Mac\'s key, and records it', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
  const good = installTree({ built: 'KEY-1' });
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.equal(good.installed, true);
  assert.equal(good.key, 'KEY-1');
  for (const built of ['KEY-0', null]) {
    const r = installTree({ built });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /the built app does not hold this Mac's key; not installed/);
    assert.equal(r.installed, false);
    assert.equal(r.key, null);
  }
  const unread = installTree({ built: 'KEY-1', keyExit: 1 });
  assert.equal(unread.status, 1);
  assert.match(unread.stderr, /Mac key: EACCES/);
  assert.equal(unread.installed, false);
});

test('the key never reaches a command line or the log', () => {
  const dir = secrets();
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(KEY)}); m.macCredentials({ dir: ${JSON.stringify(dir)} });`], { encoding: 'utf8' });
  assert.equal(out, '');
  assert.match(fs.readFileSync(KEY, 'utf8'), /'-key', macKeyPath\(dir\)/);
});
