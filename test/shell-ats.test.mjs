import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defaultServer, defaultServerHost, infoPlist } from '../scripts/infoplist.mjs';
import { configPath } from '../scripts/config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plistFile = path.join(root, 'Shell', 'Info.plist');
const configured = fs.existsSync(configPath(root));
const generated = fs.existsSync(plistFile);

const tmps = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });

const fakeRoot = (conf) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-ats-'));
  tmps.push(d);
  fs.writeFileSync(configPath(d), JSON.stringify(conf));
  return d;
};
const conf = (server) => ({ server, team: 'ABCDE12345', bundleId: 'yolo.test' });

const parsePlist = (text) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-plist-'));
  tmps.push(d);
  const f = path.join(d, 'Info.plist');
  fs.writeFileSync(f, text);
  return JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', f], { encoding: 'utf8' }));
};

test('ATS exception names the server host alone, and YoloServer carries the URL', () => {
  const plist = parsePlist(infoPlist('https://2019-mbp.tail1234.ts.net:4790/', 'BPUBLIC+/='));
  assert.equal(plist.YoloServer, 'https://2019-mbp.tail1234.ts.net:4790/');
  assert.equal(plist.YoloKey, 'BPUBLIC+/=');
  assert.ok(!('YoloKey' in parsePlist(infoPlist('https://2019-mbp.tail1234.ts.net:4790/'))), 'no key, no entry');
  const ats = plist.NSAppTransportSecurity;
  assert.deepEqual(Object.keys(ats), ['NSExceptionDomains']);
  assert.deepEqual(Object.keys(ats.NSExceptionDomains), ['2019-mbp.tail1234.ts.net']);
  assert.deepEqual(ats.NSExceptionDomains['2019-mbp.tail1234.ts.net'], { NSExceptionAllowsInsecureHTTPLoads: true });
});

test('Info.plist is what the generator writes from this checkout\'s config', { skip: !configured && 'no yolo.config.json here' }, () => {
  assert.ok(generated, 'yolo.config.json exists but Shell/Info.plist does not: run npm run xcodeproj');
  const plist = parsePlist(fs.readFileSync(plistFile, 'utf8'));
  assert.equal(fs.readFileSync(plistFile, 'utf8'), infoPlist(defaultServer(root), plist.YoloKey));
  assert.deepEqual(Object.keys(plist.NSAppTransportSecurity.NSExceptionDomains), [defaultServerHost(root)]);
});

test('a leading digit in a label is a DNS name', () => {
  const r = fakeRoot(conf('http://2019-mbp.tail1234.ts.net:4790/'));
  assert.equal(defaultServerHost(r), '2019-mbp.tail1234.ts.net');
});

test('an address is refused', () => {
  for (const url of ['http://192.168.1.5:4790/', 'http://[fd7a::1]:4790/']) {
    assert.throws(() => defaultServerHost(fakeRoot(conf(url))), /must be a DNS name/);
  }
});

test('a server with userinfo is refused: it would read as the Mac in the switch alert', () => {
  assert.throws(() => defaultServerHost(fakeRoot(conf('http://mac.ts.net@evil.example/'))), /userinfo/);
});

test('the plist escapes what XML would read as markup', () => {
  assert.ok(infoPlist('http://a-b.ts.net:4790/').includes('<string>http://a-b.ts.net:4790/</string>'));
  assert.doesNotThrow(() => parsePlist(infoPlist('http://a-b.ts.net:4790/')));
});
