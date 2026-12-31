import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, getBuild, storePath, trustMain } from '../host/build.mjs';
import { HOME_DIR, merge, git, gitOk, write, commit, makeRepo, lines, rejects, pendingBuild, countRuns } from './build-fixture.mjs';

test('merge refuses when the main checkout has uncommitted changes', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  write(repo, 'apps/one/index.html', 'modified\n');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /main checkout has uncommitted/ });
  assert.equal(getBuild(repo, rec.id).state, 'pending');
});

test('merge refuses when the main checkout is not on main', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  git(repo, 'checkout', '-q', '-b', 'other');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /not main/ });
});

test('merge refuses requested and merged states', async () => {
  const { repo } = makeRepo();
  const req = await start({ cwd: repo, request: 'early' });
  await rejects(merge({ cwd: repo, id: req.id }), { message: /is requested/ });
  const done = await pendingBuild(repo, 'done');
  await merge({ cwd: repo, id: done.id });
  await rejects(merge({ cwd: repo, id: done.id }), { message: /is merged/ });
});

test('merge refuses an unknown --by', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  await rejects(merge({ cwd: repo, id: rec.id, by: 'robot' }), { message: /--by/ });
});

test('merge rebases onto a moved main, fast-forwards and records the commit it landed', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo, 'tip');
  commit(repo, 'main-only.txt', 'm', 'main moved');
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.equal(m.commit, git(repo, 'rev-parse', 'main'));
  assert.equal(getBuild(repo, rec.id).commit, m.commit);
  assert.deepEqual(m.touched, ['apps']);
  assert.deepEqual(m.apps, ['tip']);
  const log = git(repo, 'log', '--format=%s', 'main');
  assert.match(log, /add tip/);
  assert.match(log, /main moved/);
  assert.ok(fs.existsSync(path.join(repo, 'apps', 'tip', 'index.html')));
  assert.ok(!fs.existsSync(rec.worktree));
  assert.ok(!gitOk(repo, 'rev-parse', '--verify', '-q', `refs/heads/${rec.branch}`));
  assert.equal(getBuild(repo, rec.id).state, 'merged');
});

test('merge re-adds a worktree deleted by hand', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  fs.rmSync(rec.worktree, { recursive: true, force: true });
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.ok(fs.existsSync(path.join(repo, 'apps', 'tip', 'index.html')));
  assert.ok(!fs.existsSync(rec.worktree));
});

test('merge conflict gives needs-rebase, aborts the rebase, and recovers after main is reset', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'clash', app: 'one' });
  commit(rec.worktree, 'apps/one/index.html', 'branch\n', 'branch edit');
  await ready({ cwd: repo, id: rec.id });
  commit(repo, 'apps/one/index.html', 'main\n', 'main edit');

  await rejects(merge({ cwd: repo, id: rec.id }), { message: /conflicts/ });
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.state, 'needs-rebase');
  assert.equal(cur.note, 'conflicts with main in apps/one/index.html');
  assert.ok(fs.existsSync(rec.worktree));
  assert.doesNotMatch(git(rec.worktree, 'status'), /rebase/i);
  assert.equal(git(rec.worktree, 'branch', '--show-current'), rec.branch);

  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.equal(fs.readFileSync(path.join(repo, 'apps/one/index.html'), 'utf8'), 'branch\n');
});

test('merge by launcher merges a host and Shell build', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'hosty' });
  commit(rec.worktree, 'host/thing.mjs', 'x');
  commit(rec.worktree, 'Shell/Thing.swift', 'x');
  await ready({ cwd: repo, id: rec.id });
  const m = await merge({ cwd: repo, id: rec.id, by: 'launcher' });
  assert.equal(m.state, 'merged');
  assert.deepEqual(m.touched, ['Shell', 'host']);
  assert.ok(fs.existsSync(path.join(repo, 'host', 'thing.mjs')));
});

test('a laptop-only record from before merges from the launcher', async () => {
  const { repo, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'old' });
  commit(rec.worktree, 'host/thing.mjs', 'x');
  const r = await ready({ cwd: repo, id: rec.id });
  fs.appendFileSync(store, JSON.stringify({ ...r, state: 'laptop-only' }) + '\n');
  assert.equal((await merge({ cwd: repo, id: rec.id, by: 'launcher' })).state, 'merged');
});

test('merge by launcher merges a pending app-only build and records by', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  const m = await merge({ cwd: repo, id: rec.id, by: 'launcher' });
  assert.equal(m.state, 'merged');
  assert.equal(m.by, 'launcher');
});

test('merge whose merged-tree tests fail throws tests, leaves main alone, keeps pending', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  commit(repo, 'FAIL', '', 'main breaks tests');
  const before = git(repo, 'rev-parse', 'main');
  await rejects(merge({ cwd: repo, id: rec.id }), { code: 'tests' });
  assert.equal(git(repo, 'rev-parse', 'main'), before);
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.state, 'pending');
  assert.match(cur.note, /tests failed/);
  assert.ok(fs.existsSync(rec.worktree));
});

test('merge succeeds with untracked files in the main checkout', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  write(repo, 'stray.txt', 'x');
  write(repo, '.claude/worktrees/x/note.txt', 'y');
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.ok(fs.existsSync(path.join(repo, 'apps', 'tip', 'index.html')));
  assert.ok(fs.existsSync(path.join(repo, 'stray.txt')));
});

