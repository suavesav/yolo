import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, getBuild } from '../host/build.mjs';
import { merge, git, gitOk, write, commit, makeRepo, rejects, pendingBuild, evilGitDir, adminOf, fakeIndexEntry } from './build-fixture.mjs';

test('ready refuses a worktree whose .git names another git dir, runs nothing there, and fails the build', async () => {
  const { root, repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/tip/index.html', 'tip');
  commit(rec.worktree, '.gitattributes', '* filter=x\n');
  const { evil, marker } = evilGitDir(root);
  fs.writeFileSync(path.join(rec.worktree, '.git'), `gitdir: ${evil}\n`);
  await rejects(ready({ cwd: repo, id: rec.id }), { code: 'tampered', message: /^worktree git metadata was changed: .*names/ });
  assert.ok(!fs.existsSync(marker), 'the filter never ran');
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.state, 'failed');
  assert.match(cur.note, /worktree git metadata was changed/);
});

test('merge refuses a worktree whose commondir, gitdir or config.worktree was changed, and runs nothing there', async () => {
  for (const tamper of [
    (admin, evil) => fs.writeFileSync(path.join(admin, 'commondir'), `${evil}\n`),
    (admin, evil) => fs.writeFileSync(path.join(admin, 'gitdir'), `${path.join(evil, '.git')}\n`),
    (admin) => fs.writeFileSync(path.join(admin, 'config.worktree'), '[core]\n'),
    (admin, evil, wt) => { fs.rmSync(path.join(wt, '.git')); fs.symlinkSync(path.join(admin, 'gitdir'), path.join(wt, '.git')); },
  ]) {
    const { root, repo } = makeRepo();
    const rec = await pendingBuild(repo);
    commit(repo, 'main-only.txt', 'm', 'main moved');
    const { evil, marker } = evilGitDir(root);
    tamper(adminOf(rec.worktree), evil, rec.worktree);
    const main = git(repo, 'rev-parse', 'main');
    await rejects(merge({ cwd: repo, id: rec.id }), { code: 'tampered', message: /^worktree git metadata was changed/ });
    assert.ok(!fs.existsSync(marker));
    assert.equal(git(repo, 'rev-parse', 'main'), main);
    assert.equal(getBuild(repo, rec.id).state, 'failed');
  }
});

test('ready and merge refuse a branch that adds a symlink', async () => {
  const { repo, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/tip/index.html', 'tip');
  fs.symlinkSync('/etc/passwd', path.join(rec.worktree, 'apps/tip/link'));
  git(rec.worktree, 'add', '-A');
  git(rec.worktree, 'commit', '-q', '-m', 'link');
  await rejects(ready({ cwd: repo, id: rec.id }), { message: /^branch adds a symlink: apps\/tip\/link$/ });
  assert.equal(getBuild(repo, rec.id).state, 'requested');
  git(rec.worktree, 'rm', '-q', 'apps/tip/link');
  git(rec.worktree, 'commit', '-q', '-m', 'unlink');
  const ok = await ready({ cwd: repo, id: rec.id });
  fs.symlinkSync('../../host', path.join(rec.worktree, 'apps/tip/up'));
  git(rec.worktree, 'add', '-A');
  git(rec.worktree, 'commit', '-q', '-m', 'link again');
  fs.appendFileSync(store, JSON.stringify({ ...ok, tested: git(repo, 'rev-parse', rec.branch) }) + '\n');
  const main = git(repo, 'rev-parse', 'main');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /^branch adds a symlink: apps\/tip\/up$/ });
  assert.equal(git(repo, 'rev-parse', 'main'), main);
});

test('ready refuses a worktree whose index hides a change from the head it tests', async () => {
  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    const { repo } = makeRepo();
    const rec = await start({ cwd: repo, request: 'tip' });
    commit(rec.worktree, 'apps/tip/index.html', 'tip\n');
    write(rec.worktree, 'apps/tip/index.html', 'changed\n');
    git(rec.worktree, 'update-index', flag, 'apps/tip/index.html');
    assert.equal(git(rec.worktree, 'status', '--porcelain'), '');
    await rejects(ready({ cwd: repo, id: rec.id }), { message: /^worktree has entries git skips: apps\/tip\/index\.html$/ });
    assert.equal(getBuild(repo, rec.id).state, 'requested');
  }
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/tip/index.html', 'tip\n');
  fakeIndexEntry(rec.worktree, 'apps/tip/index.html', 'changed\n');
  await rejects(ready({ cwd: repo, id: rec.id }), { message: new RegExp(`^worktree differs from ${rec.branch}$`) });
});

