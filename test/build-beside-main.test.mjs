import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, getBuild, rebaseBuild, rebasePrompt, trustMain, REBASE_TEXT } from '../host/build.mjs';
import { needsRebase } from '../host/launcher/model.js';
import { HOME_DIR, adminOf, buildMjs, cli, commit, evilCommit, withRebaseHook } from './build-fixture.mjs';
import { fakeClaude, git, logOf, makeRepo, merge, records, rejects, write } from './build-run-fixture.mjs';

const FILE = 'apps/one/index.html';
const BESIDE = /^main changed lines next to this build's in apps\/one\/index\.html$/;
const page = (edits = {}) => Array.from({ length: 12 }, (_, i) => `${edits[i + 1] ?? `line ${i + 1}`}\n`).join('');
const onMain = (repo) => git(repo, 'rev-parse', 'refs/heads/main');
const rebaser = (root) => fakeClaude(root, { rebase: true, work: false });

async function besideBuild({ inside = false, main = { 7: 'main' } } = {}) {
  const made = makeRepo();
  const { repo } = made;
  commit(repo, FILE, page(), 'twelve lines');
  let cwd = repo;
  if (inside) {
    cwd = path.join(repo, '.claude', 'worktrees', 's');
    fs.mkdirSync(path.dirname(cwd), { recursive: true });
    fs.appendFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), '.claude\n');
    git(repo, 'worktree', 'add', cwd, '-b', 'worktree-s', 'main');
  }
  const { id, worktree, branch } = await start({ cwd, request: 'beside', by: 'solo' });
  commit(worktree, FILE, page({ 5: 'branch' }), 'line five');
  commit(worktree, 'apps/one/far.txt', 'far\n', 'another file');
  const rec = await ready({ cwd: repo, id });
  commit(repo, FILE, page(main), 'main edits the page');
  commit(repo, 'apps/two/index.html', 'two\n', 'main adds an app');
  return { ...made, id, worktree, branch, rec };
}

test('main changed the line beside the build\'s: the merge is refused, the build needs a rebase and names the file', async () => {
  const { repo, store, id, worktree, branch, rec } = await besideBuild();
  const main = onMain(repo);
  await rejects(merge({ cwd: repo, id, by: 'launcher' }), BESIDE);
  const cur = getBuild(repo, id);
  assert.equal(cur.state, 'needs-rebase');
  assert.match(cur.note, BESIDE);
  assert.ok(needsRebase(cur), 'the launcher shows Rebase');
  assert.equal(cur.by, 'solo', 'a refused merge does not make a session\'s build a host run');
  assert.deepEqual([cur.tested, cur.rebased, cur.asksAt], [rec.tested, null, rec.asksAt]);
  assert.equal(onMain(repo), main);
  assert.equal(git(repo, 'rev-parse', branch), rec.tested);
  assert.equal(git(worktree, 'symbolic-ref', 'HEAD'), `refs/heads/${branch}`);
  assert.equal(git(worktree, 'status', '--porcelain'), '');
  assert.equal(fs.readFileSync(path.join(worktree, FILE), 'utf8'), page({ 5: 'branch' }));
  assert.equal(records(store, id).filter((r) => r.state === 'needs-rebase').length, 1);

  assert.equal((await ready({ cwd: repo, id })).by, 'solo', 'and still not once its session runs ready again');
  await rejects(merge({ cwd: repo, id, by: 'launcher', only: () => true }), BESIDE);
  assert.equal(getBuild(repo, id).state, 'needs-rebase', 'a merge without a tap is refused the same way');
});

test('a merge from the terminal reaches the same state and says what to run', async () => {
  const { repo, id } = await besideBuild();
  const r = cli(repo, 'merge', id);
  assert.equal(r.status, 1);
  const [why, next] = r.stderr.trim().split('\n');
  assert.match(why, BESIDE);
  assert.equal(next, `Rebase it: node "${buildMjs}" rebase ${id}`);
  assert.equal(getBuild(repo, id).state, 'needs-rebase');
});

test('main already has one of the build\'s own lines: also a rebase, not a dead end', async () => {
  const { repo, id } = await besideBuild({ main: { 5: 'branch', 9: 'main' } });
  await rejects(merge({ cwd: repo, id }), BESIDE);
  assert.equal(getBuild(repo, id).state, 'needs-rebase');
});

