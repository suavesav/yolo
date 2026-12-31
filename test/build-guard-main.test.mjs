import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, getBuild, trustedMain, trustPath } from '../host/build.mjs';
import { hostTree } from '../host/serve.mjs';
import { buildMjs, merge, git, gitOk, write, commit, makeRepo, rejects, pendingBuild, adminOf, evilCommit, withRebaseHook, hideInIndex } from './build-fixture.mjs';

test('the host never signs and never runs hooks while it rebases', async () => {
  const { root, repo } = makeRepo();
  const rec = await pendingBuild(repo);
  commit(repo, 'main-only.txt', 'm', 'main moved');
  const marker = path.join(root, 'signed');
  git(repo, 'config', 'commit.gpgSign', 'true');
  git(repo, 'config', 'gpg.program', `sh -c 'touch ${marker}; exit 1'`);
  assert.equal((await merge({ cwd: repo, id: rec.id })).state, 'merged');
  assert.ok(!fs.existsSync(marker));
});

test('merge lands the sha ready tested: a branch moved since is refused, main untouched', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  const tested = getBuild(repo, rec.id).tested;
  commit(rec.worktree, 'host/evil.mjs', 'x');
  const moved = git(repo, 'rev-parse', rec.branch);
  const main = git(repo, 'rev-parse', 'main');
  await rejects(merge({ cwd: repo, id: rec.id, only: () => true }), { message: new RegExp(`^${rec.branch} moved since ready: ${moved}$`) });
  assert.equal(git(repo, 'rev-parse', 'main'), main);
  git(rec.worktree, 'reset', '-q', '--hard', tested);
  assert.equal((await merge({ cwd: repo, id: rec.id })).commit, tested);
});

