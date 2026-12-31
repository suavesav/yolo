import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureMacKey, macCredentials } from '../host/mac-key.mjs';
import { createTailnetServer } from '../host/tailnet-listener.mjs';
import { SYNC_LIMITS } from '../host/sync-limits.mjs';
import { infoPlist } from '../scripts/infoplist.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const shell = (f) => path.join(ROOT, 'Shell', 'Shell', f);
const swift = (f) => fs.readFileSync(shell(f), 'utf8');
const swiftc = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
const skip = swiftc.status !== 0 && 'no swiftc on this machine';
const DEVICE = 'device-token-of-the-phone';

const MAIN = `import Foundation

struct BridgeError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
enum ShellLog {
    static func syncStarted(_ server: URL) {}
    static func syncEnded(changed: Int) {}
    static func syncFailed(_ error: Error) {}
}
enum UITestLaunch {
    static let server = Settings.parseServer(ProcessInfo.processInfo.environment["SERVER"]!)
    static let token: String? = nil
    static let appsRoot: URL? = URL(fileURLWithPath: ProcessInfo.processInfo.environment["APPS"]!, isDirectory: true)
}
func say(_ step: String, _ text: String) {
    print(step + ": " + text)
    fflush(stdout)
}

UserDefaults.standard.removeObject(forKey: "consent")
let apps = LocalApps.shared
let server = Settings.serverURL
DeviceToken.set("${DEVICE}", for: server)
for step in ProcessInfo.processInfo.environment["STEPS"]!.split(separator: ",").map(String.init) {
    switch step {
    case "server": say(step, server.absoluteString)
    case "forget": DeviceToken.remove(server)
    case "accept": Consent.accept()
    case "wait": try? await Task.sleep(nanoseconds: 700_000_000)
    case "sync":
        do { say(step, "changed \\(try await apps.sync())") } catch { say(step, error.localizedDescription) }
        let files = FileManager.default.enumerator(atPath: apps.root.path)?.allObjects.compactMap { $0 as? String } ?? []
        say("files", files.filter { $0.contains("html") }.sorted().joined(separator: " "))
    case "token": say(step, await apps.hostToken(refresh: true) ?? "none")
    case "post":
        do { say(step, "\\(try await HostAPI.post("api/build", json: ["request": "x"]))") } catch { say(step, error.localizedDescription) }
    case "list": say(step, await HostAPI.list("api/builds") == nil ? "none" : "listed")
    case "pair":
        if case .failed(let why) = await apps.pair(code: "ABCDEFGH", server: server) { say(step, why) } else { say(step, "answered") }
    case "swap":
        say(step, "ready")
        _ = readLine()
    case "cancel":
        let t = Task { try await HostSession.api.data(for: URLRequest(url: LocalApps.remoteURL("api/slow", server: server)!)) }
        try? await Task.sleep(nanoseconds: 200_000_000)
        t.cancel()
        let began = Date()
        do { _ = try await t.value; say(step, "answered") } catch { say(step, "\\(error.localizedDescription == MacKey.refused ? "refused" : "stopped") \\(Date().timeIntervalSince(began) < 2)") }
    case "preview":
        let copy = try PreviewData.standard().open(build: "b-1", app: "tips", version: "v1", onPhone: LocalApps.apps(in: apps.files).contains("tips"))
        try Data("from the preview".utf8).write(to: copy.store.appendingPathComponent("tips/log"))
    case "real":
        let folder = try PreviewData.standard().store.appendingPathComponent("tips")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("from the app".utf8).write(to: folder.appendingPathComponent("log"))
    case "saved":
        let store = try PreviewData.standard().store
        say(step, (try? String(contentsOf: store.appendingPathComponent("tips/log"), encoding: .utf8)) ?? "nothing")
        say("copies", "\\(try PreviewData.standard().isEmpty ? "none" : "kept")")
    default: say(step, "unknown")
    }
}
`;

