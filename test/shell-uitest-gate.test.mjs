import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate, UI_CONDITION } from '../scripts/gen-xcodeproj.mjs';
import { validateConfig } from '../scripts/config.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHELL = path.join(ROOT, 'Shell', 'Shell');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const swiftFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? swiftFiles(p) : e.name.endsWith('.swift') ? [p] : [];
});

function phoneLines(text) {
  const out = [];
  const stack = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('#if ')) { stack.push(t === `#if ${UI_CONDITION}`); continue; }
    if (t === '#else' || t.startsWith('#elseif')) { if (stack.length) stack[stack.length - 1] = false; continue; }
    if (t === '#endif') { stack.pop(); continue; }
    if (!stack.includes(true)) out.push(line);
  }
  return out;
}

test('the phone build of the shell reads no UI test launch argument', () => {
  const own = read('Shell', 'Shell', 'UITestLaunch.swift');
  assert.deepEqual(phoneLines(own).filter((l) => l.trim()), [], `UITestLaunch.swift has code outside #if ${UI_CONDITION}`);
  for (const f of swiftFiles(SHELL)) {
    for (const l of phoneLines(fs.readFileSync(f, 'utf8'))) {
      assert.doesNotMatch(l, /UITestLaunch|yoloUITest/, `${path.relative(ROOT, f)} names the UI test launch outside #if ${UI_CONDITION}: ${l.trim()}`);
    }
  }
});

test('phoneLines keeps the #else side of a test block, and a DEBUG block whole', () => {
  const lines = phoneLines(`a\n#if ${UI_CONDITION}\nb\n#else\nc\n#endif\nd\n#if DEBUG\ne\n#endif`);
  assert.deepEqual(lines, ['a', 'c', 'd', 'e']);
});

