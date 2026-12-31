import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const trustDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-lock-trust-')));
process.env.YOLO_TRUST_FILE = path.join(trustDir, 'trusted-main.json');
const { start, ready, merge, drop, getBuild, mergeLockPath, BuildError } = await import('../host/build.mjs');
const { createServer } = await import('../host/serve.mjs');
const { stateLabel } = await import('../host/launcher/model.js');

const roots = [trustDir];
const servers = [];
after(() => {
  for (const s of servers) s.close();
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function commit(dir, file, content, msg = `edit ${file}`) {
  const p = path.join(dir, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', msg);
}

function makeRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-lock-')));
  roots.push(root);
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo]);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  commit(repo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: 'node -e 0' } }), 'init');
  commit(repo, 'docs/BUILD-BRIEF.md', 'BRIEF\n', 'brief');
  return repo;
}

async function appBuild(repo, name) {
  const rec = await start({ cwd: repo, request: name, app: name });
  commit(rec.worktree, `apps/${name}/index.html`, `${name}\n`);
  return ready({ cwd: repo, id: rec.id });
}

const hold = (repo) => fs.writeFileSync(mergeLockPath(repo), JSON.stringify({ pid: process.pid, id: 'other', at: new Date().toISOString() }));
const settled = async (p, ms = 400) => Promise.race([p.then(() => 'done', () => 'failed'), sleep(ms).then(() => 'waiting')]);

test('three app builds merged at once all land, and the lock is gone after', async () => {
  const repo = makeRepo();
  const recs = [await appBuild(repo, 'one'), await appBuild(repo, 'two'), await appBuild(repo, 'three')];
  const out = await Promise.all(recs.map((r) => merge({ cwd: repo, id: r.id })));
  assert.deepEqual(out.map((r) => r.state), ['merged', 'merged', 'merged']);
  for (const n of ['one', 'two', 'three']) assert.equal(fs.readFileSync(path.join(repo, 'apps', n, 'index.html'), 'utf8'), `${n}\n`);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.ok(!fs.existsSync(mergeLockPath(repo)));
});

test('a merge waits for a held lock and gives up at lockWait, leaving the build pending', async () => {
  const repo = makeRepo();
  const rec = await appBuild(repo, 'one');
  hold(repo);
  await assert.rejects(merge({ cwd: repo, id: rec.id, lockWait: 600 }), (e) => e instanceof BuildError && e.code === 'locked' && /another merge is still running/.test(e.message));
  assert.equal(getBuild(repo, rec.id).state, 'pending');
  assert.ok(fs.existsSync(mergeLockPath(repo)), 'another merge\'s lock is not removed');
  fs.rmSync(mergeLockPath(repo));
  assert.equal((await merge({ cwd: repo, id: rec.id })).state, 'merged');
});

test('a lock whose process is gone, or that was never written, is taken over', async () => {
  const repo = makeRepo();
  const a = await appBuild(repo, 'one');
  const gone = spawnSync(process.execPath, ['-e', '0']).pid;
  fs.writeFileSync(mergeLockPath(repo), JSON.stringify({ pid: gone, id: 'dead', at: 'x' }));
  assert.equal((await merge({ cwd: repo, id: a.id, lockWait: 2000 })).state, 'merged');
  const b = await appBuild(repo, 'two');
  fs.writeFileSync(mergeLockPath(repo), '');
  const old = new Date(Date.now() - 60 * 1000);
  fs.utimesSync(mergeLockPath(repo), old, old);
  assert.equal((await merge({ cwd: repo, id: b.id, lockWait: 2000 })).state, 'merged');
  assert.ok(!fs.existsSync(mergeLockPath(repo)));
});