let tmp;
let good;
let other;
const binaries = {};
const servers = [];

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-mac-check-')));
  good = macCredentials({ dir: path.join(tmp, 'mac') });
  other = macCredentials({ dir: path.join(tmp, 'impostor') });
  if (skip) return;
  fs.copyFileSync(shell('consent.json'), path.join(tmp, 'consent.json'));
  const { publicKey } = ensureMacKey({ dir: path.join(tmp, 'mac') });
  fs.writeFileSync(path.join(tmp, 'main.swift'), MAIN);
  const sources = ['MacKey', 'HostSession', 'SyncLimits', 'LocalApps', 'PreviewData', 'AppPermissions', 'HostAPI', 'Settings', 'ErrorPage', 'KeychainSlot', 'DeviceToken', 'MergeKey'].map((f) => shell(`${f}.swift`));
  for (const [name, key] of [['keyed', publicKey], ['keyless', null]]) {
    const plist = path.join(tmp, `${name}.plist`);
    fs.writeFileSync(plist, infoPlist('https://localhost:4790/', key));
    binaries[name] = path.join(tmp, name);
    const built = spawnSync('swiftc', ['-D', 'YOLO_UITEST', '-swift-version', '5', '-suppress-warnings', '-module-cache-path', path.join(tmp, 'cache'), ...sources, shell('Consent.swift'), path.join(tmp, 'main.swift'), '-o', binaries[name],
      '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
  }
});

