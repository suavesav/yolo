import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pagePolicy, launcherPolicy, isHostName, strictManifest } from '../host/launcher/model.js';

const swift = (f) => fs.readFileSync(new URL(`../Shell/Shell/${f}`, import.meta.url), 'utf8');
const directive = (policy, name) => policy.split('; ').find((d) => d.split(' ')[0] === name);

test('an app with no hosts loads only from its own origin, no inline script, no eval', () => {
  const p = pagePolicy([]);
  assert.equal(directive(p, 'script-src'), "script-src 'self'");
  assert.equal(directive(p, 'connect-src'), "connect-src 'self'");
  assert.equal(directive(p, 'frame-src'), "frame-src 'none'");
  assert.equal(directive(p, 'img-src'), "img-src 'self' photo: data: blob:");
  for (const d of ['object-src', 'base-uri', 'form-action', 'frame-ancestors']) assert.equal(directive(p, d), `${d} 'none'`);
  assert.doesNotMatch(p, /unsafe-eval|script-src[^;]*unsafe-inline/);
  assert.equal(pagePolicy(), p);
});

test('an app\'s hosts are admitted for connect, img, media and frames, any port, http or https', () => {
  const p = pagePolicy(['B.example.com', 'a.example', 'a.example', 'not a host', 'x', 'evil.com.', "'unsafe-inline'", 'a.example; script-src *']);
  const src = 'https://a.example:* http://a.example:* https://b.example.com:* http://b.example.com:*';
  const ws = 'wss://a.example:* ws://a.example:* wss://b.example.com:* ws://b.example.com:*';
  assert.equal(directive(p, 'connect-src'), `connect-src 'self' ${src} ${ws}`);
  assert.equal(directive(p, 'img-src'), `img-src 'self' photo: data: blob: ${src}`);
  assert.equal(directive(p, 'media-src'), `media-src 'self' data: blob: ${src}`);
  assert.equal(directive(p, 'frame-src'), `frame-src ${src}`);
  assert.equal(directive(p, 'script-src'), "script-src 'self'");
  assert.equal(p.split('; ').length, pagePolicy([]).split('; ').length);
});

