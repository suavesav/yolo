import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pollEvery } from '../host/launcher/model.js';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const shell = read('Shell/Shell/ShellViewController.swift');
const launcher = read('host/launcher/launcher.js');

function body(src, name) {
  const start = src.indexOf(`func ${name}`);
  assert.ok(start >= 0, `func ${name}`);
  const indent = /\n( *)[^\n]*$/.exec(src.slice(0, start))[1];
  return src.slice(start, src.indexOf(`\n${indent}}\n`, start));
}

test('the swipe home syncs; the log page syncs for itself, after its first history', () => {
  assert.match(body(shell, 'edgeSwipe'), /loadHome\(\)[^}]*syncAfresh\(\)/);
  assert.doesNotMatch(body(shell, 'openLog(app: String'), /\.sync/);
  assert.match(launcher, /let syncDue = overApp;/);
  assert.match(launcher, /\} else if \(syncDue\) \{[^}]*pull\(\)/);
});

test('a sync after a merge reads its manifest after the call, and a failed one is owed', () => {
  assert.match(body(read('Shell/Shell/LocalApps.swift'), 'syncAfresh'), /if let p = pending \{ _ = try\? await p\.task\.value \}/);
  assert.match(read('Shell/Shell/bridges/ShellBridge.swift'), /syncAfresh\(event: false\)/);
  assert.match(body(shell, 'mergePreview'), /syncAfresh\(event: false\)/);
  assert.match(launcher, /catch \(e\) \{ syncDue = true; why = syncProblem\(e\.message\); \}/);
  assert.match(launcher, /await mergeBuild\(rec\.id\);\n\s*await pull\(\);\n\s*if \(syncError\) \{ await load\(\); return; \}\n\s*await keepDraft\(\);\n\s*if \(unsaved\.size > 0 \|\| postingAt !== null\) \{ reloadDue = true; await load\(\); return; \}\n\s*location\.reload\(\);/, 'a reload would drop what the sync said, or text that is not saved');
});

test('a sync that ends while the launcher is still loading does not reload the app it replaces', () => {
  assert.match(body(shell, 'didSync'), /if Self\.isLauncherView\(webView\) \{ reloadLauncher\(\) \} else \{ load\(url\) \}/);
});

test('a launcher holding a draft puts the reload off', () => {
  assert.match(body(shell, 'reloadLauncher'), /'yolo:synced', \{ cancelable: true \}/);
  assert.match(body(shell, 'reloadLauncher'), /go as\? Bool != false/);
  assert.ok(launcher.includes("window.addEventListener('yolo:synced', (ev) => { if (drafting()) { ev.preventDefault(); reloadDue = true; } });"));
});

test('an app\'s files are the copy\'s when its load started, recorded at commit', () => {
  assert.match(body(shell, 'webView(_ webView: WKWebView, didStartProvisionalNavigation'), /filesAtStart = LocalApps\.shared\.files/);
  const commit = body(shell, 'webView(_ webView: WKWebView, didCommit navigation');
  assert.match(commit, /LocalApps\.hashes\(of: \$0, in: filesAtStart\)/);
  assert.match(commit, /Grants\.app\(of: webView\)/);
  assert.ok(commit.indexOf('Self.didCommit(webView') < commit.indexOf('loadedApp ='));
});

test('the log hears of every sync that changed files and every page that replaces the app', () => {
  assert.match(body(shell, 'didSync'), /^func didSync[^\n]*\n\s*tellLog\(\)/);
  assert.match(body(shell, 'webView(_ webView: WKWebView, didCommit navigation'), /tellLog\(\)/);
  assert.ok(shell.includes("new CustomEvent('yolo:app')"));
  assert.ok(launcher.includes("window.addEventListener('yolo:app', paintReload)"));
});

test('the Reload button starts hidden, and closes the log before it reloads', () => {
  assert.match(read('host/launcher/index.html'), /<button id="appreload"[^>]* hidden>Reload<\/button>/);
  assert.match(body(shell, 'reloadApp'), /guard closeLog\(\) else \{ return false \}[^]*reload\(\)/);
});

test('shell.appChanged and shell.reloadApp are the launcher\'s only, and in the docs', () => {
  assert.match(read('Shell/Shell/BridgeDispatcher.swift'), /method == "shell\.appChanged" \|\| method == "shell\.reloadApp", !launcher/);
  const bridge = read('Shell/Shell/bridges/ShellBridge.swift');
  const bridges = read('docs/BRIDGES.md');
  for (const m of ['shell.appChanged', 'shell.reloadApp']) {
    assert.ok(bridge.includes(`r["${m}"]`), m);
    assert.ok(bridges.includes(`| \`${m}\` |`), m);
  }
});

test('pollEvery: a log over an app always asks again, the launcher only while something is open', () => {
  const none = { items: [] };
  const done = [{ id: 'a', state: 'merged' }, { id: 'b', state: 'failed' }];
  assert.equal(pollEvery(done, none), 0);
  assert.equal(pollEvery([{ id: 'c', state: 'pending', by: 'laptop' }], none), 0);
  assert.equal(pollEvery([], none, { overApp: true }), 3);
  assert.equal(pollEvery(done, none, { overApp: true }), 3);
  assert.equal(pollEvery(done, none, { syncDue: true }), 3);
  assert.equal(pollEvery(done, { items: [{}] }), 3);
  assert.equal(pollEvery([{ id: 'd', state: 'asking' }], none), 3);
  assert.equal(pollEvery([{ id: 'e', state: 'building' }], none, { overApp: true }), 1);
  assert.equal(pollEvery([{ id: 'f', state: 'pending', by: 'laptop', merging: true }], none), 1);
});