test('merge refuses a worktree whose index hides a change, before any test runs', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  const main = git(repo, 'rev-parse', 'main');
  fakeIndexEntry(rec.worktree, 'apps/tip/index.html', 'changed\n');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: new RegExp(`^worktree differs from ${rec.branch}$`) });
  assert.equal(git(repo, 'rev-parse', 'main'), main);
  git(rec.worktree, 'reset', '-q', '--hard');
  write(rec.worktree, 'apps/tip/index.html', 'changed again');
  git(rec.worktree, 'update-index', '--assume-unchanged', 'apps/tip/index.html');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /^worktree has entries git skips: apps\/tip\/index\.html$/ });
  assert.equal(git(repo, 'rev-parse', 'main'), main);
});

async function conflictingBuild() {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/one/index.html', 'branch\n');
  commit(repo, 'apps/one/index.html', 'main\n');
  return { repo, rec };
}

test('ready refuses a worktree with a rebase in progress, and passes once it is aborted', async () => {
  const { repo, rec } = await conflictingBuild();
  assert.equal(gitOk(rec.worktree, 'rebase', 'refs/heads/main'), false);
  await rejects(ready({ cwd: repo, id: rec.id }), { code: 'refused', message: /^worktree has a rebase in progress$/ });
  assert.equal(getBuild(repo, rec.id).state, 'requested');
  git(rec.worktree, 'rebase', '--abort');
  assert.equal(gitOk(rec.worktree, 'rebase', '--exec', 'false', 'HEAD~1'), false);
  assert.equal(git(rec.worktree, 'status', '--porcelain'), '');
  await rejects(ready({ cwd: repo, id: rec.id }), { message: /^worktree has a rebase in progress$/ });
  git(rec.worktree, 'rebase', '--abort');
  assert.equal((await ready({ cwd: repo, id: rec.id })).state, 'pending');
});

test('ready refuses a worktree with a merge in progress', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/tip/index.html', 'tip\n');
  commit(repo, 'apps/one/index.html', 'main\n');
  git(rec.worktree, 'merge', '-q', '--no-commit', '--no-ff', 'refs/heads/main');
  await rejects(ready({ cwd: repo, id: rec.id }), { message: /^worktree has a merge in progress$/ });
  assert.equal(getBuild(repo, rec.id).state, 'requested');
});

test('ready refuses a worktree whose cherry-pick of several commits stopped after one was committed', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/one/index.html', 'branch\n');
  git(repo, 'checkout', '-q', '-b', 'side');
  commit(repo, 'apps/one/index.html', 'side\n');
  commit(repo, 'apps/two.txt', 'two\n');
  const [a, b] = git(repo, 'rev-list', '--reverse', 'refs/heads/main..side').split('\n');
  git(repo, 'checkout', '-q', 'main');
  assert.equal(gitOk(rec.worktree, 'cherry-pick', a, b), false);
  write(rec.worktree, 'apps/one/index.html', 'resolved\n');
  git(rec.worktree, 'add', 'apps/one/index.html');
  git(rec.worktree, 'commit', '-q', '--no-edit');
  assert.equal(gitOk(rec.worktree, 'rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD'), false);
  assert.equal(git(rec.worktree, 'status', '--porcelain'), '');
  await rejects(ready({ cwd: repo, id: rec.id }), { message: /^worktree has a cherry-pick or revert in progress$/ });
  git(rec.worktree, 'cherry-pick', '--quit');
  assert.equal((await ready({ cwd: repo, id: rec.id })).state, 'pending');
});

test('ready refuses a worktree with unmerged files and no operation in progress', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip' });
  commit(rec.worktree, 'apps/tip/index.html', 'tip\n');
  const blob = git(rec.worktree, 'rev-parse', 'HEAD:apps/tip/index.html');
  const entries = [`0 ${'0'.repeat(40)}\tapps/tip/index.html`, ...[1, 2, 3].map((s) => `100644 ${blob} ${s}\tapps/tip/index.html`)];
  execFileSync('git', ['update-index', '--index-info'], { cwd: rec.worktree, input: `${entries.join('\n')}\n` });
  await rejects(ready({ cwd: repo, id: rec.id }), { message: /^worktree has unmerged files: apps\/tip\/index\.html$/ });
  assert.equal(getBuild(repo, rec.id).state, 'requested');
});

test('merge refuses a worktree with a merge in progress and leaves it as it was', async () => {
  const { repo } = makeRepo();
  const rec = await pendingBuild(repo);
  commit(repo, 'apps/one/index.html', 'main\n');
  const main = git(repo, 'rev-parse', 'refs/heads/main');
  git(rec.worktree, 'merge', '-q', '--no-commit', '--no-ff', 'refs/heads/main');
  await rejects(merge({ cwd: repo, id: rec.id }), { message: /^worktree has a merge in progress$/ });
  assert.equal(git(repo, 'rev-parse', 'refs/heads/main'), main);
  assert.equal(gitOk(rec.worktree, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'), true);
});