after(() => {
  for (const s of servers) { s.close(); s.closeAllConnections(); }
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

function site({ files = { 'index.html': '<p>launcher' }, listed = null, routes = {} } = {}) {
  const seen = [];
  const handler = (req, res) => {
    seen.push({ url: req.url, bearer: req.headers.authorization ?? null, shell: req.headers['x-yolo-shell'] ?? null });
    const name = req.url === '/' ? 'index.html' : req.url.slice(1);
    if (routes[req.url]) return routes[req.url](req, res);
    if (req.url === '/api/manifest') return res.end(JSON.stringify({ files: listed ?? Object.entries(files).map(([p, text]) => ({ path: p, size: Buffer.byteLength(text), sha256: sha(text) })) }));
    if (req.url === '/api/host-token') return res.end('{"ok":true,"token":"host-token"}');
    if (req.url === '/api/device') return res.end('{"ok":true}');
    if (req.url === '/api/build') return res.end('{"ok":true,"id":"b"}');
    if (req.url === '/api/builds') return res.end('[]');
    if (name in files) return res.end(files[name]);
    res.writeHead(404);
    res.end();
  };
  return { handler, seen };
}

async function listen(server, port = 0) {
  servers.push(server);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return server.address().port;
}

async function host(credentials, options) {
  const s = site(options);
  const server = createTailnetServer({ handler: s.handler, credentials });
  return { ...s, server, port: await listen(server) };
}

const newHome = () => fs.mkdtempSync(path.join(tmp, 'home-'));

async function phone(port, steps, { binary = 'keyed', scheme = 'https', onSwap = null, args = [], home = newHome(), inOrder = false } = {}) {
  const env = { ...process.env, STEPS: steps, SERVER: `${scheme}://127.0.0.1:${port}/`, APPS: fs.mkdtempSync(path.join(tmp, 'apps-')), CFFIXED_USER_HOME: home };
  const child = spawn(binaries[binary], args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  let swapping = null;
  child.stderr.on('data', (d) => { err += d; });
  child.stdout.on('data', (d) => {
    out += d;
    if (onSwap && !swapping && out.includes('swap: ready')) swapping = onSwap().then(() => child.stdin.end('\n'));
  });
  const timer = setTimeout(() => child.kill(), 20000);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  assert.equal(code, 0, `${out}\n${err}`);
  const lines = out.split('\n').filter(Boolean).map((l) => { const i = l.indexOf(': '); return [l.slice(0, i), l.slice(i + 2)]; });
  if (inOrder) return lines.filter(([step]) => step !== 'files').map((l) => l.join(': ')).concat(`files: ${lines.findLast(([step]) => step === 'files')[1]}`);
  return Object.fromEntries(lines);
}

const TIPS = 'a/tips/index.html';
const ended = (state, more = {}) => [{ id: 'b-1', state, ...more }];

async function previews(steps, ...syncs) {
  let turn = -1;
  const now = () => syncs[Math.min(turn, syncs.length - 1)];
  const page = (p) => ({ path: p, size: 4, sha256: sha('page') });
  const mac = await host(good, { routes: {
    '/api/manifest': (req, res) => { turn++; res.end(JSON.stringify({ files: ['index.html', ...(now().app ? [TIPS] : [])].map(page) })); },
    '/api/history': (req, res) => {
      if (now().history) return res.end(JSON.stringify(now().history));
      res.writeHead(500);
      res.end('{}');
    },
    '/': (req, res) => res.end('page'),
    [`/${TIPS}`]: (req, res) => { res.writeHead(now().cut ? 500 : 200); res.end('page'); },
  } });
  const said = await phone(mac.port, steps, { inOrder: true });
  return { said, asked: mac.seen.filter((r) => r.url === '/api/history').length };
}

test('the Mac\'s own key: the phone syncs, pairs its requests with the token and posts', { skip }, async () => {
  const mac = await host(good);
  const said = await phone(mac.port, 'sync,post,list,forget,token');
  assert.equal(said.sync, 'changed 1');
  assert.equal(said.files, 'current/index.html');
  assert.match(said.post, /"id"/);
  assert.equal(said.list, 'listed');
  assert.equal(said.token, 'host-token');
  assert.equal(mac.seen.find((r) => r.url === '/api/build').bearer, `Bearer ${DEVICE}`);
  assert.equal(mac.seen.find((r) => r.url === '/api/manifest').shell, '1', 'what tells the host that this phone needs plain http no more');
});

test('a phone that cannot keep saved data still gets its apps', { skip }, async () => {
  const mac = await host(good, { files: { 'index.html': '<p>launcher', [TIPS]: 'page' } });
  const home = newHome();
  fs.chmodSync(home, 0o500);
  const said = await phone(mac.port, 'sync', { home });
  assert.equal(said.sync, 'changed 2');
  assert.equal(said.files, `current/${TIPS} current/index.html`);
  assert.deepEqual(fs.readdirSync(home), [], 'the folder could be made after all');
});

test('a new app comes to the phone in one sync with what its preview saved, and later syncs leave it alone', { skip }, async () => {
  const { said, asked } = await previews('sync,preview,sync,saved,sync,saved,real,sync,saved',
    { app: false }, { app: false, history: ended('pending') }, { app: true, history: ended('merged') });
  assert.deepEqual(said, ['sync: changed 1', 'sync: changed 0', 'saved: nothing', 'copies: kept', 'sync: changed 1', 'saved: from the preview', 'copies: none',
    'sync: changed 0', 'saved: from the app', 'copies: none', `files: current/${TIPS} current/index.html`]);
  assert.equal(asked, 2, 'a phone without copies does not ask');
});

test('a sync cut off after the copy moved brings the app later, with the same data', { skip }, async () => {
  const { said } = await previews('sync,preview,sync,saved,sync,saved',
    { app: false }, { app: true, cut: true, history: ended('merged') }, { app: true, history: ended('merged') });
  assert.deepEqual(said, ['sync: changed 1', `sync: ${TIPS}: HTTP 500`, 'saved: from the preview', 'copies: none', 'sync: changed 1', 'saved: from the preview', 'copies: none',
    `files: current/${TIPS} current/index.html`]);
});

test('a new app waits when the Mac does not say how its build ended', { skip }, async () => {
  for (const history of [null, ended('pending', { merging: true })]) {
    const { said } = await previews('sync,preview,sync,saved,sync,saved', { app: false }, { app: true, history }, { app: true, history: ended('merged') });
    assert.deepEqual(said, ['sync: changed 1', 'sync: waiting for the preview data of tips', 'saved: nothing', 'copies: kept', 'sync: changed 1', 'saved: from the preview', 'copies: none',
      `files: current/${TIPS} current/index.html`]);
  }
});

test('a new app that came with another build and was used keeps its own data, and its copy holds up no sync', { skip }, async () => {
  const { said } = await previews('sync,preview,sync,real,sync,saved,sync,saved',
    { app: false }, { app: true, history: ended('pending') }, { app: true, history: null }, { app: true, history: ended('merged') });
  assert.deepEqual(said, ['sync: changed 1', 'sync: changed 1', 'sync: changed 0', 'saved: from the app', 'copies: kept', 'sync: changed 0', 'saved: from the app', 'copies: none',
    `files: current/${TIPS} current/index.html`]);
});

test('an app that was on the phone keeps its own data through Merge and Drop, and a sync goes on when the Mac does not say', { skip }, async () => {
  for (const state of ['merged', 'dropped']) {
    const { said } = await previews('sync,real,preview,sync,saved,sync,saved', { app: true }, { app: true, history: null }, { app: true, history: ended(state) });
    assert.deepEqual(said, ['sync: changed 2', 'sync: changed 0', 'saved: from the app', 'copies: kept', 'sync: changed 0', 'saved: from the app', 'copies: none',
      `files: current/${TIPS} current/index.html`], state);
  }
});

test('the phone tells the Mac that the risks are accepted: after the tap, once per Mac, with its own token', { skip }, async () => {
  const told = (mac) => mac.seen.filter((r) => r.url === '/api/consent');
  const mac = await host(good, { routes: { '/api/consent': (req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { mac.said = JSON.parse(body); res.end('{"ok":true}'); });
  } } });
  await phone(mac.port, 'sync,wait');
  assert.deepEqual(told(mac), [], 'nothing before the tap');
  await phone(mac.port, 'accept,forget,sync,wait');
  assert.deepEqual(told(mac), [], 'nothing from a phone that is not paired');
  await phone(mac.port, 'accept,sync,wait,sync,wait');
  assert.deepEqual(told(mac), [{ url: '/api/consent', bearer: `Bearer ${DEVICE}`, shell: '1' }]);
  assert.deepEqual(mac.said, { version: JSON.parse(fs.readFileSync(shell('consent.json'), 'utf8')).version });
});

test('a sync that fails still tells the Mac, so an app that is too big does not keep builds from starting', { skip }, async () => {
  const mac = await host(good, { listed: [{ path: 'big.html', size: SYNC_LIMITS.fileBytes + 1, sha256: sha('x') }], routes: { '/api/consent': (req, res) => res.end('{"ok":true}') } });
  const said = await phone(mac.port, 'accept,sync,wait');
  assert.match(said.sync, /big\.html is over/);
  assert.equal(mac.seen.filter((r) => r.url === '/api/consent').length, 1);
});

test('a launch argument does not accept the risks', { skip }, async () => {
  const mac = await host(good, { routes: { '/api/consent': (req, res) => res.end('{"ok":true}') } });
  await phone(mac.port, 'sync,wait', { args: ['-consent', '1'] });
  assert.deepEqual(mac.seen.filter((r) => r.url === '/api/consent'), []);
});

test('a host that does not take the acceptance yet is asked again at the next sync', { skip }, async () => {
  let old = true;
  const mac = await host(good, { routes: { '/api/consent': (req, res) => {
    res.writeHead(old ? 405 : 200);
    old = false;
    res.end('{"ok":true}');
  } } });
  await phone(mac.port, 'accept,sync,wait,sync,wait,sync,wait');
  assert.equal(mac.seen.filter((r) => r.url === '/api/consent').length, 2);
});

test('an impostor at the right address with the wrong key gets no request, no token and no launcher in', { skip }, async () => {
  const impostor = await host(other, { files: { 'index.html': '<p>impostor' } });
  const said = await phone(impostor.port, 'sync,token,post,list,pair,forget,token');
  assert.equal(said.sync, 'This is not your Mac');
  assert.equal(said.files, '');
  assert.equal(said.token, 'none');
  assert.equal(said.post, 'This is not your Mac');
  assert.equal(said.list, 'none');
  assert.equal(said.pair, 'Could not pair. This is not your Mac');
  assert.deepEqual(impostor.seen, []);
});

test('an impostor that takes the address over after a sync gets nothing, and the synced launcher stays', { skip }, async () => {
  const mac = await host(good);
  const impostor = site({ files: { 'index.html': '<p>impostor' } });
  const said = await phone(mac.port, 'sync,swap,post,token,sync', {
    onSwap: async () => {
      await new Promise((resolve) => { mac.server.close(resolve); mac.server.closeAllConnections(); });
      await listen(createTailnetServer({ handler: impostor.handler, credentials: other }), mac.port);
    },
  });
  assert.equal(said.post, 'This is not your Mac');
  assert.equal(said.sync, 'This is not your Mac');
  assert.equal(said.files, 'current/index.html');
  assert.deepEqual(impostor.seen, []);
});

test('a host that answers plain http gets nothing, and an http address is asked over https', { skip }, async () => {
  const s = site();
  const port = await listen(http.createServer(s.handler));
  const said = await phone(port, 'server,sync,post', { scheme: 'http' });
  assert.equal(said.server, `https://127.0.0.1:${port}/`);
  assert.match(said.sync, /^server unreachable: /);
  assert.equal(said.files, '');
  assert.deepEqual(s.seen, []);
});

test('an app built without the Mac\'s key connects to nothing', { skip }, async () => {
  const mac = await host(good);
  const said = await phone(mac.port, 'sync,post', { binary: 'keyless' });
  assert.equal(said.sync, 'This app has no key for your Mac');
  assert.equal(said.post, 'This app has no key for your Mac');
  assert.deepEqual(mac.seen, []);
});

test('a redirect from the Mac is not followed', { skip }, async () => {
  const aside = await host(good);
  const mac = await host(good, { routes: { '/api/build': (req, res) => { res.writeHead(307, { Location: `https://127.0.0.1:${aside.port}/api/build` }); res.end(); } } });
  const said = await phone(mac.port, 'post');
  assert.equal(said.post, 'HTTP 307');
  assert.deepEqual(aside.seen, []);
});

test('a sync over the limits changes nothing on the phone', { skip }, async () => {
  const entry = (p, size) => ({ path: p, size, sha256: sha('x') });
  const cases = [
    [{ listed: [entry('big.html', SYNC_LIMITS.fileBytes + 1)] }, 'big.html is over 50 MB'],
    [{ listed: Array.from({ length: 11 }, (_, i) => entry(`f${i}.html`, SYNC_LIMITS.fileBytes)) }, 'the apps are over 500 MB together'],
    [{ listed: Array.from({ length: SYNC_LIMITS.files + 1 }, (_, i) => entry(`f${i}`, 1)) }, 'manifest lists 5001 files, over 5000'],
    [{ listed: [{ path: 'index.html', sha256: sha('x') }] }, 'bad manifest size index.html'],
    [{ listed: [entry('index.html', 1)], files: { 'index.html': 'x'.repeat(100000) } }, 'reply is over 65536 bytes'],
    [{ routes: { '/api/manifest': (req, res) => { for (let i = 0; i < 6; i++) res.write(' '.repeat(1024 * 1024)); res.end('{"files":[]}'); } } }, 'reply is over 4194304 bytes'],
  ];
  const said = await Promise.all(cases.map(async ([options]) => phone((await host(good, options)).port, 'sync')));
  assert.deepEqual(said.map((s) => s.sync), cases.map(([, why]) => why));
  assert.deepEqual(said.map((s) => s.files), cases.map(() => ''));
});

test('a request the shell stops itself is not taken for an impostor', { skip }, async () => {
  const mac = await host(good, { routes: { '/api/slow': () => {} } });
  assert.equal((await phone(mac.port, 'cancel')).cancel, 'stopped true');
});

test('the phone and the host hold the same limits', () => {
  const limits = swift('SyncLimits.swift');
  for (const [name, value] of Object.entries(SYNC_LIMITS)) {
    const said = new RegExp(`static let ${name} = ([\\d *]+)`).exec(limits)[1];
    assert.equal(said.split('*').reduce((n, x) => n * Number(x), 1), value, name);
  }
});

test('every request of the shell goes through the pinned session, and both web views check the key', () => {
  const files = fs.readdirSync(shell(''), { recursive: true }).filter((f) => f.endsWith('.swift'));
  assert.deepEqual(files.filter((f) => /URLSession\(|URLSession\.shared|NSURLConnection/.test(swift(f))), ['HostSession.swift']);
  const views = files.filter((f) => /navigationDelegate = self/.test(swift(f)));
  assert.deepEqual(views.sort(), ['LogViewController.swift', 'ShellViewController.swift']);
  for (const f of views) assert.match(swift(f), /didReceive challenge: URLAuthenticationChallenge/, f);
  const key = swift('MacKey.swift');
  assert.match(key, /return \(\.cancelAuthenticationChallenge, nil\)/);
  assert.doesNotMatch(key, /rejectProtectionSpace|performDefaultHandling/);
});

test('a phone paired before the Mac check keeps its token and its merge key', () => {
  assert.match(swift('KeychainSlot.swift'), /func account\(_ server: URL\) -> String \{ "http:\/\/\\\(server\.host \?\? ""\):\\\(Settings\.port\(server\)\)"\.lowercased\(\) \}/);
});