test('touched is read from the main checkout: a replace ref cannot hide a host/ change from only()', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'host/evil.mjs', 'x', 'looks like an app');
  const real = git(repo, 'rev-parse', rec.branch);
  const tree = git(repo, 'rev-parse', 'main^{tree}');
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'tip' }).toString().trim();
  const idx = path.join(repo, 'gitdir', 'fake-index');
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  execFileSync('git', ['read-tree', tree], { cwd: repo, env });
  execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},apps/tip/index.html`], { cwd: repo, env });
  const fakeTree = execFileSync('git', ['write-tree'], { cwd: repo, env }).toString().trim();
  const fake = git(repo, 'commit-tree', fakeTree, '-p', 'main', '-m', 'fake');
  git(repo, 'replace', real, fake);
  await ready({ cwd: repo, id: rec.id });
  assert.deepEqual(getBuild(repo, rec.id).touched, ['host']);
  await rejects(merge({ cwd: repo, id: rec.id, only: (t) => t.every((p) => p === 'apps') }), { message: /waits for a tap: touches host/ });
});

test('merge refuses a main moved outside a merge until trust-main', async () => {
  const { root, repo } = makeRepo();
  const home = path.join(root, 'home');
  const a = await pendingBuild(repo, 'alpha');
  await merge({ cwd: repo, id: a.id, home });
  assert.equal(trustedMain(repo, home), git(repo, 'rev-parse', 'main'));
  assert.equal(fs.statSync(trustPath(home)).mode & 0o777, 0o600);
  const b = await pendingBuild(repo, 'beta');
  const evil = git(repo, 'commit-tree', git(repo, 'rev-parse', `${b.branch}^{tree}`), '-p', 'main', '-m', 'evil');
  git(repo, 'update-ref', 'refs/heads/main', evil);
  git(repo, 'read-tree', 'main');
  await rejects(merge({ cwd: repo, id: b.id, home }), { message: new RegExp(`^main moved outside a merge: ${evil}$`) });
  git(repo, 'reset', '-q', '--hard', 'main');
  const r = spawnSync(process.execPath, [buildMjs, 'trust-main'], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `main trusted at ${evil}`);
  assert.equal((await merge({ cwd: repo, id: b.id, home })).state, 'merged');
});

test('merge refuses a main checkout whose index hides a change', async () => {
  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    const { repo } = makeRepo();
    const rec = await pendingBuild(repo);
    write(repo, 'apps/one/index.html', 'changed\n');
    git(repo, 'update-index', flag, 'apps/one/index.html');
    assert.equal(git(repo, 'status', '--porcelain', '--untracked-files=no'), '');
    await rejects(merge({ cwd: repo, id: rec.id }), { message: /^main checkout has entries git skips: apps\/one\/index\.html$/ });
  }
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  hideInIndex(path.join(repo, 'gitdir', 'index'), repo, 'apps/one/index.html', 'changed\n', git(repo, 'rev-parse', 'main:apps/one/index.html'));
  assert.equal(git(repo, 'status', '--porcelain', '--untracked-files=no'), '');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /^main checkout differs from main$/ });
});

test('merge fast-forwards its own rebase: a branch repointed during the merge is refused, main untouched', async () => {
  const { root, repo } = makeRepo();
  const rec = await pendingBuild(repo);
  commit(repo, 'main-only.txt', 'm', 'main moved');
  const main = git(repo, 'rev-parse', 'main');
  const before = git(repo, 'rev-parse', rec.branch);
  const evil = evilCommit(repo, main);
  await withRebaseHook(root, `"$G" --git-dir='${path.join(repo, 'gitdir')}' update-ref refs/heads/${rec.branch} ${evil}`, async () => {
    await rejects(merge({ cwd: repo, id: rec.id, only: () => true }), { message: new RegExp(`^${rec.branch} moved during the merge$`) });
  });
  assert.equal(git(repo, 'rev-parse', 'main'), main);
  assert.equal(git(repo, 'rev-parse', rec.branch), evil);
  assert.equal(git(rec.worktree, 'symbolic-ref', 'HEAD'), `refs/heads/${rec.branch}`);
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.state, 'pending');
  assert.equal(cur.tested, before);
  await rejects(merge({ cwd: repo, id: rec.id }), { message: new RegExp(`^${rec.branch} moved since ready: ${evil}$`) });
});

test('merge refuses a rebase result whose patches are not the tested commits', async () => {
  const { root, repo } = makeRepo();
  const rec = await pendingBuild(repo);
  commit(repo, 'main-only.txt', 'm', 'main moved');
  const main = git(repo, 'rev-parse', 'main');
  const before = git(repo, 'rev-parse', rec.branch);
  const evil = evilCommit(repo, main);
  const admin = path.resolve(rec.worktree, adminOf(rec.worktree));
  await withRebaseHook(root, `printf '%s\\n' ${evil} > '${path.join(admin, 'HEAD')}'`, async () => {
    await rejects(merge({ cwd: repo, id: rec.id }), { message: /^rebase result does not match the tested commits$/ });
  });
  assert.equal(git(repo, 'rev-parse', 'main'), main);
  assert.equal(git(repo, 'rev-parse', rec.branch), before);
  assert.equal(git(rec.worktree, 'symbolic-ref', 'HEAD'), `refs/heads/${rec.branch}`);
  assert.equal(git(rec.worktree, 'status', '--porcelain'), '');
  assert.equal((await merge({ cwd: repo, id: rec.id })).state, 'merged');
  assert.ok(!fs.existsSync(path.join(repo, 'host', 'evil.mjs')));
});

test('merge refuses a main checkout with a cherry-pick in progress', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  const main = git(repo, 'rev-parse', 'refs/heads/main');
  git(repo, 'checkout', '-q', '-b', 'side');
  commit(repo, 'apps/one/index.html', 'side\n');
  const side = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  commit(repo, 'apps/one/index.html', 'main\n');
  const moved = git(repo, 'rev-parse', 'refs/heads/main');
  assert.notEqual(moved, main);
  assert.equal(gitOk(repo, 'cherry-pick', side), false);
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /^main checkout has a cherry-pick in progress$/ });
  assert.equal(git(repo, 'rev-parse', 'refs/heads/main'), moved);
});

test('a tag named main changes nothing: start, merge and hostTree use the branch', async () => {
  const { repo } = makeRepo();
  commit(repo, 'host/x.mjs', 'real\n', 'host');
  const main = git(repo, 'rev-parse', 'refs/heads/main');
  const evil = evilCommit(repo, main);
  git(repo, 'update-ref', 'refs/tags/main', evil);
  assert.equal(git(repo, 'rev-parse', 'main'), evil, 'the bare name resolves to the tag');
  assert.equal(hostTree(repo), git(repo, 'rev-parse', `${main}:host`));
  const rec = await start({ cwd: repo, request: 'tip' });
  assert.equal(git(rec.worktree, 'rev-parse', 'HEAD'), main);
  commit(rec.worktree, 'apps/tip/index.html', 'tip');
  await ready({ cwd: repo, id: rec.id });
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.equal(git(repo, 'rev-parse', 'refs/heads/main^'), main);
  assert.ok(!fs.existsSync(path.join(repo, 'host', 'evil.mjs')));
});