test('a waiting merge ends when its build is dropped or tested again, and a paused one does not take a free lock', async () => {
  const repo = makeRepo();
  const a = await appBuild(repo, 'one');
  const b = await appBuild(repo, 'two');
  const c = await appBuild(repo, 'three');
  hold(repo);
  let pause = true;
  let locked = 0;
  const ma = merge({ cwd: repo, id: a.id, paused: () => pause, onLock: () => { locked += 1; } });
  const mb = merge({ cwd: repo, id: b.id });
  const mc = merge({ cwd: repo, id: c.id });
  await drop({ cwd: repo, id: b.id, by: 'laptop' });
  await assert.rejects(mb, /is dropped/);
  commit(c.worktree, 'apps/three/more.js', 'more\n');
  await ready({ cwd: repo, id: c.id });
  await assert.rejects(mc, /changed while it waited to merge/);
  fs.rmSync(mergeLockPath(repo));
  assert.equal(await settled(ma, 800), 'waiting', 'the lock is free and the paused merge leaves it');
  assert.ok(!fs.existsSync(mergeLockPath(repo)));
  assert.equal(locked, 0);
  pause = false;
  assert.equal((await ma).state, 'merged');
  assert.equal(locked, 1);
  assert.equal((await merge({ cwd: repo, id: c.id })).state, 'merged');
});

test('a paused merge whose build changed meanwhile does not merge it', async () => {
  const repo = makeRepo();
  const a = await appBuild(repo, 'one');
  let pause = true;
  const ma = merge({ cwd: repo, id: a.id, paused: () => pause });
  assert.equal(await settled(ma, 300), 'waiting');
  await drop({ cwd: repo, id: a.id, by: 'laptop' });
  pause = false;
  await assert.rejects(ma, /is dropped/);
  assert.ok(!fs.existsSync(path.join(repo, 'apps', 'one')));
});

test('a lock older than any merge runs is taken over though its process lives, under the takeover guard', async () => {
  const repo = makeRepo();
  const a = await appBuild(repo, 'one');
  hold(repo);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(mergeLockPath(repo), old, old);
  fs.writeFileSync(`${mergeLockPath(repo)}.takeover`, '1');
  const ma = merge({ cwd: repo, id: a.id, lockWait: 5000 });
  assert.equal(await settled(ma, 600), 'waiting');
  fs.rmSync(`${mergeLockPath(repo)}.takeover`);
  assert.equal((await ma).state, 'merged');
  assert.ok(!fs.existsSync(`${mergeLockPath(repo)}.takeover`));
});

test('a merge that fails releases the lock', async () => {
  const repo = makeRepo();
  const rec = await appBuild(repo, 'one');
  commit(repo, 'apps/one/index.html', 'main\n', 'main writes the same file');
  await assert.rejects(merge({ cwd: repo, id: rec.id }), /conflicts/);
  assert.equal(getBuild(repo, rec.id).state, 'needs-rebase');
  assert.ok(!fs.existsSync(mergeLockPath(repo)));
});

test('stateLabel reads Merging for a pending build the host is merging', () => {
  assert.equal(stateLabel({ state: 'pending', merging: true }), 'Merging');
  assert.equal(stateLabel({ state: 'pending' }), 'Ready to merge');
  assert.equal(stateLabel({ state: 'needs-rebase', merging: true }), 'Needs rebase');
});

let tokenPath;
let token;
before(() => {
  tokenPath = path.join(trustDir, 'host-token');
  token = `tok-${crypto.randomBytes(16).toString('hex')}`;
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
});

async function host(repo) {
  const s = createServer({ appsDir: path.join(repo, 'apps'), repoDir: repo, autoMerge: false, tokenPath, tailnet: { owner: async () => 'me@example.com', login: async () => null } });
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'X-Yolo-Build': '1', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const read = async (p) => (await fetch(base + p)).json();
  const until = async (what, fn, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await sleep(50);
    }
    assert.fail(`timed out: ${what}`);
  };
  return { post, read, until };
}

