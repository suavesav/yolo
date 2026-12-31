import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALPHABET, normalizeCode } from '../host/devices.mjs';
import { pairView, PAIR_FIRST } from '../host/launcher/model.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const SOURCE = path.join(ROOT, 'Shell', 'Shell', 'PairCode.swift');

test('the shell\'s boxes take the alphabet and the length of the host\'s codes', () => {
  const swift = read('Shell', 'Shell', 'PairCode.swift');
  assert.equal(/static let alphabet = "([^"]+)"/.exec(swift)[1], ALPHABET);
  const length = Number(/static let length = (\d+)/.exec(swift)[1]);
  const code = /const CODE_LEN = (\d+);/.exec(read('host', 'devices.mjs'));
  assert.equal(length, Number(code[1]));
  assert.equal(Number(/static let group = (\d+)/.exec(swift)[1]) * 2, length);
  assert.deepEqual(swift.split('\n').filter((l) => l.startsWith('import ')), ['import Foundation']);
});

const swiftc = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
test('PairCode keeps eight characters of the alphabet from what is typed or pasted', { skip: swiftc.status !== 0 && 'no swiftc on this machine' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-paircode-'));
  try {
    const main = path.join(dir, 'main.swift');
    fs.writeFileSync(main, `import Foundation
for s in ["abcd-efgh", "ABCD EFGH", " abcd\\tefgh\\n", "ab-cd", "a0b1cOdIeLf", "ABCDEFGHJKMN", "!@#\\u{2014}é", "", "Code: abcd-efgh on the Mac", "pair with wxyz 2345.", "xabcd-efghx"] {
    print("n", PairCode.normalize(s))
}
var c = PairCode()
func step(_ what: String, _ changed: Bool) { print(what, changed, c.text.isEmpty ? "-" : c.text, c.isComplete) }
step("type a", c.insert("a"))
step("type dash", c.insert("-"))
step("type 0", c.insert("0"))
step("type bc", c.insert("bc"))
step("delete", c.deleteBackward())
step("paste whole", c.insert("wxyz-2345"))
step("type more", c.insert("a"))
step("delete", c.deleteBackward())
step("paste short", c.insert("q q"))
step("paste long", c.insert("abcdefghjkmn"))
c.clear()
step("clear", true)
step("delete empty", c.deleteBackward())
step("paste part", c.insert("abc"))
step("paste over the end", c.insert("defghjk"))
`);
    const bin = path.join(dir, 'check');
    const built = spawnSync('swiftc', ['-module-cache-path', path.join(dir, 'cache'), SOURCE, main, '-o', bin], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
    const ran = spawnSync(bin, [], { encoding: 'utf8' });
    assert.deepEqual(ran.stdout.trim().split('\n'), [
      'n ABCDEFGH',
      'n ABCDEFGH',
      'n ABCDEFGH',
      'n ABCD',
      'n ABCDEF',
      'n ABCDEFGH',
      'n ',
      'n ',
      'n ABCDEFGH',
      'n WXYZ2345',
      'n XABCDEFG',
      'type a true A false',
      'type dash false A false',
      'type 0 false A false',
      'type bc true ABC false',
      'delete true AB false',
      'paste whole true WXYZ2345 true',
      'type more false WXYZ2345 true',
      'delete true WXYZ234 false',
      'paste short true WXYZ234Q true',
      'paste long true ABCDEFGH true',
      'clear true - false',
      'delete empty false - false',
      'paste part true ABC false',
      'paste over the end true ABCDEFGH true',
    ]);
    for (const s of ['ABCDEFGH', 'WXYZ2345']) assert.equal(normalizeCode(s), s);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pairView: the row for a shell that reports pairing, the home entry while unpaired', () => {
  assert.deepEqual(pairView(null), { row: false, home: false, value: '', blocked: false });
  assert.deepEqual(pairView({ server: 'http://mac:4790/' }), { row: false, home: false, value: '', blocked: false });
  assert.deepEqual(pairView({ paired: true }), { row: true, home: false, value: 'Paired', blocked: false });
  assert.deepEqual(pairView({ paired: false }), { row: true, home: true, value: '', blocked: false });
  assert.deepEqual(pairView({ paired: false, needsPair: false }), { row: true, home: true, value: '', blocked: false });
  assert.deepEqual(pairView({ paired: false, needsPair: true }), { row: true, home: true, value: '', blocked: true });
  assert.equal(pairView({ paired: true, needsPair: true }).blocked, false);
  assert.equal(PAIR_FIRST, 'Pair this phone first');
});

test('the launcher has one entry over the grid, and a refused post opens the sheet before any token prompt', () => {
  const page = read('host', 'launcher', 'index.html');
  const home = page.slice(page.indexOf('<section id="home">'), page.indexOf('</section>'));
  assert.match(home, /<button id="pairhome" class="banner go" type="button" hidden><span>Pair this phone<\/span><span class="v" aria-hidden="true">›<\/span><\/button>\n<div id="grid"/);
  const js = read('host', 'launcher', 'launcher.js');
  assert.match(js, /\$\('pairhome'\)\.onclick = askPair;/);
  assert.match(js, /const v = pairView\(s\);\n\s+if \(!v\.row\) return v;/);
  assert.match(js, /entry\.hidden = !v\.home;/);
  const blocked = js.indexOf('if (!t && (await paintPair()).blocked) {');
  assert.ok(blocked > 0);
  assert.match(js.slice(blocked, blocked + 120), /askPair\(\);\n\s+throw new Error\(PAIR_FIRST\);/);
  assert.ok(blocked < js.indexOf("window.prompt('Host token')"));
  assert.match(js, /'visibilitychange', \(\) => \{[^}]*\}[^}]*paintPair\(\)/);
  const css = read('host', 'launcher', 'launcher.css');
  assert.match(css, /\.banner\.go\{[^}]*min-height:48px[^}]*color:var\(--on\)/);
});

