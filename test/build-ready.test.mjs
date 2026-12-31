import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, getBuild } from '../host/build.mjs';
import { deployFor } from '../host/deploy.mjs';
import { git, write, commit, makeRepo, lines, rejects, pendingBuild } from './build-fixture.mjs';

test('ready refuses with no commits', async () => {
  const { repo, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'empty' });
  await rejects(ready({ cwd: repo, id: rec.id }), { message: /no commits/ });
  assert.equal(lines(store).length, 1);
});

test('ready refuses with uncommitted changes', async () => {
  const { repo, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'dirty' });
  commit(rec.worktree, 'apps/dirty/index.html', 'x');
  write(rec.worktree, 'apps/dirty/more.html', 'y');
  await rejects(ready({ cwd: repo, id: rec.id }), { message: /uncommitted/ });
  assert.equal(lines(store).length, 1);
});

test('ready on an app-only change is pending with touched and apps', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/tip/index.html', 'tip');
  const r = await ready({ cwd: repo, id: rec.id });
  assert.equal(r.state, 'pending');
  assert.deepEqual(r.touched, ['apps']);
  assert.deepEqual(r.apps, ['tip']);
  assert.equal(r.note, null);
  assert.ok(!Number.isNaN(Date.parse(r.built)));
  assert.equal(getBuild(repo, rec.id).state, 'pending');
  assert.equal(getBuild(repo, rec.id).built, r.built);
});

test('ready marks host, Shell and scripts changes pending', async () => {
  for (const file of ['host/new.mjs', 'Shell/New.swift', 'scripts/new.mjs']) {
    const { repo } = makeRepo();
    const rec = await start({ cwd: repo, request: 'lap' });
    commit(rec.worktree, file, 'x');
    const r = await ready({ cwd: repo, id: rec.id });
    assert.equal(r.state, 'pending', file);
    assert.deepEqual(r.touched, [file.split('/')[0]]);
  }
});

test('ready refuses when the worktree tests fail and appends nothing', async () => {
  const { repo, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'bad' });
  commit(rec.worktree, 'FAIL', '');
  await rejects(ready({ cwd: repo, id: rec.id }), { code: 'tests' });
  assert.equal(lines(store).length, 1);
  assert.equal(getBuild(repo, rec.id).state, 'requested');
});

test('ready on a pending build is allowed and appends a line', async () => {
  const { repo, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'again' });
  commit(rec.worktree, 'apps/again/index.html', 'a');
  await ready({ cwd: repo, id: rec.id });
  commit(rec.worktree, 'apps/again/index.html', 'b');
  const r = await ready({ cwd: repo, id: rec.id });
  assert.equal(r.state, 'pending');
  assert.equal(lines(store).length, 3);
});

test('ready can run from inside the worktree', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'inside' });
  commit(rec.worktree, 'apps/inside/index.html', 'a');
  const r = await ready({ cwd: rec.worktree, id: rec.id });
  assert.equal(r.state, 'pending');
});

test('ready refuses when the worktree is on another branch, and passes once back', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'sidestep' });
  git(rec.worktree, 'checkout', '-q', '-b', 'side');
  commit(rec.worktree, 'apps/sidestep/index.html', 's');
  await rejects(ready({ cwd: repo, id: rec.id }), { message: /side.*build\/sidestep/ });
  assert.equal(getBuild(repo, rec.id).state, 'requested');
  git(rec.worktree, 'checkout', '-q', rec.branch);
  git(rec.worktree, 'merge', '-q', '--ff-only', 'side');
  const r = await ready({ cwd: repo, id: rec.id });
  assert.equal(r.state, 'pending');
});

test('a file renamed out of host/ counts as touching host', async () => {
  const { repo } = makeRepo();
  commit(repo, 'host/x.mjs', 'export {}\n', 'add host file');
  const rec = await start({ cwd: repo, request: 'moveout', app: 'tip' });
  fs.mkdirSync(path.join(rec.worktree, 'apps', 'tip'), { recursive: true });
  git(rec.worktree, 'mv', 'host/x.mjs', 'apps/tip/x.mjs');
  git(rec.worktree, 'commit', '-q', '-m', 'move');
  const r = await ready({ cwd: repo, id: rec.id });
  assert.deepEqual(r.touched, ['apps', 'host']);
  assert.equal(deployFor(r.touched).restart, true);
});

test('non-ASCII paths are not quoted into touched', async () => {
  const { repo } = makeRepo();
  const swift = await start({ cwd: repo, request: 'evil swift' });
  commit(swift.worktree, 'Shell/Shell/bridges/Évil.swift', 'x');
  const r = await ready({ cwd: repo, id: swift.id });
  assert.equal(deployFor(r.touched).install, true);
  assert.ok(r.touched.every((t) => !t.startsWith('"')), JSON.stringify(r.touched));

  const png = await start({ cwd: repo, request: 'cafe', app: 'tip' });
  commit(png.worktree, 'apps/tip/café.png', 'x');
  const p = await ready({ cwd: repo, id: png.id });
  assert.equal(p.state, 'pending');
  assert.deepEqual(p.touched, ['apps']);
  assert.deepEqual(p.apps, ['tip']);
});

test('ready records the head it tested and main at that moment', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.tested, git(rec.worktree, 'rev-parse', 'HEAD'));
  assert.equal(cur.testedOn, git(repo, 'rev-parse', 'main'));
});