test('the phone build of the shell has no logging', () => {
  const own = read('Shell', 'Shell', 'ShellLog.swift');
  assert.deepEqual(phoneLines(own).filter((l) => l.trim()), [], `ShellLog.swift has code outside #if ${UI_CONDITION}`);
  for (const f of swiftFiles(SHELL)) {
    for (const l of phoneLines(fs.readFileSync(f, 'utf8'))) {
      assert.doesNotMatch(l, /ShellLog|LoggedBridge|ConsoleLog|\bLogger\b|\bOSLog\b|\bos_log\b|\bos_signpost\b|\bNSLog\(|\b(debugP|p)rint\(|\bdump\(|standardError|\bstderr\b|^\s*import (os|OSLog)\b/, `${path.relative(ROOT, f)} logs outside #if ${UI_CONDITION}: ${l.trim()}`);
    }
  }
});

test('the shell log is handed no token, bridge argument, reply or query', () => {
  const secret = /token|bearer|params|body|reply|value|\bcode\b|absoluteString|query|arguments|password|answer\.0/i;
  let calls = 0;
  for (const f of swiftFiles(SHELL)) {
    if (path.basename(f) === 'ShellLog.swift') continue;
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!l.includes('ShellLog.')) continue;
      calls++;
      assert.doesNotMatch(l, secret, `${path.relative(ROOT, f)}: ${l.trim()}`);
      assert.match(l.trim(), /^(if [\w .!=]+ \{ )?ShellLog\.\w+\((\w+: |"\w+"|\w+|\d+|, )*\)( \})?$/, `${path.relative(ROOT, f)}: ${l.trim()}`);
    }
  }
  assert.ok(calls >= 8, `only ${calls} logging calls found; the pattern no longer matches them`);

  const lines = read('Shell', 'Shell', 'ShellLog.swift').split('\n');
  const code = lines.filter((l) => !l.trim().startsWith('//'));
  const writes = () => code.filter((l) => /\bwrite\(/.test(l) && !/func write\(/.test(l));
  const emits = code.filter((l) => /\blogger\.\w+\(/.test(l)).map((l) => l.trim());
  assert.deepEqual(emits, ['logger.error("\\(line, privacy: .public)")', 'logger.notice("\\(line, privacy: .public)")']);
  assert.ok(code.some((l) => l.trim() === 'let line = clean(text)'), 'write no longer cleans its line');
  assert.equal(code.filter((l) => /\bLogger\b|\bOSLog\b/.test(l)).length, 1);
  for (const l of code) assert.doesNotMatch(l, /\bos_log\b|\bos_signpost\b|\bNSLog\(|\b(debugP|p)rint\(|\bdump\(|standardError|\bstderr\b/, l.trim());
  for (const l of writes()) assert.match(l.trim(), /\)( \})?( else \{ write\(.*\) \})?$/, `a write call runs past its line: ${l.trim()}`);
  assert.ok(writes().length >= 6, `only ${writes().length} write calls found`);
  for (const l of writes()) assert.doesNotMatch(l, secret, l.trim());
  const reads = code.filter((l) => /UITestLaunch/.test(l));
  assert.equal(reads.length, 1);
  assert.match(reads[0], /if let secret = UITestLaunch\.token, .*replacingOccurrences\(of: secret, with: "<redacted>"\)/);
  for (const l of code) assert.doesNotMatch(l, /tokenFlag|serverFlag|ProcessInfo|absoluteString|\.arguments\b|params|httpBody|allHTTPHeaderFields/, l.trim());
  const bridge = code.filter((l) => l.includes('ShellLog.bridge('));
  assert.deepEqual(bridge.map((l) => l.trim()), ['ShellLog.bridge(method, error: error)']);
  assert.ok(code.some((l) => l.includes('c.query = nil')) && code.some((l) => l.includes('c.fragment = nil')), 'place keeps a query or a fragment');
});

test('the phone project has no UI test target and never sets the test condition; a uiTest project has both', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-gen-'));
  try {
    const conf = validateConfig({ server: 'http://localhost:4999/', team: 'ABCDE12345', bundleId: 'yolo.example' });
    const made = (opts) => {
      const m = generate(conf, { root, quiet: true, ...opts });
      return {
        pbx: fs.readFileSync(path.join(m.project, 'project.pbxproj'), 'utf8'),
        scheme: fs.readFileSync(path.join(m.project, 'xcshareddata', 'xcschemes', `${m.scheme}.xcscheme`), 'utf8'),
      };
    };
    const balanced = (pbx) => (pbx.match(/\{/g) || []).length === (pbx.match(/\}/g) || []).length && (pbx.match(/\(/g) || []).length === (pbx.match(/\)/g) || []).length;
    const phone = made({});
    assert.ok(!phone.pbx.includes(UI_CONDITION), 'the phone project compiles the UI test launch');
    assert.doesNotMatch(phone.pbx, /ui-testing|UITests|TEST_TARGET_NAME|PBXTargetDependency|PBXContainerItemProxy/);
    assert.doesNotMatch(phone.scheme, /TestAction/);
    assert.ok(balanced(phone.pbx), 'unbalanced phone project');
    assert.ok(!/\$\{|undefined/.test(phone.pbx), 'a template hole in the phone project');
    const ui = made({ project: 'ShellUI', plist: 'UITest-Info.plist', uiTest: true });
    assert.equal(ui.pbx.split(`SWIFT_ACTIVE_COMPILATION_CONDITIONS = "${UI_CONDITION} $(inherited)";`).length - 1, 2, 'the app target sets it in Debug and Release, and nothing else does');
    assert.match(ui.pbx, /productType = "com\.apple\.product-type\.bundle\.ui-testing"/);
    assert.match(ui.scheme, /<TestAction/);
    assert.ok(balanced(ui.pbx), 'unbalanced test project');
    assert.ok(!/\$\{|undefined/.test(ui.pbx), 'a template hole in the test project');
    assert.doesNotMatch(read('host', 'install.sh'), /ShellUI|uiTest/, 'the phone install builds a test project');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
