import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const swift = (f) => fs.readFileSync(new URL(`../Shell/Shell/${f}`, import.meta.url), 'utf8');
const origin = swift('AppOrigin.swift');
const shell = swift('ShellViewController.swift');

test('an app is at its own host, which no app folder can make the launcher\'s', () => {
  assert.ok(origin.includes('static func host(of app: String) -> String { "\\(app).yolo.home.arpa" }'));
  assert.ok(origin.includes('pattern: "\\\\A([a-z0-9-]+)\\\\.yolo\\\\.home\\\\.arpa\\\\z"'));
  assert.ok(origin.includes('static let launcherHost = "local"'));
  const files = fs.readdirSync(new URL('../Shell/Shell/', import.meta.url)).filter((f) => f.endsWith('.swift') && f !== 'AppOrigin.swift');
  for (const f of files) assert.doesNotMatch(swift(f), /yolo:\/\/|== "local"/, f);
});

test('the shell moves a main frame load to the origin its path belongs to', () => {
  assert.match(shell, /if action\.targetFrame\?\.isMainFrame == true, let target = action\.request\.url\.flatMap\(AppOrigin\.moved\) \{\s*\n\s*decisionHandler\(\.cancel\)\s*\n\s*open\(target\)\s*\n\s*return/);
  assert.match(origin, /guard slash \|\| url\.host != host else \{ return nil \}/);
});

test('an app\'s host is never the launcher, and gives grants to that app only', () => {
  assert.match(shell, /if url\.scheme\?\.lowercased\(\) == "yolo", url\.host != AppOrigin\.launcherHost \{ return false \}\s*\n\s*let p = url\.path/);
  assert.match(shell, /if url\.scheme\?\.lowercased\(\) == "yolo", AppOrigin\.app\(host: url\.host\) != app \{ return nil \}/);
  assert.match(swift('Grants.swift'), /guard AppOrigin\.app\(host: url\.host\) == app else \{ return nil \}/);
});

test('a host serves its own app\'s files, and the launcher\'s host only images of an app', () => {
  const h = swift('YoloSchemeHandler.swift');
  assert.match(h, /if let app = AppOrigin\.app\(host: host\) \{ return path\.hasPrefix\("a\/\\\(app\)\/"\) \}\s*\n\s*guard host == AppOrigin\.launcherHost else \{ return false \}\s*\n\s*guard path\.lowercased\(\)\.hasPrefix\("a\/"\) else \{ return true \}\s*\n\s*return types\[[^\n]*\]\?\.hasPrefix\("image\/"\) == true/);
  assert.match(h, /serves\(path, host: url\.host\) else \{ return nil \}/);
});

test('old data moves once: own keys only, missing keys only, marked after the app loaded', () => {
  assert.ok(origin.includes('apps.filter { key.hasPrefix("\\($0).") || key.hasPrefix("yolo-\\($0)-") }.max { $0.count < $1.count }'));
  assert.match(origin, /Self\.owner\(of: \$0\.key, among: apps\.union\(\[app\]\)\) == app/);
  assert.match(origin, /if \(localStorage\.getItem\(k\) === null\) localStorage\.setItem\(k, v\);/);
  assert.match(origin, /location\.host === '\\\(AppOrigin\.host\(of: app\)\)'/);
  assert.match(shell, /didFinish navigation: WKNavigation!\) \{\s*\n\s*storageMove\.finished\(webView\)/);
  assert.match(shell, /Self\.isLauncherView\(webView\),\s*\n\s*Grants\.committedOrigin\(of: webView\) == Grants\.originKey\(Self\.home\) else/);
  assert.match(shell, /guard ready else \{ return \}\s*\n\s*load\(url\)/);
  assert.match(shell, /guard opening != url else \{ return \}\s*\n\s*opening = url/);
  assert.doesNotMatch(origin, /localStorage\.(clear|removeItem)/);
});
