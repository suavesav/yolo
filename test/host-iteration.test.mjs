import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../host/serve.mjs';
import { start, drop, transition, getBuild, logPath } from '../host/build.mjs';
import { closeBuilds, closeServers, tempDir } from './lifecycle.mjs';
import { accepted } from './accepted.mjs';

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');

const buildMjs = fileURLToPath(new URL('../host/build.mjs', import.meta.url));
let tmp, repo, store, tokenPath, token, savedHome, savedClaude;
const servers = [];

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WAIT = 120000;
const dropped = (e) => e instanceof TypeError && e.message === 'fetch failed';

async function host(opts = {}) {
  const posts = [];
  const s = createServer({
    appsDir: path.join(repo, 'apps'), repoDir: repo, tokenPath, editLock: false, queuePoll: 100,
    tailnet: { owner: async () => 'me@example.com', login: async () => null },
    notifyUrl: 'http://notify.test/api/notify', fetchImpl: async (url, init) => { posts.push(JSON.parse(init.body)); return { ok: true, status: 202 }; },
    ...opts,
  });
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const call = (p, body, headers = { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}` }) => fetch(base + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}),
  });
  const read = async (p) => (await fetch(base + p)).json();
  const record = async (id) => (await read('/api/history')).find((b) => b.id === id);
  const until = async (what, fn, ms = WAIT) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      let v = null;
      try { v = await fn(); } catch (e) { if (!dropped(e)) throw e; }
      if (v) return v;
      await sleep(100);
    }
    assert.fail(`timed out: ${what}`);
  };
  const state = (id, want) => until(`${id} ${want}`, async () => { const r = await record(id); return r && r.state === want ? r : null; });
  const idle = () => until('host idle', async () => !(await read('/api/deploy')).busy);
  return { s, base, call, read, record, until, state, idle, posts };
}

function fakeClaude({ hold = null, ask = false } = {}) {
  const file = path.join(tmp, `claude-${crypto.randomBytes(4).toString('hex')}`);
  fs.writeFileSync(file, `#!/bin/sh
SID=; P=
while [ $# -gt 0 ]; do [ "$1" = -p ] && P=$2; [ "$1" = --session-id ] && SID=$2; [ "$1" = --resume ] && SID=$2; shift; done
${hold ? `while [ -d "${path.dirname(hold)}" ] && [ ! -f "${hold}" ]; do sleep 0.1; done` : ''}
LINE=$(printf '%s\\n' "$P" | head -1)
${ask ? `case "$LINE" in Answer*) ;; *)
  printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"QUESTION: Which color?\\nOPTION: Red\\nOPTION: Blue"}]}}'
  echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
  exit 0;;
esac` : ''}
echo "$LINE" >> apps/one/log.txt
git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`, { mode: 0o755 });
  return file;
}

const records = (id) => fs.readFileSync(store, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.id === id);

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-iter-'));
  tokenPath = path.join(tmp, 'host-token');
  token = `tok-${crypto.randomBytes(16).toString('hex')}`;
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  repo = path.join(tmp, 'repo');
  git(tmp, 'init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\nyolo.config.json\n');
  store = path.join(repo, 'gitdir', 'builds.jsonl');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node -e 0' } }));
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'), 'BRIEF\n');
  fs.mkdirSync(path.join(repo, 'apps', 'one'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'index.html'), '<h1>one</h1>');
  fs.writeFileSync(path.join(repo, 'apps', 'one', 'manifest.json'), JSON.stringify({ name: 'One' }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  savedHome = process.env.HOME;
  savedClaude = process.env.YOLO_CLAUDE;
  process.env.HOME = path.join(tmp, 'home');
  accepted(process.env.HOME);
  process.env.YOLO_CLAUDE = fakeClaude();
});

afterEach(async () => {
  closeServers(servers);
  await closeBuilds(repo);
});

after(() => {
  process.env.HOME = savedHome;
  if (savedClaude === undefined) delete process.env.YOLO_CLAUDE;
  else process.env.YOLO_CLAUDE = savedClaude;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const pageData = async (base) => JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(await (await fetch(base + '/')).text())[1]);

test('the launcher page bakes the configured agent', async () => {
  const h = await host({ soloUrl: '' });
  const d = await pageData(h.base);
  assert.equal(d.solo, null);
  assert.equal(d.agent, 'claude');
  const conf = { server: 'http://mac.tail1234.ts.net:4790/', team: 'ABCDE12345', bundleId: 'yolo.alice', agent: 'codex' };
  fs.writeFileSync(path.join(repo, 'yolo.config.json'), JSON.stringify(conf));
  try {
    assert.equal((await pageData(h.base)).agent, 'codex');
    fs.writeFileSync(path.join(repo, 'yolo.config.json'), '{nope');
    assert.equal((await pageData(h.base)).agent, 'claude', 'a config that does not parse reads as the default');
  } finally { fs.rmSync(path.join(repo, 'yolo.config.json'), { force: true }); }
});

test('the launcher page bakes the agents a new build may run, the configured one first', async () => {
  const fake = fakeClaude();
  const h = await host({ soloUrl: '', runWith: { bin: fake, home: process.env.HOME } });
  let d = await pageData(h.base);
  assert.equal(d.agent, 'claude');
  assert.deepEqual(d.agents, ['claude', 'codex']);
  const conf = { server: 'http://mac.tail1234.ts.net:4790/', team: 'ABCDE12345', bundleId: 'yolo.alice', agent: 'codex' };
  fs.writeFileSync(path.join(repo, 'yolo.config.json'), JSON.stringify(conf));
  try {
    d = await pageData(h.base);
    assert.equal(d.agent, 'codex');
    assert.deepEqual(d.agents, ['codex', 'claude']);
  } finally { fs.rmSync(path.join(repo, 'yolo.config.json'), { force: true }); }
  const plain = await host({ soloUrl: '' });
  assert.match(JSON.stringify((await pageData(plain.base)).agents), /^\["claude"(,"codex")?\]$/);
});

test('the run routes refuse a bad effort, ask, build, agent or attach', async () => {
  const h = await host({ autoMerge: false, soloUrl: '' });
  for (const [p, body, why] of [
    ['/api/build', { request: 'x', agent: 'gpt' }, 'bad agent'],
    ['/api/build', { request: 'x', attach: ['../../x.jpg'] }, 'bad attach'],
    ['/api/build/nope-0000/continue', { text: 'x', attach: ['0123456789abcdef.gif'] }, 'bad attach'],
    ['/api/queue', { text: 'x', agent: 'gpt' }, 'bad agent'],
    ['/api/build', { request: 'x', effort: 'huge' }, 'bad effort'],
    ['/api/build', { request: 'x', ask: 'yes' }, 'bad ask'],
    ['/api/build/nope-0000/continue', { text: 'x', effort: 'max!' }, 'bad effort'],
    ['/api/build/nope-0000/rebase', { effort: 1 }, 'bad effort'],
    ['/api/build/nope-0000/retry', { effort: 'huge' }, 'bad effort'],
    ['/api/queue', { text: 'x', effort: 'huge' }, 'bad effort'],
    ['/api/queue', { text: 'x', ask: 1 }, 'bad ask'],
    ['/api/queue', { text: 'x', build: 'Bad Id' }, 'bad build'],
  ]) {
    const r = await h.call(p, body);
    assert.equal(r.status, 400, `${p} ${JSON.stringify(body)}`);
    assert.equal((await r.json()).error, why);
  }
  assert.deepEqual(await h.read('/api/queue'), { items: [], yolo: null, appsLocked: false });
});

test('stop: refused unless building; kills the run, keeps the session, frees held items, pushes nothing', async () => {
  const h = await host({ autoMerge: false });
  assert.equal((await h.call('/api/build/nope-0000/stop', {}, { Authorization: `Bearer ${token}` })).status, 403);
  assert.equal((await h.call('/api/build/nope-0000/stop', {}, { 'X-Yolo-Build': '1' })).status, 401);
  assert.equal((await h.call('/api/build/nope-0000/stop')).status, 404);
  assert.equal((await fetch(h.base + '/api/build/nope-0000/stop')).status, 405);
  const idle = await start({ cwd: repo, request: 'not running' });
  const nr = await h.call(`/api/build/${idle.id}/stop`);
  assert.equal(nr.status, 409);
  assert.deepEqual(await nr.json(), { ok: false, error: 'not building' });
  await drop({ cwd: repo, id: idle.id });

  process.env.YOLO_CLAUDE = fakeClaude({ hold: path.join(tmp, 'hold-stop') });
  const b = (await (await h.call('/api/build', { request: 'stop me', app: 'one', model: 'sonnet', effort: 'low' })).json()).build;
  assert.deepEqual([b.state, b.model, b.effort, b.ask], ['building', 'sonnet', 'low', false]);
  await h.until('agent pid', () => getBuild(repo, b.id).agentPid);
  const held = (await (await h.call('/api/queue', { text: 'later', app: 'one', build: b.id })).json()).item;
  assert.equal(held.build, b.id);
  const r = await h.call(`/api/build/${b.id}/stop`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.build.state, 'failed');
  assert.equal(j.build.note, 'Stopped');
  assert.equal(j.build.session, b.session);
  const loose = await h.until('held item freed', async () => (await h.read('/api/queue')).items.find((i) => i.id === held.id && i.build === null));
  assert.equal(loose.text, 'later');
  await h.idle();
  await sleep(300);
  assert.equal((await h.record(b.id)).note, 'Stopped');
  assert.deepEqual(h.posts, [], 'a stop is not pushed');
  assert.equal((await h.call(`/api/queue/${held.id}/remove`)).status, 200);
  assert.equal((await h.call(`/api/build/${b.id}/drop`)).status, 200);
});

test('retry: a failed run runs its last prompt again through the route, with no new entry', async () => {
  process.env.YOLO_CLAUDE = fakeClaude();
  const h = await host({ autoMerge: false });
  const bad = { bin: path.join(tmp, 'no-such-agent'), home: process.env.HOME };
  const h1 = await host({ autoMerge: false, runWith: bad });
  const b = (await (await h1.call('/api/build', { request: 'retry me', app: 'one' })).json()).build;
  const failed = await h1.state(b.id, 'failed');
  assert.equal(failed.session, null);
  await h1.idle();
  const r = await h.call(`/api/build/${b.id}/retry`, { effort: 'low' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.build.state, 'building');
  assert.equal(j.build.effort, 'low');
  const done = await h.state(b.id, 'pending');
  assert.deepEqual(done.changes, [], 'a retry adds no entry');
  assert.match(done.session, /^[0-9a-f-]{36}$/);
  assert.match(fs.readFileSync(logPath(repo, b.id), 'utf8'), /-p retry me\n/);
  const again = await h.call(`/api/build/${b.id}/retry`);
  assert.equal(again.status, 409);
  assert.match((await again.json()).error, /retry needs failed/);
  await h.idle();
  assert.equal((await h.call(`/api/build/${b.id}/drop`)).status, 200);
});

test('a follow-up held while building goes to the same session before the auto-merge', async () => {
  const h = await host();
  assert.equal((await h.call('/api/settings/merge', { auto: true })).status, 200);
  const hold = path.join(tmp, 'hold-follow-up');
  process.env.YOLO_CLAUDE = fakeClaude({ hold });
  const b = (await (await h.call('/api/build', { request: 'first', app: 'one' })).json()).build;
  const q = await (await h.call('/api/queue', { text: 'second', app: 'one', build: b.id, effort: 'low' })).json();
  assert.equal(q.build, null);
  assert.equal(q.item.build, b.id);
  assert.deepEqual((await h.read('/api/queue')).items.map((i) => [i.text, i.build, i.effort]), [['second', b.id, 'low']]);
  fs.writeFileSync(hold, '');
  const merged = await h.state(b.id, 'merged');
  await h.idle();
  assert.deepEqual((await h.read('/api/queue')).items, []);
  const recs = records(b.id);
  const at = recs.findIndex((r) => r.state === 'merged');
  const runs = [...new Set(recs.slice(0, at).filter((r) => r.state === 'building').map((r) => r.started))];
  assert.equal(runs.length, 2, 'two runs before the merge');
  assert.ok(recs.findIndex((r) => r.state === 'building' && r.started === runs[1]) > recs.findIndex((r) => r.state === 'pending'), 'the second run followed the first one\'s end');
  assert.deepEqual(merged.changes.map((c) => c.text), ['second']);
  assert.equal(merged.effort, 'low');
  assert.ok(fs.readFileSync(path.join(repo, 'apps', 'one', 'log.txt'), 'utf8').endsWith('first\nsecond\n'));
  await h.until('the merge pushed', () => h.posts.length >= 1);
  await sleep(200);
  assert.deepEqual(h.posts.map((p) => p.id), [`yolo-${b.id}-merged`], 'the first run end is neither merged nor pushed');
});

test('a held item waits while its build runs and joins its lane once the build is closed', async () => {
  const queuePath = path.join(tmp, 'conf-held', 'queue.json');
  const holder = await start({ cwd: repo, request: 'lane holder', app: 'one' });
  const other = await start({ cwd: repo, request: 'bee thing' });
  transition(repo, other, { state: 'building', pid: null, agentPid: null, started: new Date().toISOString() });
  fs.mkdirSync(path.dirname(queuePath), { recursive: true });
  fs.writeFileSync(queuePath, JSON.stringify({ items: [{ id: 'q-aaaaaa', app: 'one', text: 'held text', model: null, effort: 'high', ask: false, build: other.id, at: new Date().toISOString() }], yolo: null }));
  const h = await host({ autoMerge: false, queuePath, queuePoll: 60000 });
  assert.deepEqual(await h.s.pump(), []);
  assert.equal((await h.read('/api/queue')).items[0].build, other.id, 'still held while building');
  transition(repo, getBuild(repo, other.id), { state: 'dropped' });
  assert.deepEqual(await h.s.pump(), [], 'the lane is busy with the holder');
  const [item] = (await h.read('/api/queue')).items;
  assert.deepEqual([item.id, item.build, item.effort], ['q-aaaaaa', null, 'high']);
  assert.equal(JSON.parse(fs.readFileSync(queuePath, 'utf8')).items[0].build, null);
  assert.equal((await h.call('/api/queue/q-aaaaaa/remove')).status, 200);
  await drop({ cwd: repo, id: holder.id });
});

test('a question: the run ends asking and is pushed; the answer resumes the session', async () => {
  const h = await host({ autoMerge: false });
  process.env.YOLO_CLAUDE = fakeClaude({ ask: true });
  const b = (await (await h.call('/api/build', { request: 'colors', app: 'one', ask: true })).json()).build;
  assert.equal(b.ask, true);
  const asked = await h.state(b.id, 'asking');
  assert.deepEqual([asked.question.q, asked.question.options], ['Which color?', ['Red', 'Blue']]);
  await h.until('question pushed', () => h.posts.length > 0);
  assert.deepEqual(h.posts[0], { id: `yolo-${b.id}-asking`, title: 'Question: one', body: 'Which color?', tag: `yolo-${b.id}`, urgent: false });
  assert.ok((await h.read('/api/builds')).some((r) => r.id === b.id), 'asking is open');
  assert.equal((await h.call(`/api/build/${b.id}/merge`)).status, 409);
  const c = await h.call(`/api/build/${b.id}/continue`, { text: 'Red' });
  assert.equal(c.status, 200);
  const cont = (await c.json()).build;
  assert.equal(cont.state, 'building');
  assert.equal(cont.question, null);
  await h.state(b.id, 'pending');
  assert.equal(fs.readFileSync(path.join(b.worktree, 'apps', 'one', 'log.txt'), 'utf8').trim().split('\n').at(-1), 'Answer to your question: Red');
  await h.idle();
  assert.equal((await h.call(`/api/build/${b.id}/drop`)).status, 200);
});

function openStream(url, headers = {}) {
  const ac = new AbortController();
  const got = [];
  const s = { got, ended: false, abort: () => ac.abort() };
  s.done = fetch(url, { headers, signal: ac.signal }).then(async (res) => {
    s.res = res;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const f = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (f.startsWith('data: ')) got.push(JSON.parse(f.slice(6)));
        }
      }
    } catch {}
    s.ended = true;
  }).catch(() => { s.ended = true; });
  s.until = async (what, pred, ms = WAIT) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (pred(got)) return got; await sleep(50); }
    assert.fail(`timed out: ${what}; got ${JSON.stringify(got)}`);
  };
  return s;
}

const J = (o) => JSON.stringify(o);
const HEAD = '--- 2026-12-09T10:00:00.000Z claude -p SECRET';

test('the stream: lines, then the state, then end for a finished build', async () => {
  const h = await host({ autoMerge: false });
  assert.equal((await fetch(h.base + '/api/build/nope-0000/stream')).status, 404);
  const rec = await start({ cwd: repo, request: 'streamed' });
  const log = logPath(repo, rec.id);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, [
    HEAD,
    J({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }, { type: 'tool_use', name: 'Edit', input: { file_path: `${rec.worktree}/apps/one/index.html` } }] } }),
    J({ type: 'result', subtype: 'success', duration_ms: 3000 }),
  ].join('\n') + '\n');
  transition(repo, rec, { state: 'failed', note: 'boom' });
  const r = await fetch(h.base + `/api/build/${rec.id}/stream`, { headers: { Origin: 'yolo://local' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/event-stream');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('access-control-allow-origin'), 'yolo://local');
  const frames = (await r.text()).split('\n\n').filter(Boolean).map((f) => JSON.parse(f.replace(/^data: /, '')));
  assert.deepEqual(frames, [
    { t: 'line', kind: 'note', text: 'Run started' },
    { t: 'line', kind: 'text', text: 'hello' },
    { t: 'line', kind: 'tool', text: 'Edit apps/one/index.html' },
    { t: 'line', kind: 'result', text: 'Done, 3 s' },
    { t: 'state', state: 'failed', note: 'boom' },
    { t: 'end' },
  ]);
  await drop({ cwd: repo, id: rec.id });
});

test('the stream follows a growing log, carries a partial line, and ends with the run', async () => {
  const h = await host({ autoMerge: false });
  const rec = await start({ cwd: repo, request: 'live one' });
  const log = logPath(repo, rec.id);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, `${HEAD}\n`);
  transition(repo, rec, { state: 'building', pid: null, agentPid: null, started: new Date().toISOString() });
  const s = openStream(h.base + `/api/build/${rec.id}/stream`);
  try {
    await s.until('header and state', (g) => g.length >= 2);
    assert.deepEqual(s.got, [{ t: 'line', kind: 'note', text: 'Run started' }, { t: 'state', state: 'building', note: null }]);
    const line = J({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { description: 'Run the tests' } }] } });
    fs.appendFileSync(log, line.slice(0, 30));
    await sleep(1200);
    assert.equal(s.got.length, 2, 'half a line sends nothing');
    fs.appendFileSync(log, `${line.slice(30)}\n${HEAD}\n`);
    await s.until('the joined line', (g) => g.length >= 4);
    assert.deepEqual(s.got.slice(2), [{ t: 'line', kind: 'tool', text: 'Bash Run the tests' }, { t: 'line', kind: 'note', text: 'Run resumed' }]);
    transition(repo, getBuild(repo, rec.id), { state: 'pending' });
    await s.until('end', (g) => g.at(-1)?.t === 'end');
    assert.deepEqual(s.got.slice(4), [{ t: 'state', state: 'pending', note: null }, { t: 'end' }]);
    await s.done;
    assert.equal(s.ended, true);
  } finally { s.abort(); }
  await drop({ cwd: repo, id: rec.id });
});
