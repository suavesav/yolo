import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../host/serve.mjs';
import { start, run, ready, continueBuild, rebaseBuild, retryBuild, getBuild, historyBuilds, transition } from '../host/build.mjs';
import { CONSENT_DUE, askConsent, consentPath, consentText, consentWording, consented, readConsent, recordConsent } from '../host/consent.mjs';
import { asksQuestions, consentState, parseArgs } from '../host/setup.mjs';
import { closeBuilds, tempDir } from './lifecycle.mjs';
import { makeRepo, fakeClaude, git, holdFile, release, rejects, until, write } from './build-run-fixture.mjs';
import { pairedPhone, request } from './phone.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const newHome = () => fs.realpathSync(tempDir('yolo-consent-'));
const version = consentWording().version;
process.env.HOME = newHome();

test('the words are the ones the owner approved; a change of substance also raises the version', () => {
  assert.deepEqual(consentWording(), {
    version: 1,
    title: 'Before you use Yolo',
    items: [
      { title: 'AI writes and runs code on your Mac', text: 'Yolo keeps it away from the internet and most of your files, but no protection is perfect.' },
      { title: 'Your prompts and app code are sent to an AI provider', text: 'Like Anthropic or OpenAI, depending on which one you choose.' },
      { title: 'You are working with code. Be careful what you merge.', text: 'You can use Yolo to build apps. You can also use Yolo to modify Yolo itself. That is by design, and it is risky. Be careful what you merge.' },
      { title: 'Yolo apps can ask for system permissions', text: 'Like photos, microphone, really whatever you can imagine. Yolo asks you separately for each app.' },
    ],
    accept: 'I accept these risks',
  });
});

test('the record holds the version, how and when, and only the current version counts', () => {
  const home = newHome();
  assert.equal(consented({ home }), false);
  assert.throws(() => recordConsent({ version: version + 1, by: 'phone', home }), { code: 'version' });
  assert.throws(() => recordConsent({ version: String(version), by: 'phone', home }), { code: 'version' });
  assert.ok(!fs.existsSync(consentPath(home)));
  recordConsent({ version, by: 'phone', home });
  const first = readConsent({ home });
  assert.equal(first.version, version);
  assert.equal(first.by, 'phone');
  assert.ok(Date.now() - Date.parse(first.at) < 60000);
  assert.equal(fs.statSync(consentPath(home)).mode & 0o777, 0o600);
  recordConsent({ version, by: 'terminal', home });
  assert.deepEqual(readConsent({ home }), first, 'a second yes keeps the first record');
  for (const bad of [JSON.stringify({ version: version - 1, by: 'phone', at: first.at }), '{"version"', '[]', 'null']) {
    fs.writeFileSync(consentPath(home), bad);
    assert.equal(consented({ home }), false, bad);
  }
  recordConsent({ version, by: 'phone', home });
  assert.equal(consented({ home }), true, 'an older version is replaced');
  const elsewhere = path.join(home, 'elsewhere.json');
  fs.renameSync(consentPath(home), elsewhere);
  fs.symlinkSync(elsewhere, consentPath(home));
  assert.equal(consented({ home }), false, 'a link is not a record');
});

test('no agent starts without the record, and the build it was asked for stays as it was', async () => {
  const { root, repo, home } = makeRepo();
  const none = path.join(root, 'none');
  const claude = fakeClaude(root);
  const rec = await start({ cwd: repo, request: 'dice' });
  await rejects(run({ cwd: repo, id: rec.id, claude, home: none }), /^The risks are not accepted yet\./);
  assert.equal(getBuild(repo, rec.id).state, 'requested');
  await (await run({ cwd: repo, id: rec.id, claude, home })).done;
  await rejects(continueBuild({ cwd: repo, id: rec.id, text: 'more', claude, home: none }), /not accepted/);
  assert.equal(getBuild(repo, rec.id).state, 'pending');
  transition(repo, getBuild(repo, rec.id), { state: 'failed', note: 'boom' });
  await rejects(retryBuild({ cwd: repo, id: rec.id, claude, home: none }), /not accepted/);
  assert.equal(getBuild(repo, rec.id).note, 'boom');
  transition(repo, getBuild(repo, rec.id), { state: 'needs-rebase', note: 'conflicts with main in x' });
  await rejects(rebaseBuild({ cwd: repo, id: rec.id, claude, home: none }), /not accepted/);
  assert.equal(getBuild(repo, rec.id).state, 'needs-rebase');
});

