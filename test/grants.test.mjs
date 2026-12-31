import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FREE_AREAS, GRANT_AREAS, grantsOf, widened, askText, strictManifest, previewHref } from '../host/launcher/model.js';

test('grantsOf keeps known areas and well-formed hosts, sorted and once', () => {
  assert.deepEqual(grantsOf({ bridges: ['shell', 'photos', 'photos', 'nope', 3], hosts: ['B.example.com', 'a.example.com', 'bad host', 'localhost', 7] }),
    { bridges: ['photos', 'shell'], hosts: ['a.example.com', 'b.example.com'] });
  for (const m of [null, undefined, {}, { bridges: 'photos', hosts: {} }]) assert.deepEqual(grantsOf(m), { bridges: [], hosts: [] });
  assert.deepEqual(grantsOf({ bridges: FREE_AREAS }).bridges, []);
  assert.deepEqual(grantsOf({ bridges: GRANT_AREAS }).bridges, [...GRANT_AREAS].sort());
});

test('widened returns only what was added, null when nothing was', () => {
  assert.deepEqual(widened({ bridges: ['shell'] }, { bridges: ['shell', 'photos'], hosts: ['a.example.com'] }),
    { bridges: ['photos'], hosts: ['a.example.com'], first: false });
  assert.equal(widened({ bridges: ['shell', 'photos'], hosts: ['a.example.com'] }, { bridges: ['shell'] }), null);
  assert.equal(widened({ bridges: ['shell'] }, { bridges: ['shell'] }), null);
  assert.equal(widened({}, {}), null);
  assert.equal(widened({ bridges: ['shell'] }, { bridges: ['nope'] }), null);
});

test('widened marks a new app as first, and a new app with nothing asked as null', () => {
  assert.deepEqual(widened(null, { bridges: ['photos'] }), { bridges: ['photos'], hosts: [], first: true });
  assert.equal(widened(null, { name: 'Calc' }), null);
  assert.equal(widened(null, null), null);
});

test('askText names the app, the areas and the hosts', () => {
  assert.equal(askText({ app: 'ps', name: 'Photo Sorter', bridges: ['photos', 'shell'], hosts: ['picsum.photos'], first: false }),
    'Photo Sorter asks for: Photos, Shell. Network: picsum.photos');
  assert.equal(askText({ app: 'ps', name: 'Photo Sorter', bridges: ['pitch'], hosts: [], first: true }), 'New app Photo Sorter asks for: Microphone.');
  assert.equal(askText({ app: 'ps', bridges: [], hosts: ['a.example.com'], first: false }), 'ps asks for: Network: a.example.com');
});

const swift = (f) => fs.readFileSync(new URL(`../Shell/Shell/${f}`, import.meta.url), 'utf8');
const swiftSet = (src, name) => {
  const m = new RegExp(`static let ${name}: Set<String> = \\[([^\\]]*)\\]`).exec(src);
  assert.ok(m, `Grants.swift has no ${name}`);
  return [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]).sort();
};

test('the shell grants the same areas the host asks about', () => {
  const g = swift('Grants.swift');
  assert.deepEqual(swiftSet(g, 'freeAreas'), [...FREE_AREAS].sort());
  assert.deepEqual(swiftSet(g, 'grantAreas'), [...GRANT_AREAS].sort());
  const areas = new Set();
  for (const f of fs.readdirSync(new URL('../Shell/Shell/bridges/', import.meta.url))) {
    for (const m of swift(`bridges/${f}`).matchAll(/r\["([a-z]+)\.[A-Za-z]+"\]/g)) areas.add(m[1]);
  }
  for (const a of areas) assert.ok(FREE_AREAS.includes(a) || GRANT_AREAS.includes(a), `area ${a} is in neither list`);
});

