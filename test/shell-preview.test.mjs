import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { READY_STATES } from '../host/launcher/model.js';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const shell = () => read('Shell/Shell/ShellViewController.swift');

function body(src, name) {
  const start = src.indexOf(`func ${name}`);
  assert.ok(start >= 0, `func ${name}`);
  const indent = /\n( *)[^\n]*$/.exec(src.slice(0, start))[1];
  const end = src.indexOf(`\n${indent}}\n`, start);
  return src.slice(start, end);
}

test('the pill matches the preview path and takes its ids from the response at commit', () => {
  const src = shell();
  assert.ok(src.includes('NSRegularExpression(pattern: "^/preview/([a-z0-9-]+)/a/([a-z0-9-]+)/")'));
  const commit = body(src, 'webView(_ webView: WKWebView, didCommit navigation');
  assert.doesNotMatch(src, /fromLauncher/);
  const tapped = commit.indexOf('let tapped = navigation.flatMap');
  const record = commit.indexOf('Self.didCommit(webView, openedPreview: opened != nil, handOff: handOff, cardAt: cardAt)');
  assert.ok(tapped >= 0 && record > tapped);
  assert.match(commit, /tapped == target \|\| fromLog == target \|\| preview == target/);
  assert.match(src, /if action\.navigationType == \.linkActivated, action\.sourceFrame\.isMainFrame,\s*\n\s*Self\.isLauncherView\(webView\), let url = action\.request\.url,\s*\n\s*let target = Self\.previewTarget\(url\) \{\s*\n\s*launcherTap = target\s*\n\s*\} else \{\s*\n\s*launcherTap = nil/);
  assert.match(body(src, 'webView(_ webView: WKWebView, didStartProvisionalNavigation'), /if let target = launcherTap, let navigation \{\s*\n\s*launcherOpening = \(target, navigation\)/);
  assert.match(commit, /if webView\.url\?\.scheme\?\.lowercased\(\) != "about" \{ failedURL = nil \}/);
  assert.match(src, /let wasPreview = Self\.previewTarget\(url\) != nil\s[\s\S]*?failedURL = wasPreview \? Self\.home : url/);
  assert.match(commit, /var opened: PreviewTarget\?/);
  assert.match(commit, /setPreview\(opened\)/);
  assert.match(src, /if navigationResponse\.isForMainFrame \{ responseURL = navigationResponse\.response\.url \}/);
  assert.match(body(src, 'previewTarget'), /guard isBridgeOrigin\(url\) else \{ return nil \}/);
});

test('Merge and Change read the stored preview, never the web view URL', () => {
  const src = shell();
  for (const name of ['mergePreview', 'changePreview']) {
    const fn = body(src, name);
    assert.match(fn, /let target = preview/, name);
    assert.doesNotMatch(fn, /webView\.url|\.url\b/, name);
  }
  const merge = body(src, 'mergePreview');
  assert.match(merge, /guard !merging, let target = preview/);
  assert.match(merge, /try await MergeApproval\.merge\(target\.build\)/);
  assert.match(merge, /showAlert\(/);
  assert.match(body(src, 'changePreview'), /openLog\(app: target\.app, build: target\.build\)/);
  assert.match(body(src, 'loadHome'), /setPreview\(nil\)/);
  assert.match(body(src, 'showError(message: String, url: URL'), /setPreview\(nil\)/);
});

test('the pill has the two buttons and is one accessibility group', () => {
  const pill = read('Shell/Shell/PreviewPill.swift');
  assert.ok(pill.includes('Self.button("Change", color: Appearance.ink)'));
  assert.ok(pill.includes('Self.button("Merge", color: Appearance.on)'));
  assert.ok(pill.includes('backgroundColor = Appearance.tile'));
  assert.ok(pill.includes('accessibilityElements = ready ? [change, merge] : [change]'));
  assert.ok(pill.includes('greaterThanOrEqualToConstant: 44'));
  assert.doesNotMatch(pill, /—/);
});

test('the pill shows Merge only while the host says the build is ready', () => {
  const pill = read('Shell/Shell/PreviewPill.swift');
  assert.match(pill, /accessibilityElements = \[change\]\n\s*merge\.isHidden = true/);
  assert.match(body(pill, 'setReady'), /merge\.isHidden = !ready/);
  const src = shell();
  const set = body(src, 'setPreview');
  assert.match(set, /if preview != target \{ pill\.setReady\(false\) \}/);
  assert.match(set, /readyCheck\?\.cancel\(\)/);
  assert.match(set, /HostAPI\.list\("api\/builds"\)/);
  assert.match(set, /self\.preview == target else \{ return \}/);
  const states = [...body(src, 'canMerge').matchAll(/state == "([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(states, READY_STATES);
});

test('no bridge reaches Merge; shell.attachScreen is the launcher\'s only', () => {
  const dispatcher = read('Shell/Shell/BridgeDispatcher.swift');
  assert.match(dispatcher, /method == "shell\.attachScreen", !launcher/);
  assert.match(dispatcher, /let launcher = caller\.launcher/);
  assert.match(read('Shell/Shell/Grants.swift'), /launcher: ShellViewController\.isLauncherView\(webView\)/);
  const bridges = fs.readdirSync(new URL('../Shell/Shell/bridges/', import.meta.url))
    .map((f) => read(`Shell/Shell/bridges/${f}`)).join('\n');
  assert.doesNotMatch(bridges, /mergePreview|\/merge/);
  assert.deepEqual([...bridges.matchAll(/HostAPI\.post\(("[^"]*")/g)].map((m) => m[1]), ['"api/attach"']);
  const host = read('Shell/Shell/HostAPI.swift');
  assert.doesNotMatch(host, /"Origin"/);
  assert.match(host, /forHTTPHeaderField: "X-Yolo-Build"/);
});

test('the docs list shell.attachScreen and the shell files', () => {
  const bridges = read('docs/BRIDGES.md');
  assert.ok(bridges.includes('| `shell.attachScreen` |'));
  const host = read('docs/HOST.md');
  for (const f of ['HostAPI.swift', 'PreviewPill.swift']) assert.match(host, new RegExp(`^  ${f.replace('.', '\\.')} `, 'm'), f);
});