const swiftPolicy = (hosts) => {
  const g = swift('Grants.swift');
  const body = g.slice(g.indexOf('nonisolated static func policy(hosts: [String]) -> String {'));
  const list = body.slice(body.indexOf('return ['), body.indexOf('].joined(separator: "; ")'));
  const src = hosts.flatMap((h) => [`https://${h}:*`, `http://${h}:*`]).join(' ');
  const ws = hosts.flatMap((h) => [`wss://${h}:*`, `ws://${h}:*`]).join(' ');
  const out = [];
  for (const line of list.split('\n').map((l) => l.trim()).filter((l) => l.endsWith(','))) {
    let m;
    if ((m = /^"([^"]*)",$/.exec(line))) out.push(m[1]);
    else if ((m = /^plus\("([^"]*)"\),$/.exec(line))) out.push(src ? `${m[1]} ${src}` : m[1]);
    else if ((m = /^plus\("([^"]*)"\) \+ \(ws\.isEmpty \? "" : " " \+ ws\),$/.exec(line))) out.push([src ? `${m[1]} ${src}` : m[1], ws].filter(Boolean).join(' '));
    else if (line === `"frame-src " + (src.isEmpty ? "'none'" : src),`) out.push(`frame-src ${src || "'none'"}`);
    else throw new Error(`unread line in Grants.policy: ${line}`);
  }
  return out.join('; ');
};

test('the shell builds the same policy as the host', () => {
  for (const hosts of [[], ['a.example'], ['a.example', 'b.example.com']]) assert.equal(swiftPolicy(hosts), pagePolicy(hosts), JSON.stringify(hosts));
  const g = swift('Grants.swift');
  assert.match(g, /let ws = hosts\.flatMap \{ \["wss:\/\/\\\(\$0\):\*", "ws:\/\/\\\(\$0\):\*"\] \}\.joined\(separator: " "\)/);
  assert.match(g, /let src = hosts\.flatMap \{ \["https:\/\/\\\(\$0\):\*", "http:\/\/\\\(\$0\):\*"\] \}\.joined\(separator: " "\)/);
});

test('the shell reads a manifest\'s hosts as grantsOf does', () => {
  const g = swift('Grants.swift');
  const pattern = /pattern: "\\\\A(.*)\\\\z"\)/.exec(g)[1].replace(/\\\\/g, '\\');
  const shell = new RegExp(`^${pattern}$`);
  for (const h of ['a.example', 'x-y.example.com', 'a', 'a.', '-a.example', 'a_b.example', 'a.example.', '1.2.3.4', 'a..b']) {
    assert.equal(shell.test(h), isHostName(h), h);
  }
  assert.match(g, /nonisolated static func hosts\(_ data: Data\?\) -> \[String\] \{\s*\n\s*guard let obj = strictObject\(data\), let list = obj\["hosts"\] as\? \[Any\]/);
  assert.match(g, /return Array\(Set\(names\)\)\.sorted\(\)/);
  assert.match(g, /list\.compactMap \{ \(\$0 as\? String\)\?\.lowercased\(\) \}\.filter \{ name in\s*\n\s*hostName\.firstMatch/);
  assert.equal(pagePolicy(['A.Example']), pagePolicy(['a.example']));
  assert.match(g, /guard let data, !data\.starts\(with: \[0xEF, 0xBB, 0xBF\]\), let text = String\(data: data, encoding: \.utf8\)/);
  assert.equal(strictManifest('\uFEFF{"hosts":["a.example"]}'), null);
});

test('yolo://local sends the app policy on every file under a/<dir>/, and none elsewhere', () => {
  const h = swift('YoloSchemeHandler.swift');
  assert.match(h, /guard parts\.count == 3, parts\[0\]\.lowercased\(\) == "a", !parts\[1\]\.isEmpty else \{ return nil \}/);
  assert.match(h, /return Grants\.policy\(hosts: Grants\.hosts\(try\? Data\(contentsOf: manifest\)\)\)/);
  assert.match(h, /if let policy \{ headers\["Content-Security-Policy"\] = policy \}/);
  assert.match(h, /let policy = Self\.appPolicy\(rel, root: root\) \?\? Self\.launcherPolicy\(rel, root: root\)/);
});

test('the shell sends the launcher the same policy as the host', () => {
  const g = swift('Grants.swift');
  const m = /nonisolated static let launcherPolicy = "([^"]*)"\n/.exec(g);
  assert.ok(m, 'Grants.swift has no launcherPolicy');
  assert.equal(m[1], launcherPolicy);
  assert.equal(directive(launcherPolicy, 'script-src'), "script-src 'self'");
  for (const d of ['object-src', 'base-uri', 'frame-ancestors']) assert.equal(directive(launcherPolicy, d), `${d} 'none'`);
  assert.doesNotMatch(launcherPolicy, /unsafe|default-src|connect-src|img-src/);
});

test('yolo://local sends the launcher policy on the launcher page only, and only with its script file', () => {
  const h = swift('YoloSchemeHandler.swift');
  const body = h.slice(h.indexOf('private static func launcherPolicy(_ rel: String, root: URL) -> String? {'));
  const fn = body.slice(0, body.indexOf('\n    }\n'));
  assert.match(fn, /guard rel\.lowercased\(\) == "index\.html",\s*\n\s*FileManager\.default\.fileExists\(atPath: root\.appendingPathComponent\("launcher\/launcher\.js"\)\.path\) else \{ return nil \}/);
  assert.match(fn, /return Grants\.launcherPolicy$/m);
  assert.ok(h.indexOf('let policy = Self.appPolicy(rel, root: root)') < h.indexOf('try? Data(contentsOf: file)'));
});