async function host(t, { queued = null } = {}) {
  const { root, repo } = makeRepo();
  const home = path.join(root, 'none');
  const devicesDir = path.join(root, 'devices');
  fs.mkdirSync(devicesDir, { mode: 0o700 });
  const tokenPath = path.join(root, 'host-token');
  const token = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(tokenPath, token, { mode: 0o600 });
  const queuePath = path.join(root, 'queue.json');
  if (queued) fs.writeFileSync(queuePath, JSON.stringify({ items: [{ id: 'q-000001', app: null, text: queued }], yolo: null }));
  const phone = pairedPhone(devicesDir);
  const server = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, editLock: false, soloUrl: '', autoMerge: false, queuePath, queuePoll: 100,
    runWith: { bin: fakeClaude(root), home }, ...phone.options,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.close(); await closeBuilds(repo); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const mac = (p, body, headers = {}) => request(base, p, { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}`, ...headers }, body);
  const accept = (body = { version }, headers = {}) => phone.post(base, '/api/consent', body, { 'X-Yolo-Shell': '1', ...headers });
  return { repo, home, base, server, phone, mac, accept };
}

test('the host starts nothing and queues nothing until a paired phone says yes', async (t) => {
  const { repo, home, base, phone, mac, accept } = await host(t);
  for (const [p, body] of [['/api/build', { request: 'dice' }], ['/api/queue', { text: 'dice' }], ['/api/build/dice-0000/continue', { text: 'more' }], ['/api/build/dice-0000/retry', {}], ['/api/build/dice-0000/rebase', {}]]) {
    for (const post of [mac, (q, b) => phone.post(base, q, b)]) {
      const r = await post(p, body);
      assert.equal(r.status, 409, p);
      assert.equal(r.json().error, CONSENT_DUE, p);
    }
  }
  assert.deepEqual(historyBuilds(repo), []);
  assert.deepEqual((await (await fetch(`${base}/api/queue`)).json()).items, []);
  assert.equal((await accept()).status, 200);
  assert.equal(readConsent({ home }).by, 'phone');
  const r = await mac('/api/build', { request: 'dice' });
  assert.equal(r.status, 200);
  await until('the build ended', () => getBuild(repo, r.json().build.id).state === 'pending');
});

test('only the shell of a paired phone can say yes to the host', async (t) => {
  const { home, base, phone, mac, accept } = await host(t);
  const native = { 'X-Yolo-Shell': '1' };
  const refused = [
    ['the Mac\'s own token', mac('/api/consent', { version }, native), 403],
    ['no token', request(base, '/api/consent', { 'X-Yolo-Build': '1', ...native }, { version }), 401],
    ['the Mac\'s token from a phone', mac('/api/consent', { version }, { ...native, 'X-Test-Peer': '1' }), 401],
    ['another device token', accept({ version }, { Authorization: `Bearer ${'a'.repeat(43)}` }), 401],
    ['a page, which cannot send X-Yolo-Shell', phone.post(base, '/api/consent', { version }), 403],
    ['a page of the launcher', accept({ version }, { Origin: 'yolo://local' }), 403],
    ['a page of the same origin', accept({ version }, { 'Sec-Fetch-Site': 'same-origin' }), 403],
    ['another version', accept({ version: version + 1 }), 409],
    ['no version', accept({}), 409],
    ['a long body', accept({ version, x: 'x'.repeat(2000) }), 413],
  ];
  for (const [who, answer, status] of refused) assert.equal((await answer).status, status, who);
  assert.ok(!fs.existsSync(consentPath(home)));
  assert.equal((await fetch(`${base}/api/consent`)).status, 403);
  assert.equal((await fetch(`${base}/api/consent`, { method: 'OPTIONS', headers: { Origin: 'yolo://local' } })).headers.get('access-control-allow-headers').includes('X-Yolo-Shell'), false);
});

test('what was queued before the update waits and starts when the phone says yes', async (t) => {
  const { repo, base, server, accept } = await host(t, { queued: 'dice' });
  assert.deepEqual(await server.pump(), []);
  const items = async () => (await (await fetch(`${base}/api/queue`)).json()).items;
  assert.deepEqual((await items()).map((i) => [i.text, i.error]), [['dice', CONSENT_DUE]], 'and the launcher says why');
  assert.equal((await accept()).status, 200);
  await until('the queued build ended', () => historyBuilds(repo).some((r) => r.request === 'dice' && r.state === 'pending'));
  assert.deepEqual(await items(), []);
});

function hosts(t, { root, repo, home, autoMerge, claude, runWith = { bin: claude, home } }) {
  const devicesDir = path.join(root, 'devices');
  fs.mkdirSync(devicesDir, { mode: 0o700 });
  const tokenPath = path.join(root, 'host-token');
  fs.writeFileSync(tokenPath, crypto.randomBytes(16).toString('hex'), { mode: 0o600 });
  fs.writeFileSync(path.join(home, '.config', 'yolo', 'automerge.json'), JSON.stringify({ auto: autoMerge, apps: {} }));
  const phone = pairedPhone(devicesDir);
  const servers = [];
  t.after(async () => { for (const s of servers) { s.close(); s.closeAllConnections(); } await closeBuilds(repo); });
  const open = async () => {
    const server = createServer({
      appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, editLock: false, soloUrl: '', autoMerge, install: async () => ({ ok: true }), restart: () => {},
      queuePath: path.join(root, 'queue.json'), queuePoll: 100, runWith, ...phone.options,
    });
    servers.push(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  };
  const items = async (base) => (await (await fetch(`${base}/api/queue`)).json()).items;
  return { phone, open, items };
}

async function heldRun(t, { autoMerge }) {
  const { root, repo, home } = makeRepo();
  const hold = holdFile(root);
  const { phone, open, items } = hosts(t, { root, repo, home, autoMerge, claude: fakeClaude(root, { hold }) });
  const first = await open();
  const { id } = (await phone.post(first.base, '/api/build', { request: 'dice', app: 'one' })).json().build;
  assert.equal((await phone.post(first.base, '/api/queue', { text: 'bigger', app: 'one', build: id })).status, 200);
  fs.rmSync(consentPath(home));
  release(hold);
  const now = () => historyBuilds(repo).find((r) => r.id === id);
  await until('the run ended', () => now().state === 'pending');
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual((await items(first.base)).map((i) => [i.text, i.build, i.error]), [['bigger', id, CONSENT_DUE]], 'the follow-up waits with its build');
  assert.equal(now().state, 'pending', 'and the build is not merged before it');
  return { repo, home, id, first, open, phone, now, items };
}

for (const autoMerge of [true, false]) {
  test(`a follow-up held for a run that ends without the record reaches its build after the yes, auto-merge ${autoMerge ? 'on' : 'off'}`, async (t) => {
    const h = await heldRun(t, { autoMerge });
    assert.equal((await h.phone.post(h.first.base, '/api/consent', { version }, { 'X-Yolo-Shell': '1' })).status, 200);
    await until('the follow-up ran', () => h.now().changes?.length === 1 && h.now().state === (autoMerge ? 'merged' : 'pending'));
    assert.deepEqual(h.now().changes.map((c) => c.text), ['bigger']);
    assert.deepEqual(await h.items(h.first.base), []);
    assert.equal(historyBuilds(h.repo).length, 1, 'no second build was made for it');
  });
}

test('a follow-up that waits reaches its build after a yes in the terminal, which restarts the host', async (t) => {
  const h = await heldRun(t, { autoMerge: false });
  h.first.server.close();
  h.first.server.closeAllConnections();
  recordConsent({ version, by: 'terminal', home: h.home });
  const next = await h.open();
  next.server.adopt();
  await until('the follow-up ran', () => h.now().changes?.length === 1 && h.now().state === 'pending');
  assert.deepEqual(await h.items(next.base), []);
  assert.equal(historyBuilds(h.repo).length, 1);
});

test('a build whose waiting follow-up is removed is merged without the yes', async (t) => {
  const h = await heldRun(t, { autoMerge: true });
  const [item] = await h.items(h.first.base);
  assert.equal((await h.phone.post(h.first.base, `/api/queue/${item.id}/remove`, {})).status, 200);
  await until('the build merged', () => h.now().state === 'merged', 20000);
  assert.deepEqual(h.now().changes || [], []);
  assert.equal(consented({ home: h.home }), false);
});

async function finishedRun(t, { by, held }) {
  const { root, repo, home } = makeRepo();
  const claude = fakeClaude(root);
  const { phone, open, items } = hosts(t, { root, repo, home, autoMerge: true, claude });
  const { id } = await start({ cwd: repo, request: 'dice', app: 'one', by });
  await (await run({ cwd: repo, id, by, claude, home })).done;
  assert.equal(getBuild(repo, id).by, by);
  fs.writeFileSync(path.join(root, 'queue.json'), JSON.stringify({ items: held.map((text, i) => ({ id: `q-00000${i + 1}`, app: 'one', text, build: id })), yolo: null }));
  const boot = async () => {
    const { server, base } = await open();
    server.adopt();
    return {
      accept: async () => assert.equal((await phone.post(base, '/api/consent', { version }, { 'X-Yolo-Shell': '1' })).status, 200),
      remove: async (n) => assert.equal((await phone.post(base, `/api/queue/q-00000${n}/remove`, {})).status, 200),
      items: async () => (await items(base)).map((i) => [i.text, i.build, i.error]),
    };
  };
  const now = () => { const r = getBuild(repo, id); return [r.state, (r.changes || []).map((c) => c.text)]; };
  return { repo, home, id, boot, now };
}

const settle = (ms = 3000) => new Promise((r) => setTimeout(r, ms));

for (const yes of [true, false]) {
  test(`a host that starts does not take over a build from the terminal that a follow-up is held for, ${yes ? 'accepted' : 'not accepted yet'}`, async (t) => {
    const h = await finishedRun(t, { by: 'laptop', held: ['bigger'] });
    if (!yes) fs.rmSync(consentPath(h.home));
    const host = await h.boot();
    if (!yes) {
      await host.remove(1);
      await host.accept();
    }
    await settle();
    assert.deepEqual(h.now(), ['pending', []], 'only a tap merges it');
    assert.deepEqual(await host.items(), yes ? [['bigger', null, null]] : []);
  });
}

for (const act of ['accept', 'remove']) {
  test(`a waiting build that a session takes over is merged only by a tap, also after the owner's ${act === 'accept' ? 'yes' : 'removal of its follow-up'}`, async (t) => {
    const h = await finishedRun(t, { by: 'launcher', held: ['bigger'] });
    fs.rmSync(consentPath(h.home));
    const host = await h.boot();
    const { worktree } = getBuild(h.repo, h.id);
    write(worktree, 'apps/fake/more.html', 'by the session\n');
    git(worktree, 'add', '-A');
    git(worktree, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'session');
    await ready({ cwd: h.repo, id: h.id, by: 'solo' });
    if (act === 'accept') await host.accept();
    else await host.remove(1);
    await settle();
    assert.deepEqual(h.now(), ['pending', []]);
    assert.deepEqual(await host.items(), act === 'accept' ? [['bigger', null, null]] : [], 'the follow-up is a request of its own again');
  });
}

