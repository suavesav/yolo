import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, restore, openBuilds, storePath, getBuild } from '../host/build.mjs';
import { buildMjs, merge, git, gitOk, commit, makeRepo, rejects, pendingBuild, twoVersions } from './build-fixture.mjs';

test('restore makes a pending build with the old app folder, and merging it puts it on main', async () => {
  const { repo } = makeRepo();
  const { m1 } = await twoVersions(repo);
  const r = await restore({ cwd: repo, id: m1.id, app: 'tip' });
  assert.equal(r.state, 'pending');
  assert.equal(r.app, 'tip');
  assert.equal(r.by, 'launcher');
  assert.deepEqual(r.restore, { id: m1.id, commit: m1.commit });
  assert.equal(r.request, `Restore tip to ${m1.commit.slice(0, 7)}: tip v1`);
  assert.deepEqual(r.apps, ['tip']);
  assert.equal(fs.readFileSync(path.join(r.worktree, 'apps/tip/index.html'), 'utf8'), 'v1\n');
  assert.ok(fs.existsSync(path.join(r.worktree, 'apps/tip/old.js')));
  assert.ok(!fs.existsSync(path.join(r.worktree, 'apps/tip/new.js')));
  assert.equal(git(r.worktree, 'log', '-1', '--format=%B'), `Restore tip to ${m1.commit.slice(0, 7)}\n\ntip v1`);
  assert.deepEqual(openBuilds(repo).map((b) => b.id), [r.id]);

  const m = await merge({ cwd: repo, id: r.id });
  assert.equal(m.state, 'merged');
  assert.equal(fs.readFileSync(path.join(repo, 'apps/tip/index.html'), 'utf8'), 'v1\n');
  assert.ok(!fs.existsSync(path.join(repo, 'apps/tip/new.js')));
  assert.equal(git(repo, 'diff', m1.commit, 'main', '--', 'apps/tip'), '');
});

test('restore leaves the app changelog as main has it', async () => {
  const { repo } = makeRepo();
  const first = await start({ cwd: repo, request: 'tip v1', app: 'tip' });
  commit(first.worktree, 'apps/tip/index.html', 'v1\n');
  commit(first.worktree, 'apps/tip/test/tip.test.mjs', 't1\n');
  commit(first.worktree, 'apps/tip/changelog/2026-01-01-one.md', 'one\n');
  await ready({ cwd: repo, id: first.id });
  const m1 = await merge({ cwd: repo, id: first.id });
  const second = await start({ cwd: repo, request: 'tip v2', app: 'tip' });
  commit(second.worktree, 'apps/tip/index.html', 'v2\n');
  commit(second.worktree, 'apps/tip/test/tip.test.mjs', 't2\n');
  commit(second.worktree, 'apps/tip/changelog/2026-01-02-two.md', 'two\n');
  await ready({ cwd: repo, id: second.id });
  await merge({ cwd: repo, id: second.id });

  const r = await restore({ cwd: repo, id: m1.id, app: 'tip' });
  assert.equal(fs.readFileSync(path.join(r.worktree, 'apps/tip/index.html'), 'utf8'), 'v1\n');
  assert.equal(fs.readFileSync(path.join(r.worktree, 'apps/tip/test/tip.test.mjs'), 'utf8'), 't1\n');
  assert.deepEqual(fs.readdirSync(path.join(r.worktree, 'apps/tip/changelog')).sort(), ['2026-01-01-one.md', '2026-01-02-two.md']);
  assert.equal(git(r.worktree, 'status', '--porcelain'), '');
});

