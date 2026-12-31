import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BuildError, start, ready, drop, list, setNote, readBuilds, openBuilds, historyBuilds, logPath, getBuild, transition } from '../host/build.mjs';
import { deployFor, installPhone } from '../host/deploy.mjs';
import { merge, commit, makeRepo, lines, pendingBuild } from './build-fixture.mjs';

test('readBuilds keeps the last line per id; openBuilds excludes merged and dropped', async () => {
  const { repo, store } = makeRepo();
  const a = await start({ cwd: repo, request: 'alpha' });
  const b = await start({ cwd: repo, request: 'beta' });
  const c = await start({ cwd: repo, request: 'gamma' });
  commit(a.worktree, 'apps/alpha/index.html', 'a');
  await ready({ cwd: repo, id: a.id });
  commit(b.worktree, 'apps/beta/index.html', 'b');
  await ready({ cwd: repo, id: b.id });
  await drop({ cwd: repo, id: c.id });
  await merge({ cwd: repo, id: b.id });

  const all = readBuilds(repo);
  assert.equal(all.size, 3);
  assert.equal(all.get(a.id).state, 'pending');
  assert.equal(all.get(b.id).state, 'merged');
  assert.equal(all.get(c.id).state, 'dropped');
  assert.ok(lines(store).length > 3);

  const open = openBuilds(repo);
  assert.deepEqual(open.map((r) => r.id), [a.id]);
  assert.deepEqual(open[0].preview, [`/preview/${a.id}/a/alpha/`]);
  assert.deepEqual(list({ cwd: repo }), open);
});

test('readBuilds gives a record from before app, changes, started, built, phases and testSecs the full shape', () => {
  const { repo, store } = makeRepo();
  fs.writeFileSync(store, JSON.stringify({ id: 'old-0000', slug: 'old', state: 'pending', at: '2026-10-01T00:00:00.000Z' }) + '\n');
  const r = getBuild(repo, 'old-0000');
  assert.equal(r.app, null);
  assert.deepEqual(r.changes, []);
  assert.equal(r.started, null);
  assert.equal(r.built, null);
  assert.equal(r.commit, null);
  assert.equal(r.restore, null);
  assert.equal(r.tested, null);
  assert.equal(r.testedOn, null);
  assert.deepEqual(r.phases, {});
  assert.equal(r.testSecs, null);
});

test('historyBuilds lists every state, newest first, up to the limit', async () => {
  const { repo, store } = makeRepo();
  const a = await start({ cwd: repo, request: 'alpha' });
  const b = await start({ cwd: repo, request: 'beta' });
  const c = await start({ cwd: repo, request: 'gamma' });
  commit(b.worktree, 'apps/beta/index.html', 'b');
  await ready({ cwd: repo, id: b.id });
  await merge({ cwd: repo, id: b.id });
  await drop({ cwd: repo, id: c.id });
  const stamp = { [a.id]: '2026-10-01T00:00:00.000Z', [b.id]: '2026-10-02T00:00:00.000Z', [c.id]: '2026-10-03T00:00:00.000Z' };
  const last = [...readBuilds(repo).values()].map((r) => JSON.stringify({ ...r, at: stamp[r.id] }));
  fs.appendFileSync(store, last.join('\n') + '\n');
  const all = historyBuilds(repo);
  assert.deepEqual(all.map((r) => r.id), [c.id, b.id, a.id]);
  assert.deepEqual(all.map((r) => r.state), ['dropped', 'merged', 'requested']);
  assert.deepEqual(all[1].preview, [`/preview/${b.id}/a/beta/`]);
  assert.deepEqual(historyBuilds(repo, { limit: 2 }).map((r) => r.id), [c.id, b.id]);
  assert.deepEqual(historyBuilds(repo, { limit: 0 }), []);
});

test('logPath is the run log under the common dir and refuses a bad id', () => {
  const { repo } = makeRepo();
  assert.equal(logPath(repo, 'tip-ab12'), path.join(repo, 'gitdir', 'builds', 'tip-ab12.log'));
  for (const bad of ['../x', 'a/b', 'A', '', 'x.log', undefined]) {
    assert.throws(() => logPath(repo, bad), (e) => e instanceof BuildError, String(bad));
  }
});

test('readBuilds skips malformed lines', async () => {
  const { repo, store } = makeRepo();
  const a = await start({ cwd: repo, request: 'alpha' });
  fs.appendFileSync(store, 'not json\n\n{"no":"id"}\n');
  assert.deepEqual([...readBuilds(repo).keys()], [a.id]);
});

