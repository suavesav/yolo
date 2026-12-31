import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APPROVAL_PREFIX } from '../host/approvals.mjs';
import { UNLOCK_PREFIX } from '../host/unlocks.mjs';

const at = (f) => new URL(`../${f}`, import.meta.url);
const read = (f) => fs.readFileSync(at(f), 'utf8');
const swift = (f) => read(`Shell/Shell/${f}`);

function body(src, name) {
  const start = src.indexOf(`func ${name}`);
  assert.ok(start >= 0, `func ${name}`);
  const indent = /\n( *)[^\n]*$/.exec(src.slice(0, start))[1];
  return src.slice(start, src.indexOf(`\n${indent}}\n`, start));
}

test('only the launcher can ask for a merge or an unlock', () => {
  const dispatcher = swift('BridgeDispatcher.swift');
  const known = dispatcher.indexOf('guard let known = methods[method]');
  for (const m of ['shell.approveMerge', 'shell.unlockYolo']) {
    assert.ok(swift('bridges/ShellBridge.swift').includes(`r["${m}"]`), m);
    const guard = dispatcher.indexOf(`if method == "${m}", !launcher {\n            return (nil, "not the launcher")\n        }`);
    assert.ok(guard > 0 && guard < known, `${m} answers another page`);
  }
});

test('the phone signs only a text that says what it is for, and the two are different', () => {
  const prefixes = [];
  for (const [file, type] of [['EditUnlock.swift', 'UnlockRequest'], ['MergeApproval.swift', 'MergeRequest']]) {
    const src = swift(file);
    prefixes.push(JSON.parse(/static let prefix = (".*")/.exec(src)[1]));
    assert.match(body(src, 'read('), /guard text\.hasPrefix\(prefix\),/, file);
    assert.match(body(src, 'read('), /read\.nonce == nonce/, file);
    const checked = src.indexOf(`${type}.read(text,`);
    assert.ok(checked > 0 && /\belse \{\s*throw BridgeError\("bad reply"\)/.test(src.slice(checked, checked + 200)), `${file}: a text it does not know is signed`);
  }
  assert.deepEqual(prefixes, [UNLOCK_PREFIX, APPROVAL_PREFIX], 'the host sends another text');
  assert.notEqual(prefixes[0], prefixes[1]);
  assert.match(body(swift('EditUnlock.swift'), 'ask('), /let \(text, nonce, seconds\) = try await issue\(\)\n\s*let signature = try await MergeKey\.sign\(text,/);
});

test('the key signs only after Face ID, and not for a face added later', () => {
  const [, phone] = swift('MergeKey.swift').split('\n    #else\n');
  assert.match(body(phone, 'access('), /SecAccessControlCreateWithFlags\(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,\s*\[\.privateKeyUsage, \.biometryCurrentSet\], nil\)/);
  assert.match(body(phone, 'make('), /let access = access\(\),\s*let key = try\? SecureEnclave\.P256\.Signing\.PrivateKey\(accessControl: access\)/);
  assert.match(body(phone, 'sign('), /evaluateAccessControl\(access, operation: \.useKeySign/);
});

test('leaving Yolo locks the box: the shell says so when it enters the background, and the launcher listens', () => {
  const shell = swift('ShellViewController.swift');
  assert.match(shell, /selector: #selector\(didEnterBackground\),\s*\n\s*name: UIApplication\.didEnterBackgroundNotification/);
  assert.match(body(shell, 'didEnterBackground'), /\{\s*for page in \[webView, logController\?\.webView\] where Self\.isLauncherView\(page\) \{\s*page\?\.evaluateJavaScript\("window\.dispatchEvent\(new CustomEvent\('yolo:left'\)\)"/);
  assert.match(body(shell, 'isLauncherView('), /guard let webView else \{ return false \}\s*return launcherViews\.contains\(webView\)$/);
  assert.ok(read('host/launcher/launcher.js').includes("window.addEventListener('yolo:left', relock);"));
});

test('the lock is on, and nothing in the host turns it off', () => {
  const files = fs.readdirSync(at('host/')).filter((f) => f.endsWith('.mjs'));
  const uses = files.flatMap((f) => (read(`host/${f}`).match(/[^\n]*editLock[^\n]*/g) || []).map((line) => [f, line]));
  assert.ok(uses.every(([f]) => f === 'serve.mjs'), JSON.stringify(uses.map(([f]) => f)));
  const serve = read('host/serve.mjs');
  assert.match(serve, /export function createServer\(\{[^\n]*, editLock = true,/);
  assert.doesNotMatch(serve, /editLock\s*:|editLock\s*=(?! true,)|\.editLock/);
  assert.match(serve, /const server = createServer\(\{ appsDir: DEFAULT_APPS,/);
  for (const line of [
    'const locks = (repo) => editLock && repo !== liveApps();',
    'const needsUnlock = ({ app = null, build = null }) => editLock && (!app || locks(build ? repoOf(build) : newAppRepo()) || (!build && namesYolo(app)));',
  ]) assert.ok(serve.includes(`\n  ${line}\n`), `what decides is not: ${line}`);
  const decides = serve.split('\n').filter((line) => /\b(locks|needsUnlock|withUnlock)\(/.test(line));
  assert.ok(decides.length > 5);
  assert.deepEqual(decides.filter((line) => line.includes('process.env')), []);
  assert.doesNotMatch(read('host/unlocks.mjs'), /process\.env/);
});

test('a page puts nothing over a sheet that asks for Face ID', () => {
  const shell = swift('ShellViewController.swift');
  assert.match(shell, /private static var isSigning: Bool \{\s*\n\s*var next = shared\?\.presentedViewController\s*\n\s*while let shown = next, !\(shown is SignSheet\) \{ next = shown\.presentedViewController \}\s*\n\s*return next != nil/);
  assert.match(shell, /static func freeHost\(\) -> UIViewController\? \{\s*\n\s*guard !PermissionGate\.isAsking, !isSigning else \{ return nil \}/);
  assert.match(shell, /func presentPanel\(_ alert: UIAlertController\) -> Bool \{\s*\n\s*!PermissionGate\.isAsking && !Self\.isSigning && presentOnTop\(alert\)/);
  for (const f of ['ApproveViewController.swift', 'EditUnlock.swift']) assert.match(swift(f), /final class \w+: SignSheet \{/, f);
});

test('what was signed is handed over even when the sheet does not close', () => {
  const sheet = swift('SignSheet.swift');
  assert.match(body(sheet, 'approve('), /outcome = \.success\(try await sign\(\)\)\n\s*leave\(\)/);
  const leave = body(sheet, 'leave(');
  assert.match(leave, /presentingViewController\?\.dismiss\(animated: true\)/, 'a dismiss of its own closes only what is on top of it');
  assert.match(leave, /Task\.sleep\(for: \.seconds\(2\)\)[^]*close\.isEnabled = true[^]*finish\(outcome\)/);
  assert.match(body(sheet, 'finish('), /let report = done\n\s*done = nil\n\s*report\?\(result\)/, 'it can be handed over twice');
});