test('restore removes the comments of a version from before they were banned', async () => {
  const { repo } = makeRepo();
  const first = await start({ cwd: repo, request: 'tip v1', app: 'tip' });
  commit(first.worktree, 'apps/tip/app.js', '// why\na(); // how\nconst u = "http://x";\n');
  commit(first.worktree, 'test/tip.test.mjs', '// old\nt();\n');
  await ready({ cwd: repo, id: first.id });
  const m1 = await merge({ cwd: repo, id: first.id });
  const second = await start({ cwd: repo, request: 'tip v2', app: 'tip' });
  commit(second.worktree, 'apps/tip/app.js', 'b();\n');
  git(second.worktree, 'rm', '-q', 'test/tip.test.mjs');
  git(second.worktree, 'commit', '-q', '-m', 'drop the test');
  await ready({ cwd: repo, id: second.id });
  await merge({ cwd: repo, id: second.id });

  const r = await restore({ cwd: repo, id: m1.id, app: 'tip' });
  assert.equal(r.state, 'pending');
  assert.equal(git(r.worktree, 'show', 'HEAD:apps/tip/app.js'), 'a();\nconst u = "http://x";');
  assert.equal(git(r.worktree, 'show', 'HEAD:test/tip.test.mjs'), 't();');
  assert.equal(git(r.worktree, 'status', '--porcelain'), '');
});

test('restore to a version that kept its tests under test/ brings them and the fixtures main dropped', async () => {
  const { repo } = makeRepo();
  commit(repo, 'test/fixtures/kept.mjs', 'kept v1\n', 'fixture');
  const first = await start({ cwd: repo, request: 'tip v1', app: 'tip' });
  commit(first.worktree, 'apps/tip/index.html', 'v1\n');
  commit(first.worktree, 'test/tip.test.mjs', 't1\n');
  commit(first.worktree, 'test/fixtures/fake-dom.mjs', 'dom\n');
  await ready({ cwd: repo, id: first.id });
  const m1 = await merge({ cwd: repo, id: first.id });
  const second = await start({ cwd: repo, request: 'tip moves its tests', app: 'tip' });
  commit(second.worktree, 'apps/tip/index.html', 'v2\n');
  git(second.worktree, 'rm', '-q', 'test/tip.test.mjs', 'test/fixtures/fake-dom.mjs');
  commit(second.worktree, 'apps/tip/test/tip.test.mjs', 't1\n');
  commit(second.worktree, 'test/fixtures/kept.mjs', 'kept v2\n');
  await ready({ cwd: repo, id: second.id });
  await merge({ cwd: repo, id: second.id });

  const r = await restore({ cwd: repo, id: m1.id, app: 'tip' });
  const read = (f) => fs.readFileSync(path.join(r.worktree, f), 'utf8');
  assert.equal(read('test/tip.test.mjs'), 't1\n');
  assert.equal(read('test/fixtures/fake-dom.mjs'), 'dom\n');
  assert.equal(read('test/fixtures/kept.mjs'), 'kept v2\n');
  assert.ok(!fs.existsSync(path.join(r.worktree, 'apps/tip/test')));
});

test('restore refuses a build that is not merged', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  await rejects(restore({ cwd: repo, id: rec.id, app: 'tip' }), { message: /is pending/ });
  assert.deepEqual(openBuilds(repo).map((b) => b.id), [rec.id]);
});

test('restore refuses a merged build without a commit', async () => {
  const { repo, store } = makeRepo();
  const rec = await pendingBuild(repo);
  const m = await merge({ cwd: repo, id: rec.id });
  const { commit: _, ...old } = m;
  fs.appendFileSync(store, JSON.stringify(old) + '\n');
  await rejects(restore({ cwd: repo, id: rec.id, app: 'tip' }), { message: /has no commit/ });
  assert.deepEqual(openBuilds(repo), []);
});