test('the dispatcher checks grants for every page but the launcher and the error page, and sets the caller itself', () => {
  const d = swift('BridgeDispatcher.swift');
  assert.match(d, /params\.removeValue\(forKey: Grants\.callerKey\)\s*\n\s*if !launcher && !isErrorPage \{/);
  assert.match(d, /await caller\.allows\(area\) else \{\s*\n\s*return \(nil, "not granted: \\\(area\)"\)/);
  assert.match(d, /guard let app = caller\.app,/);
  assert.doesNotMatch(d, /appDir\(message/);
  const v = swift('ShellViewController.swift');
  assert.match(v, /Grants\.didCommit\(webView, url: url, openedPreview: openedPreview, handOff: handOff, cardAt: cardAt\)/);
});

test('an app\'s prefs and store stay in its own folder; a folder named build cannot reach the launcher\'s prefs', () => {
  const p = swift('bridges/PrefsBridge.swift');
  assert.match(p, /if let app = params\[Grants\.callerKey\] as\? String \{ return "appprefs\.\\\(app\)\.\\\(key\)" \}\s*\n\s*return "prefs\." \+ key/);
  const appKey = (app, key) => `appprefs.${app}.${key}`;
  assert.ok(!appKey('build', 'change').startsWith('prefs.'));
  const s = swift('bridges/StoreBridge.swift');
  assert.match(s, /guard owns\(params, name\) else \{ throw BridgeError\("not this app's store"\) \}/);
  assert.match(s, /name\.hasPrefix\(prefix\), Self\.owns\(params, name\)/);
});

test('photo:// decides the grant before it looks up the asset', () => {
  const h = swift('PhotoSchemeHandler.swift');
  const grant = h.indexOf('var granted = await caller.allows("photos")');
  const asked = h.indexOf('if granted { granted = await caller.ask(.photos) == .allowed }');
  const lookup = h.indexOf('PHAsset.byIDs([id])');
  assert.ok(grant > 0 && asked > grant && lookup > asked, 'the asset is looked up before the grant and the owner\'s answer are read');
  assert.match(h, /status: 403/);
});

test('strictManifest reads only text JSON.parse and the shell read the same way', () => {
  assert.deepEqual(strictManifest('{"name":"A","bridges":["photos"]}'), { name: 'A', bridges: ['photos'] });
  for (const bad of [
    '{"bridges":["photos"],"bridges":[]}',
    '{"hosts":["a.example.com"],"hosts":[]}',
    '{"\\u0062ridges":["photos"],"bridges":[]}',
    '{"name":"A\u0000"}',
    '[]', 'null', '{ not json',
  ]) assert.equal(strictManifest(bad), null, bad);
  assert.equal(strictManifest(Buffer.from('{"bridges":["photos"]}', 'utf16le').toString('utf8')), null);
  const g = swift('Grants.swift');
  assert.match(g, /!text\.contains\("\\0"\), !text\.contains\("\\\\u"\)/);
  assert.match(g, /components\(separatedBy: "\\"bridges\\""\)\.count <= 2/);
  assert.match(g, /components\(separatedBy: "\\"hosts\\""\)\.count <= 2/);
});

test('every back or forward step in the main view is refused and nothing is loaded in its place', () => {
  const v = swift('ShellViewController.swift');
  const at = v.indexOf('if action.navigationType == .backForward, action.targetFrame?.isMainFrame ?? true {');
  assert.ok(at > 0, 'no back/forward refusal in the main view');
  const block = v.slice(at, v.indexOf('Self.decidePolicy(for: action', at));
  assert.match(block, /decisionHandler\(\.cancel\)/);
  assert.doesNotMatch(block, /\.load\(|DispatchQueue/);
  assert.doesNotMatch(v, /pageIdentity/);
});

test('the launcher is its exact path; "//" and "/index.html/" are not it', () => {
  const v = swift('ShellViewController.swift');
  assert.match(v, /let p = url\.path\(percentEncoded: true\)\s*\n\s*return p == "\/" \|\| p == "\/index\.html"/);
});

test('a message from a frame on another origin than the web view committed is refused', () => {
  const d = swift('BridgeDispatcher.swift');
  assert.match(d, /guard caller\.origin == Grants\.originKey\(scheme: proto, host: host, port: origin\.port\) else \{\s*\n\s*return \(nil, "origin not allowed"\)/);
  const g = swift('Grants.swift');
  assert.match(g, /origins\.setObject\(originKey\(url\) as NSString, forKey: webView\)/);
});

test('a preview the launcher did not open is no app: no grants, no store or prefs of the real app', () => {
  const g = swift('Grants.swift');
  assert.match(g, /let target = ShellViewController\.previewTarget\(url\)/);
  assert.match(g, /openedPreview \|\| target == nil else \{\s*\n\s*pages\.removeObject\(forKey: webView\)/);
});

test('store names and prefs keys end at \\z, not before a trailing newline', () => {
  assert.match(swift('bridges/StoreBridge.swift'), /\{0,3\}\\\\z"/);
  assert.match(swift('bridges/PrefsBridge.swift'), /\{1,64\}\\\\z"/);
});

test('the lint fails a host the grants would drop, so a host asks or fails', async () => {
  const { checkApp } = await import('../host/app-lint.mjs');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  for (const host of ['evil.com.', 'tailhost', 'a_b.example.com', ' evil.com']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grants-host-'));
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: 'X', hosts: [host] }));
    fs.writeFileSync(path.join(dir, 'index.html'), '<p>x</p>');
    const f = checkApp(dir, 'x');
    assert.ok(f.some((x) => x.rule === 'bad-grant' && x.text.includes(JSON.stringify(host))), `${host}: ${JSON.stringify(f)}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(grantsOf({ hosts: ['evil.com.', 'tailhost', 'A.Example.com'] }).hosts, ['a.example.com']);
});

test('the dispatcher and photo:// read the caller when the message arrives, before any await', () => {
  const d = swift('BridgeDispatcher.swift');
  assert.match(d, /didReceive message: WKScriptMessage,\s*\n\s*replyHandler: /);
  assert.doesNotMatch(d, /didReceive message: WKScriptMessage\) async/);
  const arrive = d.indexOf('let caller = message.webView.map(Grants.caller)');
  const task = d.indexOf('Task { @MainActor in', arrive);
  assert.ok(arrive > 0 && task > arrive, 'the caller is read inside the Task');
  assert.match(d, /let launcher = caller\.launcher/);
  assert.match(d, /guard let app = caller\.app, await caller\.allows\(area\) else/);
  assert.doesNotMatch(d, /isLauncherView\(message\.webView\)|Grants\.app\(of: message/);
  const p = swift('PhotoSchemeHandler.swift');
  const snap = p.indexOf('let caller = Grants.caller(webView)');
  assert.ok(snap > 0 && p.indexOf('Task {', snap) > snap);
  assert.doesNotMatch(p, /caller\.launcher/);
});

test('the log view holds the launcher page only; a Preview there opens in the main view', () => {
  const l = swift('LogViewController.swift');
  assert.match(l, /if action\.navigationType == \.backForward \|\| \(!own && ShellViewController\.isBridgeOrigin\(target\)\) \{\s*\n\s*decisionHandler\(\.cancel\)/);
  assert.match(l, /ShellViewController\.shared\?\.openPreviewFromLog\(target\)/);
  const v = swift('ShellViewController.swift');
  assert.match(v, /tapped == target \|\| fromLog == target \|\| preview == target/);
});

test('the edges work from any page but the launcher; the right edge opens the committed app\'s log', () => {
  const v = swift('ShellViewController.swift');
  assert.match(v, /if g\.edges == \.left, dx >= 60 \{\s*\n\s*loadHome\(\)/);
  assert.match(v, /g\.edges == \.right, dx <= -60, failedURL == nil, let app = Grants\.app\(of: webView\) \{/);
});

test('only the load the log handed over counts as opened, and a failed one is forgotten', () => {
  const v = swift('ShellViewController.swift');
  assert.match(v, /failedURL = nil\s*\n\s*guard let navigation = webView\.load\(URLRequest\(url: url\)\) else \{ return \}\s*\n\s*previewFromLog = \(target, navigation\)/);
  assert.match(v, /private var previewFromLog: \(target: PreviewTarget, navigation: WKNavigation\)\?/);
  assert.match(v, /let fromLog = navigation\.flatMap \{ n in previewFromLog\.flatMap \{ o in o\.navigation === n \? o\.target : nil \} \}/);
  assert.match(v, /if let navigation, previewFromLog\?\.navigation === navigation \{ previewFromLog = nil \}/);
  assert.match(v, /if let navigation, launcherOpening\?\.navigation === navigation \{ launcherOpening = nil \}/);
});

test('merge reads the rebased head\'s asks before the branch moves', () => {
  const b = fs.readFileSync(new URL('../host/build.mjs', import.meta.url), 'utf8');
  const asks = b.indexOf('asks = await grantAsks(repoDir, mainHead, head);');
  const move = b.indexOf("'update-ref', `refs/heads/${rec.branch}`, head, before");
  const putBack = b.indexOf('await putBack();', move);
  assert.ok(asks > 0 && move > asks && putBack > move, 'grantAsks runs after the branch moved');
  assert.match(b, /transition\(repoDir, getBuild\(repoDir, id\), \{ rebased, asks, asksAt: head \}\)/);
});

test('an opened preview pins its asks commit; a reload asks for it again', () => {
  const v = swift('ShellViewController.swift');
  const g = swift('Grants.swift');
  assert.match(v, /handOff = tapped == target \|\| fromLog == target/);
  assert.match(v, /Self\.didCommit\(webView, openedPreview: opened != nil, handOff: handOff, cardAt: cardAt\)/);
  assert.match(g, /if handOff \{[\s\S]*?guard let source, let cardAt else \{ return \(\.none, nil\) \}\s*\n\s*return await readPinned\(source, at: cardAt\)/);
  assert.match(v, /cardAt = URLComponents\(url: r, resolvingAgainstBaseURL: false\)\?\s*\n\s*\.queryItems\?\.first\(where: \{ \$0\.name == "at" \}\)\?\.value/);
  assert.match(g, /\} else if let pin = pins\.object\(forKey: webView\), pin\.target == target \{[\s\S]*?guard let source, let at = await pin\.asksAt\.value else \{ return \.none \}/);
  assert.match(g, /\} else \{\s*\n\s*pinned = Task \{ nil \}\s*\n\s*listing = Task \{ \.none \}/);
  assert.match(g, /http\.statusCode == 200,\s*\n\s*let served = http\.value\(forHTTPHeaderField: "X-Yolo-Asks-At"\),\s*\n\s*at == nil \|\| served == at else \{ return \(\.none, nil\) \}/);
  assert.equal((g.match(/pins\.removeObject\(forKey: webView\)/g) || []).length, 3);
  const s = fs.readFileSync(new URL('../host/serve.mjs', import.meta.url), 'utf8');
  assert.match(s, /if \(at !== null && at !== asksAt\) return send\(res, 409/);
  assert.match(s, /\{ 'X-Yolo-Asks-At': asksAt \}/);
});

test('an error page for any URL but home has the left edge and shake home', () => {
  const v = swift('ShellViewController.swift');
  assert.match(v, /return failedURL != Self\.home && !Self\.isLauncherView\(webView\)/);
  assert.match(v, /guard g\.state == \.ended, failedURL != Self\.home, !Self\.isLauncherView\(webView\) else \{ return \}/);
  assert.match(v, /g\.edges == \.right, dx <= -60, failedURL == nil, let app = Grants\.app\(of: webView\)/);
  assert.match(v, /if failedURL\.map\(\{ \$0 != Self\.home \}\) \?\? webView\.url\.map\(\{ !Self\.isLauncher\(\$0\) \}\) \?\? false \{ loadHome\(\) \} else \{ reload\(\) \}/);
  assert.match(v, /let mainFrame = action\.targetFrame\?\.isMainFrame \?\? true/);
  assert.match(v, /host == Settings\.serverURL\.host\?\.lowercased\(\),\s*\n\s*mainFrame \? isBridgeOrigin\(url\) : Settings\.isSecure\(url\)/);
});

test('the launcher never clicks a link or builds an href from app-writable data', () => {
  const l = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8')
    .split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  const clicks = [...l.matchAll(/([\w$.()'"]+)\.click\(\)/g)].map((m) => m[1]);
  assert.ok(clicks.length > 0 && clicks.every((c) => c === "$('cfile')"), clicks.join(', '));
  assert.doesNotMatch(l, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser/);
  assert.doesNotMatch(l, /\[['"`]click['"`]\]|\.click\.(call|apply)|new (Mouse|Pointer)Event|dispatchEvent\(|setAttribute\(\s*['"`]href|Object\.assign\([^)]*href|\[['"`]href['"`]\]|href\s*\+=/);
  const hrefs = [...l.matchAll(/(\w+)\s*\.\s*href\s*=\s*([^;]+);/g)].filter((m) => m[1] !== 'location').map((m) => m[2]);
  for (const m of l.matchAll(/location\s*\.\s*href\s*=\s*([^;]+);/g)) assert.equal(m[1], '`/a/${t.app.dir}/`');
  assert.deepEqual(hrefs, ['previewHref(origin, rec)', 'href']);
  assert.match(l, /box\.appendChild\(sessionLink\(solo\)\)/);
  assert.match(l, /const solo = sessionUrl\(rec, SOLO\);/);
  const keys = [...l.matchAll(/prefGet\(([^)]*)\)/g)].map((m) => m[1]).filter((k) => k !== 'key');
  assert.ok(keys.length > 0);
  for (const k of keys) assert.match(k, /^['`](build\.|order|hints|log\.saved'|mac\.seen')/, k);
});

test('the Preview link carries the asks commit the card shows, and nothing malformed', () => {
  const sha = 'a'.repeat(40);
  const rec = { preview: ['/preview/b-1/a/tip/'], asksAt: sha };
  assert.equal(previewHref('http://h:4790', rec), `http://h:4790/preview/b-1/a/tip/?at=${sha}`);
  for (const asksAt of [null, undefined, 'HEAD', 'A'.repeat(40), `${sha}&x=1`]) {
    assert.equal(previewHref('', { ...rec, asksAt }), '/preview/b-1/a/tip/', String(asksAt));
  }
});

test('manifest reads refuse redirects and the pinned commit is ASCII hex', () => {
  const g = swift('Grants.swift');
  assert.match(g, /HostSession\.api\.data\(for: req, limit: SyncLimits\.manifestBytes\)/);
  assert.match(swift('HostSession.swift'), /willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,\s*\n\s*completionHandler: @escaping \(URLRequest\?\) -> Void\) \{\s*\n\s*completionHandler\(nil\)/);
  assert.equal((g.match(/await fetch\(/g) || []).length, 2);
  assert.doesNotMatch(g, /isHexDigit/);
  assert.match(g, /at\.utf8\.allSatisfy\(\{ \(48\.\.\.57\)\.contains\(\$0\) \|\| \(97\.\.\.102\)\.contains\(\$0\) \}\)/);
});
