import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { slugify, start, drop, readBuilds, storePath, worktrees } from '../host/build.mjs';
import { git, gitOk, write, commit, makeRepo, lines, wtPath, rejects } from './build-fixture.mjs';

test('slugify lowercases, collapses runs, trims hyphens', () => {
  assert.equal(slugify('Add A  Tip-Calculator!!'), 'add-a-tip-calculator');
  assert.equal(slugify('--hello__world--'), 'hello-world');
  assert.equal(slugify('  A/B  c.d  '), 'a-b-c-d');
});

test('slugify caps at 40 chars without a trailing hyphen', () => {
  assert.equal(slugify('x'.repeat(60)).length, 40);
  const s = slugify(`${'x'.repeat(39)} yyyy`);
  assert.equal(s, 'x'.repeat(39));
  assert.ok(!s.endsWith('-'));
});

test('start from the main checkout creates the worktree and record', async () => {
  const { root, repo, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'Tip Calculator' });
  assert.deepEqual(Object.keys(rec).sort(), ['app', 'apps', 'asksAt', 'at', 'branch', 'built', 'by', 'changes', 'commit', 'id', 'note', 'phases', 'rebased', 'request', 'restore', 'session', 'slug', 'started', 'state', 'testSecs', 'tested', 'testedOn', 'touched', 'worktree']);
  assert.equal(rec.app, null);
  assert.equal(rec.commit, null);
  assert.equal(rec.restore, null);
  assert.deepEqual(rec.changes, []);
  assert.equal(rec.started, null);
  assert.equal(rec.built, null);
  assert.deepEqual(rec.phases, {});
  assert.equal(rec.testSecs, null);
  assert.equal(rec.state, 'requested');
  assert.equal(rec.slug, 'tip-calculator');
  assert.match(rec.id, /^tip-calculator-[0-9a-f]{4}$/);
  assert.equal(rec.branch, 'build/tip-calculator');
  assert.equal(rec.worktree, wtPath(root, 'tip-calculator'));
  assert.ok(fs.existsSync(rec.worktree));
  assert.equal(git(rec.worktree, 'branch', '--show-current'), 'build/tip-calculator');
  assert.ok(!Number.isNaN(Date.parse(rec.at)));
  assert.equal(rec.by, 'laptop');
  assert.equal(rec.request, 'Tip Calculator');
  const ls = lines(store);
  assert.equal(ls.length, 1);
  assert.deepEqual(JSON.parse(ls[0]), rec);
  assert.equal(storePath(repo), store);
});

test('start --app overrides the slug', async () => {
  const { root, repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'Something long and descriptive', app: 'tips' });
  assert.equal(rec.slug, 'tips');
  assert.equal(rec.app, 'tips');
  assert.equal(rec.branch, 'build/tips');
  assert.equal(rec.worktree, wtPath(root, 'tips'));
});

test('start refuses an empty request', async () => {
  const { repo, store } = makeRepo();
  await rejects(start({ cwd: repo, request: '   ' }), { message: /--request/ });
  await rejects(start({ cwd: repo }), { message: /--request/ });
  assert.ok(!fs.existsSync(store));
});

test('start refuses a bad app slug', async () => {
  const { repo } = makeRepo();
  await rejects(start({ cwd: repo, request: 'x', app: 'Upper' }), { message: /bad app slug/ });
  await rejects(start({ cwd: repo, request: 'x', app: 'has space' }), { message: /bad app slug/ });
});

test('start refuses a second open build with the same slug', async () => {
  const { repo } = makeRepo();
  const first = await start({ cwd: repo, request: 'dup thing' });
  await rejects(start({ cwd: repo, request: 'dup thing' }), { message: new RegExp(first.id) });
  assert.equal(readBuilds(repo).size, 1);
});

test('start refuses a second open build on an app another record claims', async () => {
  const { repo } = makeRepo();
  const first = await start({ cwd: repo, request: 'cents under the needle', app: 'tuner' });
  await rejects(start({ cwd: repo, request: 'add a tuning', app: 'tuner' }), { message: new RegExp(`${first.id}.*already`) });
  fs.appendFileSync(storePath(repo), JSON.stringify({ ...first, id: 'other-1234', slug: 'other', app: null, apps: ['tuner'], state: 'pending' }) + '\n');
  await rejects(start({ cwd: repo, request: 'x', app: 'tuner' }), { message: /already/ });
  assert.equal((await start({ cwd: repo, request: 'y', app: 'dice' })).app, 'dice');
});

test('start refuses an unknown --by', async () => {
  const { repo } = makeRepo();
  await rejects(start({ cwd: repo, request: 'x', by: 'robot' }), { message: /--by/ });
});

test('start refuses when branch build/<slug> already exists', async () => {
  const { repo } = makeRepo();
  git(repo, 'branch', 'build/taken');
  await rejects(start({ cwd: repo, request: 'taken' }), { message: /branch build\/taken exists/ });
});

test('start clears a worktree path holding only empty directories', async () => {
  const { root, repo } = makeRepo();
  fs.mkdirSync(path.join(wtPath(root, 'strength'), '.claude', '.cc-writes'), { recursive: true });
  const rec = await start({ cwd: repo, request: 'tweak', app: 'strength' });
  assert.equal(rec.worktree, wtPath(root, 'strength'));
  assert.equal(git(rec.worktree, 'branch', '--show-current'), 'build/strength');
  assert.ok(!fs.existsSync(path.join(rec.worktree, '.claude', '.cc-writes')));
});