async function slowDelivery(t, held) {
  const h = await finishedRun(t, { by: 'launcher', held });
  const runner = spawn('/bin/sleep', ['60'], { detached: true, stdio: 'ignore' });
  const end = () => { try { process.kill(-runner.pid, 'SIGKILL'); } catch {} };
  t.after(end);
  const dir = path.join(h.home, '.config', 'yolo', 'runners');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, h.id), String(runner.pid));
  const host = await h.boot();
  await settle(500);
  assert.deepEqual(await host.items(), held.map((text) => [text, h.id, null]), 'the delivery waits for the last runner');
  return { ...h, host, end };
}

for (const left of [[], ['louder']]) {
  test(`a follow-up removed while its delivery waits is not sent, ${left.length ? 'the next one is' : 'and the build goes on'}`, async (t) => {
    const h = await slowDelivery(t, ['bigger', ...left]);
    await h.host.remove(1);
    h.end();
    await until('the build merged', () => h.now()[0] === 'merged', 30000);
    assert.deepEqual(h.now()[1], left);
    assert.deepEqual(await h.host.items(), []);
  });
}

test('a follow-up whose delivery meets a missing record waits with its build until the yes', async (t) => {
  const h = await slowDelivery(t, ['bigger']);
  fs.rmSync(consentPath(h.home));
  h.end();
  await settle();
  assert.deepEqual(h.now(), ['pending', []]);
  assert.deepEqual(await h.host.items(), [['bigger', h.id, CONSENT_DUE]]);
  await h.host.accept();
  await until('the build merged', () => h.now()[0] === 'merged', 30000);
  assert.deepEqual(h.now()[1], ['bigger']);
  assert.deepEqual(await h.host.items(), []);
});