test('readBuilds on a repo with no store is empty', () => {
  const { repo } = makeRepo();
  assert.equal(readBuilds(repo).size, 0);
  assert.deepEqual(openBuilds(repo), []);
});

test('getBuild throws BuildError unknown', () => {
  const { repo } = makeRepo();
  assert.throws(() => getBuild(repo, 'nope-0000'), (e) => e instanceof BuildError && e.code === 'unknown');
});

test('deployFor installs on Shell and restarts on host', () => {
  assert.deepEqual(deployFor(['apps', 'changelog']), { install: false, restart: false });
  assert.deepEqual(deployFor(['Shell']), { install: true, restart: false });
  assert.deepEqual(deployFor(['README.md', 'Shell', 'host']), { install: true, restart: true });
  assert.deepEqual(deployFor(undefined), { install: false, restart: false });
});

test('installPhone resolves ok, or failed with the output tail', async () => {
  const { root } = makeRepo();
  const log = path.join(root, 'logs', 'i.log');
  const good = path.join(root, 'good.sh');
  const bad = path.join(root, 'bad.sh');
  fs.writeFileSync(good, '#!/bin/sh\necho built\n', { mode: 0o755 });
  fs.writeFileSync(bad, '#!/bin/sh\necho "no paired iPhone" >&2\nexit 3\n', { mode: 0o755 });
  assert.deepEqual(await installPhone({ repoDir: root, log, script: good }), { ok: true, note: null });
  const r = await installPhone({ repoDir: root, log, script: bad });
  assert.equal(r.ok, false);
  assert.match(r.note, /install exited 3\nno paired iPhone/);
  assert.match(fs.readFileSync(log, 'utf8'), /built[\s\S]*no paired iPhone/);
  const missing = await installPhone({ repoDir: root, log, script: path.join(root, 'nope.sh') });
  assert.equal(missing.ok, false);
});

test('installPhone times out and kills a grandchild holding the pipes', async () => {
  const { root } = makeRepo();
  const pidFile = path.join(root, 'grandchild.pid');
  const hang = path.join(root, 'hang.sh');
  fs.writeFileSync(hang, `#!/bin/sh\nsleep 30 &\necho $! > ${pidFile}\nwait\n`, { mode: 0o755 });
  const t0 = Date.now();
  const r = await installPhone({ repoDir: root, log: path.join(root, 'i.log'), script: hang, timeout: 2000 });
  assert.equal(r.ok, false);
  assert.match(r.note, /ran past/);
  assert.ok(Date.now() - t0 < 8000);
  for (let i = 0; i < 20 && !fs.existsSync(pidFile); i++) await new Promise((res) => setTimeout(res, 100));
  await new Promise((res) => setTimeout(res, 200));
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.throws(() => process.kill(pid, 0), 'the grandchild sleep is gone');
});

test('setNote changes only the note', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  const before = getBuild(repo, rec.id);
  const r = setNote({ cwd: repo, id: rec.id, note: 'x'.repeat(3000) });
  assert.equal(r.note.length, 2000);
  const after = getBuild(repo, rec.id);
  const { note: n1, at: a1, ...rest1 } = before;
  const { note: n2, at: a2, ...rest2 } = after;
  assert.deepEqual(rest2, rest1);
  assert.equal(n2, 'x'.repeat(2000));
  assert.ok(!Number.isNaN(Date.parse(a2)));
  assert.throws(() => setNote({ cwd: repo, id: 'nope-0000', note: 'x' }), (e) => e instanceof BuildError && e.code === 'unknown');
});

test('the records are never read or appended through a link', async () => {
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    const { root, repo, store } = makeRepo();
    const rec = await start({ cwd: repo, request: 'tip' });
    const target = path.join(root, 'zshrc');
    const body = `${JSON.stringify({ ...rec, note: 'from the target' })}\n`;
    fs.writeFileSync(target, body);
    fs.rmSync(store);
    link(target, store);
    assert.throws(() => getBuild(repo, rec.id), (e) => e instanceof BuildError && e.code === 'store');
    assert.throws(() => transition(repo, rec, { note: 'x' }), (e) => e instanceof BuildError && e.code === 'store');
    assert.equal(fs.readFileSync(target, 'utf8'), body);
  }
});