test('an adopted worktree inside the main checkout merges and is removed', async () => {
  const { repo } = makeRepo();
  const dir = path.join(repo, '.claude', 'worktrees', 's');
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(repo, 'worktree', 'add', dir, '-b', 'worktree-s', 'main');
  const rec = await start({ cwd: dir, request: 'inner thing', by: 'solo' });
  assert.equal(rec.worktree, fs.realpathSync(dir));
  commit(dir, 'apps/inner/index.html', 'i');
  const r = await ready({ cwd: dir, id: rec.id });
  assert.equal(r.state, 'pending');
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.ok(fs.existsSync(path.join(repo, 'apps', 'inner', 'index.html')));
  assert.ok(!fs.existsSync(dir));
  assert.ok(!gitOk(repo, 'rev-parse', '--verify', '-q', `refs/heads/${rec.branch}`));
});

test('a locked worktree still merges and is removed without a cleanup note', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  git(repo, 'worktree', 'lock', rec.worktree);
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.ok(!fs.existsSync(rec.worktree));
  assert.equal(getBuild(repo, rec.id).state, 'merged');
  assert.ok(!lines(storePath(repo)).some((l) => l.includes('cleanup:')));
});

test('merge refuses when the worktree is on another branch', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  git(rec.worktree, 'checkout', '-q', '-b', 'side');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /side.*build\/tip/ });
  assert.equal(getBuild(repo, rec.id).state, 'pending');
});

test('tests failing after a successful rebase record pending with a note, not needs-rebase', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'clash', app: 'one' });
  commit(rec.worktree, 'apps/one/index.html', 'branch\n', 'branch edit');
  await ready({ cwd: repo, id: rec.id });
  commit(repo, 'apps/one/index.html', 'main\n', 'main edit');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /conflicts/ });
  assert.equal(getBuild(repo, rec.id).state, 'needs-rebase');

  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  commit(repo, 'FAIL', '', 'main breaks tests');
  const before = git(repo, 'rev-parse', 'main');
  await rejects(merge({ cwd: repo, id: rec.id }), { code: 'tests' });
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.state, 'pending');
  assert.match(cur.note, /tests failed/);
  assert.equal(git(repo, 'rev-parse', 'main'), before);
});

test('merge with only returning false leaves the build pending with a note and runs no tests', async () => {
  const { root, repo } = makeRepo();
  const runs = countRuns(root, repo);
  const rec = await pendingBuild(repo);
  assert.equal(runs(), 1);
  commit(repo, 'main-only.txt', 'm', 'main moved');
  const seen = [];
  await rejects(merge({ cwd: repo, id: rec.id, by: 'launcher', only: (t) => { seen.push(t); return false; } }), { message: /^waits for a tap: touches apps$/ });
  assert.deepEqual(seen, [['apps']]);
  assert.equal(runs(), 1);
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.state, 'pending');
  assert.equal(cur.note, 'waits for a tap: touches apps');
  assert.deepEqual(cur.touched, ['apps']);
  assert.deepEqual(cur.apps, ['tip']);
  assert.ok(!git(repo, 'log', '--format=%s', 'main').includes('add tip'));

  const m = await merge({ cwd: repo, id: rec.id, only: (t) => t.every((p) => p === 'apps') });
  assert.equal(m.state, 'merged');
  assert.equal(runs(), 2);
});

test('merge skips the suite when nothing moved since ready and runs it when main moved', async () => {
  const { root, repo } = makeRepo();
  const runs = countRuns(root, repo);
  const a = await pendingBuild(repo, 'alpha');
  assert.equal(runs(), 1);
  assert.equal((await merge({ cwd: repo, id: a.id })).state, 'merged');
  assert.equal(runs(), 1);

  const b = await pendingBuild(repo, 'beta');
  assert.equal(runs(), 2);
  commit(repo, 'main-only.txt', 'm', 'main moved');
  await trustMain({ cwd: repo, home: HOME_DIR });
  assert.equal((await merge({ cwd: repo, id: b.id })).state, 'merged');
  assert.equal(runs(), 3);
});

test('a merge that stopped after rebasing merges its rebased head on the next tap', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  commit(repo, 'main-only.txt', 'm', 'main moved');
  await rejects(merge({ cwd: repo, id: rec.id, only: () => false }), { message: /waits for a tap/ });
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.rebased, git(repo, 'rev-parse', rec.branch));
  assert.notEqual(cur.rebased, cur.tested);
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.commit, cur.rebased);
  assert.equal(m.rebased, null);
});

test('merge drops a commit main already carries and lands the rest', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/tip/a.txt', 'a\n', 'a');
  commit(rec.worktree, 'apps/tip/b.txt', 'b\n', 'b');
  await ready({ cwd: repo, id: rec.id });
  commit(repo, 'apps/tip/a.txt', 'a\n', 'a on main');
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.deepEqual(git(repo, 'log', '--format=%s', 'main').split('\n').slice(0, 3), ['b', 'a on main', 'init']);
});

test('a rebased head is recorded before a later step fails, and the next tap merges it', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  commit(repo, 'main-only.txt', 'm', 'main moved');
  write(repo, 'apps/tip/index.html', 'stray');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /^git merge:/ });
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.rebased, git(repo, 'rev-parse', rec.branch));
  assert.notEqual(cur.rebased, cur.tested);
  assert.equal(cur.asksAt, cur.rebased);
  fs.rmSync(path.join(repo, 'apps/tip/index.html'));
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.equal(m.commit, cur.rebased);
});