for (const route of ['/api/build', '/api/queue']) {
  test(`a build whose record goes away before its agent starts fails and says why, ${route}`, async (t) => {
    const { root, repo, home } = makeRepo();
    const claude = fakeClaude(root);
    const runWith = { home, get bin() { if (historyBuilds(repo).length) fs.rmSync(consentPath(home), { force: true }); return claude; } };
    const { phone, open } = hosts(t, { root, repo, home, autoMerge: false, runWith });
    const { base } = await open();
    await phone.post(base, route, route === '/api/build' ? { request: 'dice' } : { text: 'dice' });
    assert.deepEqual(historyBuilds(repo).map((r) => [r.state, r.note]), [['failed', CONSENT_DUE]]);
  });
}

test('a build the host would send back waits for the yes and is sent back then', async (t) => {
  const { repo, server, accept } = await host(t);
  const rec = await start({ cwd: repo, request: 'dice', by: 'launcher' });
  transition(repo, rec, { state: 'failed', note: 'taken', taken: ['one'] });
  server.adopt();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(getBuild(repo, rec.id).state, 'failed');
  assert.equal((await accept()).status, 200);
  await until('it was sent back', () => { const r = getBuild(repo, rec.id); return r.state === 'pending' && r.changes?.[0]?.auto === 'taken'; });
});

