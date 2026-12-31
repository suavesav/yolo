import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MAC_AWAY } from '../host/launcher/model.js';
import { openFirstRun } from './launcher-page.mjs';

const SHELL = path.join(import.meta.dirname, '..', 'Shell', 'Shell');
const html = fs.readFileSync(path.join(SHELL, 'firstrun.html'), 'utf8');
const pure = /const STATE = null;([\s\S]*?)\n\(\(\) => \{/.exec(html)[1];
const { errorCode, screenFor } = new Function(`${pure}; return { errorCode, screenFor };`)();

test('errorCode reads the code the shell appends', () => {
  assert.equal(errorCode('The request timed out. (-1001)'), -1001);
  assert.equal(errorCode('server unreachable: Could not connect to the server. (-1004)'), -1004);
  assert.equal(errorCode('manifest: HTTP 404'), null);
  assert.equal(errorCode('weird (12) thing'), null);
  assert.equal(errorCode(''), null);
  assert.equal(errorCode(undefined), null);
});

test('screenFor: each failure gets its screen', () => {
  const kind = (m) => screenFor(m).kind;
  assert.equal(kind('server unreachable: A server with the specified hostname could not be found. (-1003)'), 'tailscale');
  assert.equal(kind('x (-1006)'), 'tailscale');
  assert.equal(kind('server unreachable: The request timed out. (-1001)'), 'timeout');
  assert.equal(kind('The network connection was lost. (-1005)'), 'timeout');
  assert.equal(kind('Could not connect to the server. (-1004)'), 'down');
  assert.equal(kind('The Internet connection appears to be offline. (-1009)'), 'offline');
  assert.equal(kind('x (-1020)'), 'offline');
  assert.equal(kind('manifest: HTTP 404'), 'address');
  assert.equal(kind('bad manifest'), 'address');
  assert.equal(kind('bad server url'), 'blocked');
  assert.equal(kind('The resource could not be loaded because the App Transport Security policy requires the use of a secure connection. (-1022)'), 'blocked');
  assert.equal(kind('unsupported URL (-1002)'), 'blocked');
  assert.equal(kind('An SSL error has occurred. (-1200)'), 'address');
  assert.equal(kind('x (-1206)'), 'address');
  assert.equal(kind('a/tuner/app.js: HTTP 500'), 'other');
  assert.equal(kind('a/tuner/app.js: hash mismatch'), 'other');
  assert.equal(kind('x (-1207)'), 'other');
  assert.equal(kind(''), 'other');
  assert.equal(kind('This is not your Mac'), 'refused');
  assert.equal(kind('This app has no key for your Mac'), 'refused');
});

test('screenFor: the buttons and the copy', () => {
  for (const m of ['x (-1003)', 'x (-1001)', 'x (-1004)', 'x (-1009)', 'bad manifest', 'This is not your Mac', 'This app has no key for your Mac', 'anything']) {
    const s = screenFor(m);
    assert.ok(['retry', 'server'].includes(s.main), m);
    assert.notEqual(s.main, s.other, m);
    assert.ok(s.title && s.body, m);
    assert.ok(Array.isArray(s.steps) && s.steps.every((x) => Array.isArray(x) && x[0]), m);
  }
  assert.equal(screenFor('bad manifest').main, 'server');
  assert.equal(screenFor('x (-1009)').other, null);
  assert.equal(screenFor('swap failed: No space left on device').body, 'swap failed: No space left on device');
  assert.ok(screenFor('').body);
});

test('the launcher says the same about each case, so the two pages read as one', () => {
  const message = { timeout: 'x (-1001)', offline: 'x (-1009)', tailscale: 'x (-1003)', down: 'x (-1004)', refused: 'This is not your Mac', nokey: 'This app has no key for your Mac' };
  assert.deepEqual(Object.keys(message), Object.keys(MAC_AWAY));
  for (const [kind, said] of Object.entries(message)) {
    const s = screenFor(said);
    assert.equal(s.title, MAC_AWAY[kind].title);
    assert.deepEqual(s.steps, MAC_AWAY[kind].steps, kind);
    if (MAC_AWAY[kind].why) assert.equal(s.body, MAC_AWAY[kind].why);
    assert.ok(!/apps/.test(s.body), 'there may be no apps on the phone yet');
  }
});

const LOST = ['x (-1001)', 'x (-1003)', 'x (-1004)', 'x (-1009)', 'This is not your Mac', 'bad manifest', 'anything'];
const settle = () => new Promise((r) => setImmediate(r));

function errorPage(message, home) {
  const asked = [];
  const native = async (method) => { asked.push(method); if (method === 'shell.sync') throw new Error(message); return { ok: true }; };
  return { asked, ...openFirstRun({ mode: 'error', message, home, server: 'https://mac.tail1234.ts.net/', url: 'https://mac.tail1234.ts.net/' }, native) };
}

test('a preview that fails shows Home, which needs no Mac', async () => {
  for (const message of LOST) {
    const p = errorPage(message, true);
    assert.deepEqual(p.buttons(), ['Home'], message);
    p.tap('Home');
    await settle();
    assert.deepEqual(p.asked, ['shell.reload'], message);
  }
});

test('with no home on the phone the page keeps Try again, which asks the Mac first', async () => {
  for (const message of LOST) {
    const p = errorPage(message, false);
    const before = p.buttons();
    assert.ok(before.includes('Try again') && !before.includes('Home'), message);
    p.tap('Try again');
    await settle();
    assert.deepEqual(p.asked, ['shell.sync'], message);
    assert.deepEqual(p.buttons(), before, 'the page is drawn again');
  }
});

test('the page, ErrorPage.swift and the shell agree', () => {
  const page = fs.readFileSync(path.join(SHELL, 'ErrorPage.swift'), 'utf8');
  const shell = fs.readFileSync(path.join(SHELL, 'ShellViewController.swift'), 'utf8');
  assert.equal(html.split('const STATE = null;').length, 2, 'one state marker');
  assert.ok(page.includes('"const STATE = null;"'));
  assert.ok(page.includes('forResource: "firstrun", withExtension: "html"'));
  for (const fn of ['yoloExit', 'yoloFail']) {
    assert.ok(html.includes(`window.${fn} =`), fn);
    assert.ok(shell.includes(`${fn}(`), fn);
    assert.ok(page.includes(`window.${fn} =`), `${fn} in the fallback`);
  }
  assert.ok(page.includes('case welcome, error'));
  assert.ok(html.includes("STATE.mode === 'welcome'"));
  assert.ok(html.includes('STATE.home') && page.includes('"home": home,'));
  const failed = /func showError\(message: String, url: URL\) \{([\s\S]*?)\n    \}/.exec(shell)[1];
  assert.match(failed, /let wasPreview = Self\.previewTarget\(url\) != nil/);
  assert.match(failed, /home: wasPreview && LocalApps\.shared\.hasHome/, 'Home is only there when the phone has one');
  assert.match(failed, /failedURL = wasPreview \? Self\.home : url/, 'the reload that Home asks for opens home');
  assert.ok(!html.includes('—'), 'no em dashes');
  assert.ok(fs.readFileSync(path.join(SHELL, 'HostSession.swift'), 'utf8').includes('server unreachable: \\(ErrorPage.describe(error))'));
  const key = fs.readFileSync(path.join(SHELL, 'MacKey.swift'), 'utf8');
  for (const name of ['refused', 'missing']) assert.equal(screenFor(new RegExp(`static let ${name} = "([^"]+)"`).exec(key)[1]).kind, 'refused', name);
});

test('the welcome time counts from the end of its load, for at most 10 s', () => {
  const shell = fs.readFileSync(path.join(SHELL, 'ShellViewController.swift'), 'utf8');
  assert.match(shell, /static let welcomeLoad: TimeInterval = 10\n/);
  assert.match(shell, /func loadWelcome\(\) \{\s+welcomeUntil = Date\(timeIntervalSinceNow: Self\.welcomeLoad\)\s+welcomePage = webView\.loadHTMLString\(/);
  assert.match(shell, /didFinish navigation: WKNavigation!\) \{[^}]*?\s+if let welcomePage, navigation === welcomePage \{ welcomeUntil = Date\(timeIntervalSinceNow: Self\.welcomeMin\) \}/);
  assert.match(shell, /while Date\(\) < welcomeUntil \{/);
  assert.equal(shell.split('ErrorPage.html(mode: .welcome)').length, 2, 'the welcome page is loaded in one place');
});