test('main holds one of the build\'s commits inside a larger one: also a rebase', async () => {
  const { repo } = makeRepo();
  commit(repo, FILE, page(), 'twelve lines');
  const { id, worktree } = await start({ cwd: repo, request: 'fix', by: 'solo' });
  commit(worktree, FILE, page({ 5: 'fix' }), 'fix');
  commit(worktree, FILE, page({ 5: 'fix, then more' }), 'more');
  await ready({ cwd: repo, id });
  write(repo, 'apps/one/also.txt', 'also\n');
  commit(repo, FILE, page({ 5: 'fix' }), 'main fixes it too');
  await rejects(merge({ cwd: repo, id }), BESIDE);
  assert.equal(getBuild(repo, id).state, 'needs-rebase');
});

test('a git that knows only who commits, not who writes, still gets the rebase offered', async () => {
  const { repo, id } = await besideBuild();
  git(repo, 'config', '--unset', 'user.name');
  git(repo, 'config', '--unset', 'user.email');
  git(repo, 'config', 'user.useConfigOnly', 'true');
  git(repo, 'config', 'committer.name', 'c');
  git(repo, 'config', 'committer.email', 'c@c');
  await rejects(merge({ cwd: repo, id }), BESIDE);
  assert.equal(getBuild(repo, id).state, 'needs-rebase');
});

test('a branch with a merge commit stays pending: a rebase would drop what was changed in the merge', async () => {
  const { repo } = makeRepo();
  const { id, worktree, branch } = await start({ cwd: repo, request: 'tip', by: 'solo' });
  commit(worktree, 'apps/tip/index.html', 'tip\n');
  commit(repo, 'apps/two/index.html', 'two\n', 'main adds an app');
  git(worktree, 'merge', '-q', '--no-commit', '--no-ff', 'main');
  commit(worktree, 'apps/tip/guard.js', 'guard\n', 'merge main and add a guard');
  const { tested } = await ready({ cwd: repo, id });
  commit(repo, 'apps/three/index.html', 'three\n', 'main adds another');
  await rejects(merge({ cwd: repo, id }), /^this build has a merge commit$/);
  assert.equal(getBuild(repo, id).state, 'pending');
  assert.equal(git(repo, 'rev-parse', branch), tested);
});

const twoCommits = async (first, onMain) => {
  const { repo } = makeRepo();
  commit(repo, FILE, page(), 'twelve lines');
  const { id, worktree } = await start({ cwd: repo, request: 'two', by: 'solo' });
  commit(worktree, FILE, page(first), 'first');
  commit(worktree, 'apps/one/far.txt', 'far\n', 'second');
  await ready({ cwd: repo, id });
  for (const edits of onMain) commit(repo, FILE, page(edits), 'main edits the page');
  return { repo, id };
};

test('main has a build commit with other spacing: git drops it, and the merge lands the rest', async () => {
  for (const [first, onMain] of [
    [{ 5: 'f( a )' }, [{ 5: 'f(a)' }]],
    [{ 5: 'fix' }, [{ 6: '  line 6' }, { 5: 'fix', 6: '  line 6' }]],
  ]) {
    const { repo, id } = await twoCommits(first, onMain);
    assert.equal((await merge({ cwd: repo, id })).state, 'merged');
    assert.equal(fs.readFileSync(path.join(repo, FILE), 'utf8'), page(onMain.at(-1)));
    assert.equal(fs.readFileSync(path.join(repo, 'apps/one/far.txt'), 'utf8'), 'far\n');
  }
});

test('git drops two commits that main has, one with other spacing: a result that keeps one of them is refused', async () => {
  const { root, repo } = makeRepo();
  commit(repo, FILE, page(), 'twelve lines');
  const { id, worktree } = await start({ cwd: repo, request: 'two', by: 'solo' });
  commit(worktree, 'apps/one/far.txt', 'far\n', 'first');
  commit(worktree, FILE, page({ 5: 'f( a )' }), 'second');
  await ready({ cwd: repo, id });
  commit(repo, 'apps/one/far.txt', 'far\n', 'main has the first');
  commit(repo, FILE, page({ 5: 'f(a)' }), 'and the second with other spacing');
  commit(repo, FILE, page(), 'and takes the second back');
  const main = onMain(repo);
  const kept = path.join(root, 'kept');
  git(repo, 'worktree', 'add', '-q', '--detach', kept, main);
  commit(kept, FILE, page({ 5: 'f( a )' }), 'second');
  const head = path.join(path.resolve(worktree, adminOf(worktree)), 'HEAD');
  await withRebaseHook(root, `printf '%s\\n' ${git(kept, 'rev-parse', 'HEAD')} > '${head}'`, async () => {
    await rejects(merge({ cwd: repo, id }), /^rebase result does not match the tested commits$/);
  });
  assert.equal(getBuild(repo, id).state, 'pending');
  assert.equal(onMain(repo), main);
});