test('the terminal shows the same words and takes only yes or no', async () => {
  const { title, items, accept } = consentWording();
  const text = consentText();
  for (const words of [title, ...items.flatMap((i) => [i.title, i.text])]) assert.ok(text.split('\n').includes(words), words);
  const say = async (home, answers) => {
    const asked = [];
    const said = [];
    const ok = await askConsent({ home, say: (s) => said.push(s), ask: async (q) => { asked.push(q); return answers[asked.length - 1]; } });
    assert.equal(said.join('\n').trim(), text);
    for (const q of asked) assert.ok(q.startsWith(accept));
    return { ok, asked: asked.length };
  };
  const home = newHome();
  assert.deepEqual(await say(home, ['', 'y', 'ok', 'No']), { ok: false, asked: 4 });
  assert.equal(consentState({ home }).accepted, false);
  assert.ok(!fs.existsSync(consentPath(home)));
  assert.deepEqual(await say(home, ['', ' Yes ']), { ok: true, asked: 2 });
  assert.equal(readConsent({ home }).by, 'terminal');
  assert.equal(consentState({ home }).accepted, true);
  assert.match(consentState({ home }).note, /^accepted in the terminal, /);
  fs.renameSync(consentPath(home), path.join(home, 'moved.json'));
  fs.symlinkSync(path.join(home, 'moved.json'), consentPath(home));
  assert.equal(consentState({ home }).accepted, false);
  assert.match(consentState({ home }).note, /is a link or a folder; remove it/);
});