test('the pairing sheet hands the code to LocalApps.pair alone, and the phone keeps the token in the Keychain', () => {
  const sheet = read('Shell', 'Shell', 'PairViewController.swift');
  for (const l of sheet.split('\n').filter((x) => !x.trim().startsWith('//'))) {
    assert.doesNotMatch(l, /evaluateJavaScript|WKWebView|webView|UserDefaults|UIPasteboard\.general\.(string|setValue|items)|ShellLog|print\(/, l.trim());
  }
  assert.match(sheet, /guard presentingViewController != nil else \{ return onRefused\(why\) \}/);
  assert.match(read('Shell', 'Shell', 'ShellViewController.swift'), /onRefused: \{ \[weak self\] why in self\?\.showAlert\(why\) \}/);
  assert.match(sheet, /guard !busy, !settled else \{ return false \}/);
  assert.match(sheet, /let entered = code\.text\n[^]*?await LocalApps\.shared\.pair\(code: entered, server: server\)/);
  assert.match(sheet, /field\.accessibilityLabel = Self\.fieldLabel/);
  assert.match(sheet, /row\.accessibilityElementsHidden = true/);
  assert.match(sheet, /field\.textContentType = \.oneTimeCode/);
  assert.match(sheet, /field\.autocorrectionType = \.no/);

  const token = read('Shell', 'Shell', 'DeviceToken.swift');
  const slot = read('Shell', 'Shell', 'KeychainSlot.swift');
  const test = slot.slice(slot.indexOf('#if YOLO_UITEST'), slot.indexOf('#else'));
  const phone = slot.slice(slot.indexOf('#else'), slot.indexOf('#endif'));
  assert.match(test, /private static var held/);
  assert.doesNotMatch(phone, /\bheld\b/);
  assert.match(phone, /SecItemAdd/);
  assert.match(phone, /func removeAll\(\) \{ SecItemDelete\(all as CFDictionary\)/);
  assert.match(token, /guard !defaults\.bool\(forKey: installedKey\) else \{ return \}\n\s+defaults\.set\(true, forKey: installedKey\)\n\s+if !synced \{ removeAll\(\) \}/);
  const launch = read('Shell', 'Shell', 'AppDelegate.swift');
  assert.match(launch, /DeviceToken\.forgetOnFreshInstall\(synced: UserDefaults\.standard\.string\(forKey: LocalApps\.lastSyncKey\) != nil\)/);
  assert.ok(launch.indexOf('UITestLaunch.resetSavedData()') < launch.indexOf('DeviceToken.forgetOnFreshInstall'));
});

test('a new install drops stored tokens once; an install that has synced keeps them', { skip: swiftc.status !== 0 && 'no swiftc on this machine' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-devicetoken-'));
  try {
    const main = path.join(dir, 'main.swift');
    fs.writeFileSync(main, `import Foundation
struct BridgeError: Error { init(_ message: String) {} }
enum Settings { static func port(_ u: URL) -> Int { u.port ?? 443 } }
let a = URL(string: "http://mac-a:4790/")!
let b = URL(string: "http://mac-b:4790/")!
func fresh(_ name: String) -> UserDefaults {
    let d = UserDefaults(suiteName: name)!
    d.removePersistentDomain(forName: name)
    return d
}
func held() -> String { [a, b].map { DeviceToken.get($0) ?? "-" }.joined(separator: " ") }
let suite = "yolo.test.\\(UUID().uuidString)"

// A reinstall: the Keychain has tokens, UserDefaults has nothing.
var d = fresh(suite)
DeviceToken.set("one", for: a); DeviceToken.set("two", for: b)
DeviceToken.forgetOnFreshInstall(synced: false, defaults: d)
print("reinstall", held(), d.bool(forKey: "installed"))
// Paired since: the next launch keeps the token, synced or not.
DeviceToken.set("three", for: a)
DeviceToken.forgetOnFreshInstall(synced: false, defaults: d)
print("next launch", held())

// An install from before the flag, which has synced: kept, and the flag is set.
d = fresh(suite)
DeviceToken.set("one", for: a); DeviceToken.set("two", for: b)
DeviceToken.forgetOnFreshInstall(synced: true, defaults: d)
print("upgrade", held(), d.bool(forKey: "installed"))
d.removePersistentDomain(forName: suite)
`);
    const bin = path.join(dir, 'check');
    const built = spawnSync('swiftc', ['-D', 'YOLO_UITEST', '-module-cache-path', path.join(dir, 'cache'), ...['DeviceToken.swift', 'KeychainSlot.swift', 'MergeKey.swift'].map((f) => path.join(ROOT, 'Shell', 'Shell', f)), main, '-o', bin], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
    const ran = spawnSync(bin, [], { encoding: 'utf8' });
    assert.deepEqual(ran.stdout.trim().split('\n'), [
      'reinstall - - true',
      'next launch three -',
      'upgrade one two true',
    ]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the sheet pins its content to both margins and sizes the row from that width', () => {
  const sheet = read('Shell', 'Shell', 'PairViewController.swift');
  assert.match(sheet, /column\.leadingAnchor\.constraint\(equalTo: safe\.leadingAnchor, constant: Self\.margin\)/);
  assert.match(sheet, /column\.trailingAnchor\.constraint\(equalTo: safe\.trailingAnchor, constant: -Self\.margin\)/);
  assert.doesNotMatch(sheet, /\.priority = /, 'no optional constraint decides a width');
  assert.match(sheet, /let width = min\(holder\.bounds\.width, Self\.rowMax\)/);
  assert.match(sheet, /static let title = "Pair this phone"/);
  assert.match(sheet, /static let hint = "Code from your Mac"/);
  assert.doesNotMatch(sheet, /setup --pair shows|Settings\.origin/, 'no command name and no scheme on the sheet');
  assert.doesNotMatch(sheet, /preferredFont|adjustsFontForContentSizeCategory/, 'fixed sizes: text size settings do not move the row');
});