test('restore refuses, on one repo with two merged versions', async (t) => {
  const { repo } = makeRepo();
  const { m1, m2 } = await twoVersions(repo);

  await t.test('an app the build did not touch', async () => {
    await rejects(restore({ cwd: repo, id: m1.id, app: 'one' }), { message: /did not touch one/ });
    await rejects(restore({ cwd: repo, id: m1.id, app: '../x' }), { message: /did not touch/ });
    assert.deepEqual(openBuilds(repo), []);
  });

  await t.test('a build whose apps lacks the app even when app names it', async () => {
    fs.appendFileSync(storePath(repo), JSON.stringify({ ...getBuild(repo, m1.id), id: 'tests-1234', app: 'tip', apps: [], touched: ['test'] }) + '\n');
    await rejects(restore({ cwd: repo, id: 'tests-1234', app: 'tip' }), { message: /did not touch tip/ });
    assert.deepEqual(openBuilds(repo), []);
  });

  await t.test('an app folder that did not exist at the commit', async () => {
    fs.appendFileSync(storePath(repo), JSON.stringify({ ...getBuild(repo, m1.id), id: 'gone-1234', apps: ['gone'], app: null }) + '\n');
    await rejects(restore({ cwd: repo, id: 'gone-1234', app: 'gone' }), { message: /apps\/gone did not exist at/ });
    assert.deepEqual(openBuilds(repo), []);
  });

  await t.test('the version already deployed, leaving no open build', async () => {
    await rejects(restore({ cwd: repo, id: m2.id, app: 'tip' }), { message: new RegExp(`tip is already at ${m2.commit.slice(0, 7)}`) });
    assert.deepEqual(openBuilds(repo), []);
    assert.ok(!gitOk(repo, 'rev-parse', '--verify', '-q', 'refs/heads/build/tip'));
  });

  await t.test('while another build on the app is open', async () => {
    const other = await start({ cwd: repo, request: 'tip v3', app: 'tip' });
    await rejects(restore({ cwd: repo, id: m1.id, app: 'tip' }), { message: /already/ });
    assert.deepEqual(openBuilds(repo).map((b) => b.id), [other.id]);
  });
});

test('cli restore prints the new id and pending', async () => {
  const { repo } = makeRepo();
  const { m1 } = await twoVersions(repo);
  const r = spawnSync(process.execPath, [buildMjs, 'restore', m1.id, '--app', 'tip'], { cwd: repo, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^tip-[0-9a-f]{4} pending\n$/);
});

test('restore brings back the app tests from that version and removes ones added later', async () => {
  const { repo } = makeRepo();
  commit(repo, 'apps/tip-calc/index.html', 'calc\n');
  commit(repo, 'test/tip-calc.test.mjs', 'calc test\n');
  commit(repo, 'test/other.test.mjs', 'other\n');
  const first = await start({ cwd: repo, request: 'tip v1', app: 'tip' });
  commit(first.worktree, 'apps/tip/index.html', 'v1\n');
  commit(first.worktree, 'test/tip.test.mjs', 'test v1\n');
  await ready({ cwd: repo, id: first.id });
  const m1 = await merge({ cwd: repo, id: first.id });
  const second = await start({ cwd: repo, request: 'tip v2', app: 'tip' });
  commit(second.worktree, 'apps/tip/index.html', 'v2\n');
  commit(second.worktree, 'test/tip.test.mjs', 'test v2\n');
  commit(second.worktree, 'test/tip-more.test.mjs', 'more\n');
  await ready({ cwd: repo, id: second.id });
  await merge({ cwd: repo, id: second.id });

  const r = await restore({ cwd: repo, id: m1.id, app: 'tip' });
  assert.equal(fs.readFileSync(path.join(r.worktree, 'test/tip.test.mjs'), 'utf8'), 'test v1\n');
  assert.ok(!fs.existsSync(path.join(r.worktree, 'test/tip-more.test.mjs')));
  assert.equal(fs.readFileSync(path.join(r.worktree, 'test/tip-calc.test.mjs'), 'utf8'), 'calc test\n');
  assert.ok(fs.existsSync(path.join(r.worktree, 'test/other.test.mjs')));
  assert.deepEqual(r.touched, ['apps', 'test']);
  assert.deepEqual(r.apps, ['tip']);
});