test('merge taps for three builds at once all answer merged', async () => {
  const repo = makeRepo();
  const recs = [await appBuild(repo, 'one'), await appBuild(repo, 'two'), await appBuild(repo, 'three')];
  const h = await host(repo);
  const out = await Promise.all(recs.map((r) => h.post(`/api/build/${r.id}/merge`)));
  assert.deepEqual(out.map((r) => r.status), [200, 200, 200]);
  for (const r of out) assert.equal((await r.json()).build.state, 'merged');
  assert.deepEqual(await h.read('/api/builds'), []);
  assert.equal((await h.read('/api/deploy')).busy, false);
});

test('a waiting tap shows as merging, holds the restart, refuses a second tap, and gives way to a drop', async () => {
  const repo = makeRepo();
  const a = await appBuild(repo, 'one');
  const b = await appBuild(repo, 'two');
  const h = await host(repo);
  hold(repo);
  const ta = h.post(`/api/build/${a.id}/merge`);
  const tb = h.post(`/api/build/${b.id}/merge`);
  const open = await h.until('both merging', async () => { const l = await h.read('/api/builds'); return l.every((r) => r.merging) ? l : null; });
  assert.deepEqual(open.map((r) => [r.id, r.merging]).sort(), [[a.id, true], [b.id, true]].sort());
  assert.equal((await h.read('/api/history')).find((r) => r.id === a.id).merging, true);
  assert.equal((await h.read('/api/deploy')).busy, true);
  const again = await h.post(`/api/build/${a.id}/merge`);
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), { ok: false, error: 'merging' });
  const bad = await h.post(`/api/build/${a.id}/continue`, { text: '' });
  assert.ok([400, 409].includes(bad.status), `refused: ${bad.status}`);
  const d = await h.post(`/api/build/${b.id}/drop`);
  assert.equal(d.status, 200);
  const rb = await tb;
  assert.equal(rb.status, 409);
  assert.match((await rb.json()).error, /is dropped/);
  fs.rmSync(mergeLockPath(repo));
  const ra = await ta;
  assert.equal(ra.status, 200);
  assert.equal((await ra.json()).build.state, 'merged');
  assert.equal((await h.read('/api/deploy')).busy, false);
  assert.ok(!('merging' in ((await h.read('/api/history')).find((r) => r.id === a.id))));
});

test('a drop and a merge tap sent together never both act on the build', async () => {
  const repo = makeRepo();
  const h = await host(repo);
  for (const name of ['one', 'two', 'three', 'four']) {
    const rec = await appBuild(repo, name);
    const [d, m] = await Promise.all([h.post(`/api/build/${rec.id}/drop`), h.post(`/api/build/${rec.id}/merge`)]);
    const [dj, mj] = [await d.json(), await m.json()];
    const state = getBuild(repo, rec.id).state;
    if (d.status === 200) {
      assert.equal(state, 'dropped');
      assert.equal(m.status, 409);
      assert.match(mj.error, /^busy$|is dropped/, mj.error);
      assert.ok(!fs.existsSync(path.join(repo, 'apps', name)));
    } else {
      assert.equal(state, 'merged');
      assert.equal(m.status, 200);
      assert.match(dj.error, /merging|busy|is merged/, dj.error);
    }
  }
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('once a merge holds the lock, a drop of that build answers merging', async () => {
  const repo = makeRepo();
  commit(repo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: 'sleep 2' } }), 'slow tests');
  const a = await appBuild(repo, 'one');
  commit(repo, 'host/x.mjs', 'x\n', 'platform moved');
  const h = await host(repo);
  const ta = h.post(`/api/build/${a.id}/merge`);
  await h.until('lock held', () => fs.existsSync(mergeLockPath(repo)));
  const d = await h.post(`/api/build/${a.id}/drop`);
  assert.equal(d.status, 409);
  assert.deepEqual(await d.json(), { ok: false, error: 'merging' });
  const c = await h.post(`/api/build/${a.id}/continue`, { text: 'more' });
  assert.equal(c.status, 409);
  const r = await ta;
  assert.equal(r.status, 200);
  assert.equal((await r.json()).build.state, 'merged');
});