test('setup asks only a person at a terminal: --yes, --write and an agent without one accept nothing', () => {
  const flags = (...a) => parseArgs(a).flags;
  assert.equal(asksQuestions(flags(), { isTTY: true }), true);
  assert.equal(asksQuestions(flags('--yes'), { isTTY: true }), false);
  assert.equal(asksQuestions(flags('--write'), { isTTY: true }), false);
  assert.equal(asksQuestions(flags(), {}), false);
  const wizard = read('host', 'setup.mjs').split('async function wizard(')[1];
  assert.equal(wizard.split('askConsent(').length, 2);
  assert.match(wizard, /if \(interactive && !consented\(\) && !await askConsent\(/);
  assert.ok(wizard.indexOf('askConsent(') < wizard.indexOf('writeConfig('));
  for (const f of fs.readdirSync(path.join(ROOT, 'host')).filter((f) => f.endsWith('.mjs'))) {
    const n = read('host', f).split('recordConsent(').length - 1;
    assert.equal(n, { 'consent.mjs': 2, 'serve.mjs': 1 }[f] ?? 0, `${f} writes the record`);
  }
});

test('on the phone only the tap accepts: no bridge and no page names it, and the shell waits behind it', () => {
  const shell = (f) => read('Shell', 'Shell', f);
  const files = fs.readdirSync(path.join(ROOT, 'Shell', 'Shell'), { recursive: true }).filter((f) => f.endsWith('.swift'));
  assert.deepEqual(files.filter((f) => /\bConsent\.accept\(\)/.test(shell(f))), ['SceneDelegate.swift']);
  assert.deepEqual(files.filter((f) => /\bConsent\b/.test(shell(f))).sort(), ['Consent.swift', 'LocalApps.swift', 'SceneDelegate.swift']);
  const making = (made) => files.filter((f) => shell(f).includes(made));
  assert.deepEqual(making('ShellViewController()'), ['SceneDelegate.swift']);
  assert.deepEqual(making('WKWebView(frame'), ['ShellViewController.swift'], 'a page made elsewhere could ask for something before the risks are accepted');
  assert.match(shell('SceneDelegate.swift'), /rootViewController = Consent\.accepted \? ShellViewController\(\) : Self\.consentScreen\(in: window\)/);
  for (const f of fs.readdirSync(path.join(ROOT, 'host', 'launcher')).filter((f) => f.endsWith('.js'))) assert.doesNotMatch(read('host', 'launcher', f), /api\/consent/, f);
  assert.match(shell('bridges/PrefsBridge.swift'), /return "prefs\." \+ key/, 'an app cannot name the key the acceptance is under');
});

test('a build can neither read nor write the record', () => {
  assert.equal(consentPath('/h'), '/h/.config/yolo/consent.json');
  const { permissions, sandbox } = JSON.parse(read('deploy', 'agent-settings.json'));
  assert.ok(permissions.deny.includes('Read(~/.config/yolo/**)') && permissions.deny.includes('Edit(~/.config/yolo/**)'));
  assert.ok(sandbox.filesystem.denyRead.includes('~/.config/yolo') && sandbox.filesystem.denyWrite.includes('~/.config/yolo'));
  assert.doesNotMatch(read('host', 'consent.mjs'), /process\.env/, 'no variable moves the record somewhere a build can write');
});