test('start refuses a worktree path holding a file or a link', async () => {
  const { root, repo } = makeRepo();
  write(wtPath(root, 'kept'), 'notes/a.txt', 'mine\n');
  await rejects(start({ cwd: repo, request: 'kept' }), { message: /build-kept exists/ });
  assert.equal(fs.readFileSync(path.join(wtPath(root, 'kept'), 'notes/a.txt'), 'utf8'), 'mine\n');
  fs.mkdirSync(path.join(wtPath(root, 'linked'), 'd'), { recursive: true });
  fs.symlinkSync(root, path.join(wtPath(root, 'linked'), 'd', 'out'));
  await rejects(start({ cwd: repo, request: 'linked' }), { message: /build-linked exists/ });
  assert.ok(fs.lstatSync(path.join(wtPath(root, 'linked'), 'd', 'out')).isSymbolicLink());
});

test('start from a linked worktree adopts it and renames the branch', async () => {
  const { root, repo } = makeRepo();
  const dir = path.join(root, 'adopted');
  git(repo, 'worktree', 'add', dir, '-b', 'worktree-x', 'main');
  const rec = await start({ cwd: dir, request: 'x thing', by: 'solo' });
  assert.equal(rec.worktree, fs.realpathSync(dir));
  assert.equal(rec.branch, 'build/x-thing');
  assert.equal(rec.by, 'solo');
  assert.equal(git(dir, 'branch', '--show-current'), 'build/x-thing');
  assert.ok(!gitOk(repo, 'rev-parse', '--verify', '-q', 'refs/heads/worktree-x'));
  await rejects(start({ cwd: dir, request: 'another thing' }), { message: /already build/ });
  await rejects(start({ cwd: dir, request: 'x thing' }));
});

test('start adopts a worktree already on build/<slug>', async () => {
  const { root, repo, store } = makeRepo();
  const dir = path.join(root, 'adopted');
  git(repo, 'worktree', 'add', dir, '-b', 'build/x-thing', 'main');
  const rec = await start({ cwd: dir, request: 'x thing', by: 'solo' });
  assert.equal(rec.branch, 'build/x-thing');
  assert.equal(git(dir, 'branch', '--show-current'), 'build/x-thing');
  assert.equal(lines(store).length, 1);
});

test('start adopt refuses when build/<slug> exists on another branch', async () => {
  const { root, repo } = makeRepo();
  git(repo, 'branch', 'build/x-thing', 'main');
  const dir = path.join(root, 'adopted');
  git(repo, 'worktree', 'add', dir, '-b', 'worktree-x', 'main');
  await rejects(start({ cwd: dir, request: 'x thing' }), { message: /branch build\/x-thing exists/ });
  assert.equal(git(dir, 'branch', '--show-current'), 'worktree-x');
});

test('drop removes worktree and branch, and cannot run twice', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'gone' });
  commit(rec.worktree, 'apps/gone/index.html', 'x');
  const d = await drop({ cwd: repo, id: rec.id });
  assert.equal(d.state, 'dropped');
  assert.ok(!fs.existsSync(rec.worktree));
  assert.ok(!gitOk(repo, 'rev-parse', '--verify', '-q', `refs/heads/${rec.branch}`));
  await rejects(drop({ cwd: repo, id: rec.id }), { message: /is dropped/ });
});

test('drop of an adopted worktree removes that directory', async () => {
  const { root, repo } = makeRepo();
  const dir = path.join(root, 'adopted');
  git(repo, 'worktree', 'add', dir, '-b', 'worktree-y', 'main');
  const rec = await start({ cwd: dir, request: 'y thing', by: 'solo' });
  await drop({ cwd: repo, id: rec.id });
  assert.ok(!fs.existsSync(dir));
  assert.ok(!gitOk(repo, 'rev-parse', '--verify', '-q', `refs/heads/${rec.branch}`));
});

test('drop works when the worktree directory was already deleted', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'vanished' });
  fs.rmSync(rec.worktree, { recursive: true, force: true });
  const d = await drop({ cwd: repo, id: rec.id });
  assert.equal(d.state, 'dropped');
  assert.ok(!gitOk(repo, 'rev-parse', '--verify', '-q', `refs/heads/${rec.branch}`));
});

test('drop clears empty directories left at the worktree path', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'residue' });
  fs.rmSync(rec.worktree, { recursive: true, force: true });
  fs.mkdirSync(path.join(rec.worktree, '.claude', '.cc-writes'), { recursive: true });
  await drop({ cwd: repo, id: rec.id });
  assert.ok(!fs.existsSync(rec.worktree));
  const again = await start({ cwd: repo, request: 'residue' });
  assert.equal(again.worktree, rec.worktree);
});

test('start from a linked worktree on main is refused and main survives', async () => {
  const { root, repo } = makeRepo();
  git(repo, 'checkout', '-q', '-b', 'other');
  const dir = path.join(root, 'onmain');
  git(repo, 'worktree', 'add', dir, 'main');
  await rejects(start({ cwd: dir, request: 'from main' }), { message: /main/ });
  assert.ok(gitOk(repo, 'rev-parse', '--verify', '-q', 'refs/heads/main'));
  assert.equal(git(dir, 'branch', '--show-current'), 'main');
  assert.equal(readBuilds(repo).size, 0);
});

test('worktrees lists the main checkout first, then linked worktrees', async () => {
  const { repo } = makeRepo();
  const mainEntries = [fs.realpathSync(repo), fs.realpathSync(path.join(repo, 'gitdir'))];
  const before = worktrees(repo);
  assert.equal(before.length, 1);
  assert.ok(mainEntries.includes(before[0]), before[0]);
  const rec = await start({ cwd: repo, request: 'listed' });
  const after = worktrees(repo);
  assert.deepEqual(after, [before[0], fs.realpathSync(rec.worktree)]);
  assert.deepEqual(worktrees(rec.worktree), after);
});