test('main has a build commit and then edits its line again, and moves beside the next one: a rebase', async () => {
  const { repo } = makeRepo();
  commit(repo, FILE, page(), 'twelve lines');
  commit(repo, 'apps/one/b.txt', page(), 'twelve more');
  const { id, worktree } = await start({ cwd: repo, request: 'two', by: 'solo' });
  commit(worktree, FILE, page({ 5: 'fix' }), 'first');
  commit(worktree, 'apps/one/b.txt', page({ 5: 'fix' }), 'second');
  await ready({ cwd: repo, id });
  commit(repo, FILE, page({ 5: 'fix' }), 'main has the first');
  commit(repo, FILE, page({ 5: 'later' }), 'and goes on');
  commit(repo, 'apps/one/b.txt', page({ 7: 'main' }), 'and moves beside the second');
  await rejects(merge({ cwd: repo, id }), /^main changed lines next to this build's in /);
  assert.equal(getBuild(repo, id).state, 'needs-rebase');
});

test('the note names the right file when another one holds git\'s own words after a carriage return', async () => {
  const { repo } = makeRepo();
  commit(repo, FILE, page(), 'twelve lines');
  const { id, worktree } = await start({ cwd: repo, request: 'odd', by: 'solo' });
  write(worktree, 'apps/one/a.txt', 'x\rdiff --git a/x b/x\n');
  write(worktree, 'apps/one/z.txt', 'z\n');
  commit(worktree, FILE, page({ 5: 'branch' }), 'three files');
  await ready({ cwd: repo, id });
  commit(repo, FILE, page({ 7: 'main' }), 'main edits the page');
  await rejects(merge({ cwd: repo, id }), BESIDE);
});

test('Rebase on a session\'s build with no session recorded lands it, also when main moves beside it a second time', async () => {
  const { root, repo, home, id, worktree } = await besideBuild({ inside: true });
  await rejects(merge({ cwd: repo, id }), BESIDE);
  assert.deepEqual([getBuild(repo, id).session, getBuild(repo, id).agent], [null, undefined]);
  const again = async () => {
    const { build, done } = await rebaseBuild({ cwd: repo, id, by: 'launcher', claude: rebaser(root), home });
    assert.equal(build.worktree, worktree);
    assert.equal(build.changes.at(-1).text, REBASE_TEXT);
    const final = await done;
    assert.equal(final.state, 'pending', final.note);
    assert.equal(git(repo, 'merge-base', 'main', final.tested), onMain(repo), 'the branch sits on main');
    return final;
  };
  await again();
  assert.match(logOf(repo, id), /main changed lines next to this build's in apps\/one\/index\.html/, 'the agent is told where to look');
  commit(repo, FILE, page({ 3: 'main again', 7: 'main' }), 'main edits the other side');
  await rejects(merge({ cwd: repo, id }), BESIDE);
  assert.equal(getBuild(repo, id).state, 'needs-rebase');
  await again();
  await trustMain({ cwd: repo, home: HOME_DIR });
  assert.equal((await merge({ cwd: repo, id })).state, 'merged');
  assert.equal(fs.readFileSync(path.join(repo, FILE), 'utf8'), page({ 3: 'main again', 5: 'branch', 7: 'main' }));
  assert.ok(!fs.existsSync(worktree));
});

test('a result that is not git\'s own rebase of the tested commits keeps the build pending, though main moved beside it', async () => {
  const { root, repo, id, worktree, branch, rec } = await besideBuild();
  const main = onMain(repo);
  const head = path.join(path.resolve(worktree, adminOf(worktree)), 'HEAD');
  const stray = git(repo, 'rev-parse', `${main}~1`);
  const same = (tree, parent, msg) => git(repo, 'commit-tree', tree, '-p', parent, '-m', msg);
  git(repo, 'worktree', 'add', '-q', '--detach', path.join(root, 'own'), rec.tested);
  git(path.join(root, 'own'), 'rebase', '-q', 'main');
  const own = git(path.join(root, 'own'), 'rev-parse', 'HEAD');
  const evil = evilCommit(repo, own);
  const results = {
    'an added file': evilCommit(repo, main),
    'an added file on an older main': evilCommit(repo, stray),
    'an older main': stray,
    'its commits as one': same(`${own}^{tree}`, main, 'one'),
    'an empty commit more': same(`${own}^{tree}`, own, 'empty'),
    'a commit and its revert more': same(`${own}^{tree}`, evil, 'revert'),
  };
  for (const [what, swapped] of Object.entries(results)) {
    await withRebaseHook(root, `printf '%s\\n' ${swapped} > '${head}'`, async () => {
      await rejects(merge({ cwd: repo, id }), /^rebase result does not match the tested commits$/);
    });
    const cur = getBuild(repo, id);
    assert.deepEqual([cur.state, cur.note, cur.rebased], ['pending', null, null], what);
    assert.equal(onMain(repo), main);
    assert.equal(git(repo, 'rev-parse', branch), rec.tested);
    git(worktree, 'reset', '-q', '--hard', branch);
  }
  await rejects(merge({ cwd: repo, id }), BESIDE);
});

test('Rebase leaves a worktree alone that a session has changed since the merge was refused', async () => {
  const { root, repo, home, id, worktree, branch } = await besideBuild({ inside: true });
  await rejects(merge({ cwd: repo, id }), BESIDE);
  const tap = () => rebaseBuild({ cwd: repo, id, by: 'launcher', claude: rebaser(root), home });
  write(worktree, 'apps/one/draft.txt', 'half done\n');
  await rejects(tap(), /^worktree has uncommitted changes$/);
  assert.equal(fs.readFileSync(path.join(worktree, 'apps/one/draft.txt'), 'utf8'), 'half done\n');
  commit(worktree, 'apps/one/draft.txt', 'done\n', 'the session goes on');
  const moved = git(repo, 'rev-parse', branch);
  await rejects(tap(), new RegExp(`^${branch} moved since ready: ${moved}$`));
  const cur = getBuild(repo, id);
  assert.deepEqual([cur.state, cur.by], ['needs-rebase', 'solo']);
  assert.equal(git(repo, 'rev-parse', branch), moved);
});

test('a build whose worktree was deleted by hand still rebases', async () => {
  const { root, repo, home, id, worktree } = await besideBuild();
  await rejects(merge({ cwd: repo, id }), BESIDE);
  fs.rmSync(worktree, { recursive: true, force: true });
  const { done } = await rebaseBuild({ cwd: repo, id, claude: rebaser(root), home });
  assert.equal((await done).state, 'pending');
});

test('a rebase that failed half way can be sent again over what it left', async () => {
  const { root, repo, home, id, worktree } = await besideBuild();
  await rejects(merge({ cwd: repo, id }), BESIDE);
  const first = await (await rebaseBuild({ cwd: repo, id, claude: fakeClaude(root, { dirty: true }), home })).done;
  assert.equal(first.state, 'failed');
  assert.match(git(worktree, 'status', '--porcelain'), /apps\/fake/);
  const { done } = await rebaseBuild({ cwd: repo, id, claude: fakeClaude(root), home });
  assert.equal((await done).state, 'pending');
});

test('the rebase prompt asks for a look at both changes when main only moved beside the build', () => {
  const beside = rebasePrompt({ note: 'main changed lines next to this build\'s in host/a.mjs, host/b.mjs' });
  assert.match(beside, /^main moved, and main changed lines next to this build's in host\/a\.mjs, host\/b\.mjs\.\n/);
  assert.match(beside, /may finish without a conflict/);
  assert.match(beside, /git rebase refs\/heads\/main/);
  const clash = rebasePrompt({ note: 'conflicts with main in host/a.mjs' });
  assert.match(clash, /no longer rebases onto it cleanly \(conflicts with main in host\/a\.mjs\)/);
  assert.doesNotMatch(clash, /may finish without a conflict/);
});
