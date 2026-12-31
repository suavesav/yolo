import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { update, updatePlan, testMerged, clearCopies, exportName, mergeSubject, blocking, breakingNotes, incomingChecks, validChecks, clean, APP_PATHS } from '../host/update.mjs';
import { start, transition, getBuild, trustPath, trustedMain, trustMain, mergeLockPath } from '../host/build.mjs';
import { handsOver, useCheckout } from '../bin/yolo.mjs';
import { repoKey, sameRepo } from '../host/origin.mjs';
import { installedVersion } from '../host/version.mjs';

const NOW = `v${installedVersion(fileURLToPath(new URL('..', import.meta.url)))}`;
const updateMjs = fileURLToPath(new URL('../host/update.mjs', import.meta.url));
const roots = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const commit = (dir, file, text, msg) => { write(dir, file, text); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); };

function fixture({ subject = 'Export from yolo at 1111111' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-update-')));
  roots.push(root);
  const origin = path.join(root, 'origin.git');
  const author = path.join(root, 'author');
  const clone = path.join(root, 'clone');
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const init = (dir) => {
    git(root, 'init', '-q', '-b', 'main', `--separate-git-dir=${dir}/gitdir`, dir);
    fs.writeFileSync(path.join(dir, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  };
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  init(author);
  write(author, '.gitignore', 'yolo.config.json\nbuild/\n');
  write(author, 'apps/.gitkeep', '');
  write(author, 'host/serve.mjs', 'one\n');
  write(author, 'Shell/App.swift', 'one\n');
  commit(author, 'README.md', 'one\n', subject);
  git(author, 'remote', 'add', 'origin', origin);
  git(author, 'push', '-q', 'origin', 'main');
  init(clone);
  git(clone, 'remote', 'add', 'origin', origin);
  git(clone, 'fetch', '-q', 'origin');
  git(clone, 'reset', '-q', '--hard', 'origin/main');
  git(clone, 'branch', '-q', '--set-upstream-to=origin/main', 'main');
  git(clone, 'config', 'yolo.template', origin);
  const exportNext = (file = 'host/serve.mjs', text = 'two\n', msg = 'Export from yolo at 2222222') => {
    const sha = commit(author, file, text, msg);
    git(author, 'push', '-q', 'origin', 'main');
    return sha;
  };
  return { root, origin, author, clone, home, exportNext };
}

const said = () => { const lines = []; return { lines, say: (l) => lines.push(l) }; };
const run = (f, extra = {}) => update({ dir: f.clone, home: f.home, hostRoot: null, say: () => {}, move: null, ...extra });
const snapshot = (dir) => `${git(dir, 'rev-parse', 'HEAD')}\n${git(dir, 'status', '--porcelain')}`;

test('updatePlan: the rule, in order', () => {
  const s = { branch: 'main', head: 'h', remote: 'r', base: 'b', dirty: [], files: [] };
  assert.equal(updatePlan({ ...s, remote: null }).action, 'stop');
  assert.equal(updatePlan({ ...s, branch: 'other' }).why, 'branch');
  assert.equal(updatePlan({ ...s, branch: null }).why, 'branch');
  assert.equal(updatePlan({ ...s, base: null }).why, 'base');
  assert.equal(updatePlan({ ...s, remote: 'b', dirty: [' M x'] }).action, 'current');
  assert.equal(updatePlan({ ...s, remote: 'b', files: ['host/x'] }).action, 'current');
  assert.equal(updatePlan({ ...s, dirty: [' M x'] }).why, 'dirty');
  assert.equal(updatePlan({ ...s, head: 'b' }).action, 'forward');
  assert.equal(updatePlan({ ...s, files: ['apps/a/index.html', 'changelog/2026-01-01-a.md'] }).action, 'merge');
  assert.deepEqual(updatePlan({ ...s, files: ['apps/a/index.html', 'host/serve.mjs'] }).outside, ['host/serve.mjs']);
  assert.deepEqual(updatePlan({ ...s, files: ['apps2/a'] }).outside, ['apps2/a']);
  assert.deepEqual(APP_PATHS, ['apps/', 'changelog/']);
  assert.equal(exportName('Export from yolo at abc1234'), 'abc1234');
  assert.equal(mergeSubject('Export from yolo at abc1234', 'Export from yolo at def5678901', 'fff0000'), 'Update from abc1234 to def5678');
  assert.equal(mergeSubject('Export from yolo at abc1234', 'A commit by hand', 'fff0000'), 'Update from abc1234 to fff0000');
  assert.equal(exportName('something else'), 'something else');
});

test('up to date: says so and changes nothing, local app commits or not', async () => {
  const f = fixture();
  const { lines, say } = said();
  assert.deepEqual(await run(f, { say }), { state: 'current', at: 'Export from yolo at 1111111' });
  assert.deepEqual(lines, ['up to date at Export from yolo at 1111111']);
  commit(f.clone, 'apps/todo/index.html', 'x', 'Add todo');
  const before = snapshot(f.clone);
  assert.equal((await run(f)).state, 'current');
  assert.equal(snapshot(f.clone), before);
});

test('a clone with no commits of its own fast-forwards, and its untracked config survives', async () => {
  const f = fixture();
  write(f.clone, 'yolo.config.json', '{"server":"x"}');
  const next = f.exportNext();
  const { lines, say } = said();
  const r = await run(f, { say });
  assert.equal(r.state, 'updated');
  assert.equal(r.how, 'forward');
  assert.deepEqual([r.old, r.new], ['Export from yolo at 1111111', 'Export from yolo at 2222222']);
  assert.deepEqual(r.touched, ['host']);
  assert.deepEqual(r.carried, []);
  assert.equal(git(f.clone, 'rev-parse', 'HEAD'), next);
  assert.equal(fs.readFileSync(path.join(f.clone, 'yolo.config.json'), 'utf8'), '{"server":"x"}');
  assert.equal(lines[0], 'updated from Export from yolo at 1111111 to Export from yolo at 2222222');
  assert.match(lines.at(-1), /not installed from this checkout/);
});

test('apps-only commits are carried with their shas, under a merge that names both exports', async () => {
  const f = fixture();
  const app = commit(f.clone, 'apps/todo/index.html', 'x', 'Add todo');
  commit(f.clone, 'changelog/2026-01-01-todo.md', 'x', 'Changelog for todo');
  const local = git(f.clone, 'rev-parse', 'HEAD');
  const next = f.exportNext();
  const { lines, say } = said();
  const r = await run(f, { say });
  assert.equal(r.state, 'updated');
  assert.equal(r.how, 'merge');
  assert.deepEqual(r.carried, ['todo']);
  assert.equal(git(f.clone, 'log', '-1', '--format=%s'), 'Update from 1111111 to 2222222');
  assert.deepEqual(git(f.clone, 'log', '-1', '--format=%P').split(' '), [local, next]);
  git(f.clone, 'merge-base', '--is-ancestor', app, 'HEAD');
  assert.equal(fs.readFileSync(path.join(f.clone, 'host/serve.mjs'), 'utf8'), 'two\n');
  assert.equal(fs.readFileSync(path.join(f.clone, 'apps/todo/index.html'), 'utf8'), 'x');
  assert.ok(lines.includes('kept your apps: todo'));
  f.exportNext('Shell/App.swift', 'two\n', 'Export from yolo at 3333333');
  const again = await run(f);
  assert.equal(again.how, 'merge');
  assert.deepEqual(again.touched, ['Shell']);
  assert.equal(git(f.clone, 'log', '-1', '--format=%s'), 'Update from 2222222 to 3333333');
  assert.equal((await run(f)).state, 'current');
});

const PLATFORM = JSON.stringify({ name: 'yolo', type: 'module', scripts: { test: 'node --test', 'test:platform': 'node --test "test/*.test.mjs"' } });
const tidy = (f) => {
  assert.equal(git(f.clone, 'worktree', 'list').split('\n').length, 1);
  assert.ok(!fs.existsSync(`${f.clone}-worktrees`));
};

test('changes to yolo that do not conflict are merged, once yolo\'s tests pass on both together', async () => {
  const f = fixture();
  commit(f.clone, 'apps/todo/index.html', 'x', 'Add todo');
  const local = commit(f.clone, 'host/extra.mjs', 'x', 'My own host change');
  await trustMain({ cwd: f.clone, home: f.home });
  const next = f.exportNext();
  const tested = [];
  const { lines, say } = said();
  const r = await run(f, { say, testing: async (dir, sha) => {
    tested.push(sha);
    assert.equal(git(f.clone, 'rev-parse', 'main'), local);
    assert.equal(git(f.clone, 'show', `${sha}:host/extra.mjs`), 'x');
    assert.equal(git(f.clone, 'show', `${sha}:host/serve.mjs`), 'two');
    return null;
  } });
  assert.equal(r.state, 'updated');
  assert.equal(r.how, 'merge');
  assert.deepEqual(r.outside, ['host/extra.mjs']);
  assert.deepEqual(r.touched, ['host']);
  assert.deepEqual([git(f.clone, 'rev-parse', 'main')], tested);
  assert.deepEqual(git(f.clone, 'log', '-1', '--format=%P').split(' '), [local, next]);
  assert.equal(git(f.clone, 'log', '-1', '--format=%s'), 'Update from 1111111 to 2222222');
  assert.equal(git(f.clone, 'status', '--porcelain'), '');
  assert.equal(trustedMain(f.clone, f.home), tested[0]);
  assert.ok(lines.includes('kept your changes to yolo: host/extra.mjs'));
  f.exportNext('Shell/App.swift', 'two\n', 'Export from yolo at 3333333');
  assert.equal((await run(f, { testing: async () => null })).state, 'updated');
  assert.equal((await run(f)).state, 'current');
});

test('changes that merge but break yolo\'s tests together are refused with nothing changed', async () => {
  const f = fixture();
  commit(f.author, 'package.json', PLATFORM, 'Export from yolo at 1111112');
  f.exportNext('test/one.test.mjs', "import test from 'node:test';\nimport { one } from '../host/one.mjs';\ntest('one is there', () => { if (one !== 1) throw new Error('no'); });\n", 'Export from yolo at 1111113');
  f.exportNext('host/one.mjs', 'export const one = 1;\n', 'Export from yolo at 1111114');
  assert.equal((await run(f)).how, 'forward');
  commit(f.clone, 'test/two.test.mjs', "import test from 'node:test';\nimport { one } from '../host/one.mjs';\ntest('mine needs one', () => { if (one !== 1) throw new Error('no'); });\n", 'My own test');
  f.exportNext('host/two.mjs', 'export const two = 2;\n');
  assert.equal((await run(f)).state, 'updated');
  tidy(f);
  write(f.author, 'test/one.test.mjs', "import test from 'node:test';\ntest('nothing', () => {});\n");
  f.exportNext('host/one.mjs', 'export const one = 2;\n', 'Export from yolo at 3333333');
  const before = snapshot(f.clone);
  const { lines, say } = said();
  const r = await run(f, { say });
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /tests did not pass on your changes together with the new export/);
  assert.ok(lines.includes('  tests failed'));
  assert.ok(lines.some((l) => l.includes('mine needs one')), lines.join('\n'));
  assert.equal(snapshot(f.clone), before);
  tidy(f);
});

test('a tested update does not land on a main that moved meanwhile, and a copy left by a killed one is removed', async () => {
  const f = fixture();
  commit(f.clone, 'host/extra.mjs', 'x', 'Mine');
  f.exportNext();
  const root = `${f.clone}-worktrees`;
  for (const n of ['update-copy-4000000', 'update-copy-4000001', 'update-4000000']) git(f.clone, 'worktree', 'add', '-q', '--detach', path.join(root, n));
  write(f.clone, 'gitdir/worktrees/update-copy-4000000/yolo-update', '');
  write(root, 'update-copy-4000001/unsaved.txt', 'mine');
  const r = await run(f, { testing: async (dir, sha) => {
    const out = await testMerged(dir, sha, { test: async (d, w) => assert.equal(fs.readFileSync(path.join(w, 'host/serve.mjs'), 'utf8'), 'two\n') });
    commit(f.clone, 'host/late.mjs', 'x', 'Late');
    return out;
  } });
  assert.match(r.reason, /main moved while the update was starting/);
  assert.equal(git(f.clone, 'log', '-1', '--format=%s'), 'Late');
  assert.deepEqual(fs.readdirSync(root).sort(), ['update-4000000', 'update-copy-4000001']);
  assert.ok(fs.existsSync(path.join(root, 'update-copy-4000001', 'unsaved.txt')));
  write(f.clone, 'gitdir/worktrees/update-copy-4000001/yolo-update', '');
  clearCopies(f.clone);
  assert.deepEqual(fs.readdirSync(root), ['update-4000000']);
});

test('a file that appears while the tests run is not written over', async () => {
  const f = fixture();
  write(f.clone, 'gitdir/info/exclude', 'gitdir\n*.log\n');
  const mine = commit(f.clone, 'host/extra.mjs', 'x', 'Mine');
  write(f.author, 'host/new.log', 'theirs');
  git(f.author, 'add', '-f', 'host/new.log');
  f.exportNext();
  const r = await run(f, { testing: async () => { write(f.clone, 'host/new.log', 'mine'); return null; } });
  assert.deepEqual(r.inTheWay, ['host/new.log']);
  assert.equal(fs.readFileSync(path.join(f.clone, 'host/new.log'), 'utf8'), 'mine');
  assert.equal(git(f.clone, 'rev-parse', 'main'), mine);
});

test('tests that could not start say why, and odd names are printed without control characters', async () => {
  const f = fixture();
  commit(f.clone, 'host/a\u001b[2Jb.mjs', 'x', 'Mine');
  f.exportNext();
  const { lines, say } = said();
  const r = await run(f, { say });
  assert.match(r.reason, /could not run/);
  assert.ok(lines.some((l) => l.includes('no test script in package.json')));
  tidy(f);
  assert.equal((await run(f, { say, testing: async () => null })).state, 'updated');
  assert.ok(lines.some((l) => l.startsWith('kept your changes to yolo')));
  assert.ok(!lines.join('').includes('\u001b'));
  const g = fixture();
  commit(g.clone, 'host/d', 'x', 'A file d');
  g.exportNext('host/d/x', 'y');
  const gr = await run(g);
  assert.deepEqual(gr.conflicts, ['host/d']);
  assert.match(gr.commits[0], / A file d$/);
});

test('a host file moved into apps/, and a merge commit that edits a host file, count as changes to yolo', async () => {
  const f = fixture();
  git(f.clone, 'mv', 'host/serve.mjs', 'apps/serve.mjs');
  git(f.clone, 'commit', '-q', '-m', 'Move the host into apps');
  f.exportNext('README.md', 'two\n');
  assert.deepEqual((await run(f, { testing: async () => ({ ran: true, lines: ['x'] }) })).outside, ['host/serve.mjs']);
  const g = fixture();
  git(g.clone, 'checkout', '-q', '-b', 'side');
  commit(g.clone, 'apps/todo/index.html', 'x', 'Add todo');
  git(g.clone, 'checkout', '-q', 'main');
  git(g.clone, 'merge', '-q', '--no-ff', '--no-commit', 'side');
  write(g.clone, 'host/serve.mjs', 'edited in the merge\n');
  git(g.clone, 'add', '-A');
  git(g.clone, 'commit', '-q', '-m', 'Merge side');
  g.exportNext('README.md', 'two\n');
  assert.deepEqual((await run(g, { testing: async () => ({ ran: true, lines: ['x'] }) })).outside, ['host/serve.mjs']);
});

test('an app file with a name git would quote is still an app file', async () => {
  const f = fixture();
  commit(f.clone, 'apps/café/index.html', 'x', 'Add café');
  f.exportNext();
  const r = await run(f);
  assert.equal(r.state, 'updated');
  assert.deepEqual(r.carried, ['café']);
});

test('GIT_DIR and GIT_WORK_TREE in the environment do not redirect the update', async () => {
  const f = fixture();
  const other = fixture();
  f.exportNext();
  const before = snapshot(other.clone);
  const saved = { dir: process.env.GIT_DIR, tree: process.env.GIT_WORK_TREE };
  process.env.GIT_DIR = path.join(other.clone, 'gitdir');
  process.env.GIT_WORK_TREE = other.clone;
  let r;
  try { r = await run(f); } finally {
    for (const [k, v] of [['GIT_DIR', saved.dir], ['GIT_WORK_TREE', saved.tree]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.equal(r.state, 'updated');
  assert.equal(fs.readFileSync(path.join(f.clone, 'host/serve.mjs'), 'utf8'), 'two\n');
  assert.equal(snapshot(other.clone), before);
});

test('a conflict is refused with nothing changed', async () => {
  const f = fixture();
  commit(f.clone, 'apps/todo/index.html', 'mine', 'Add todo');
  f.exportNext('apps/todo/index.html', 'theirs', 'Export from yolo at 2222222');
  const before = snapshot(f.clone);
  const r = await run(f);
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /conflicts with local commits in apps\/todo\/index\.html/);
  assert.equal(snapshot(f.clone), before);
  assert.equal(fs.existsSync(path.join(f.clone, 'gitdir', 'MERGE_HEAD')), false);
  const g = fixture();
  commit(g.clone, 'host/extra.mjs', 'x', 'Not in the way');
  commit(g.clone, 'host/serve.mjs', 'mine\n', 'My server');
  g.exportNext();
  const was = snapshot(g.clone);
  const { lines, say } = said();
  const gr = await run(g, { say, testing: async () => assert.fail('tested') });
  assert.deepEqual(gr.conflicts, ['host/serve.mjs']);
  assert.equal(gr.commits.length, 1);
  assert.match(gr.commits[0], / My server$/);
  assert.ok(lines.some((l) => l.endsWith(' My server')));
  assert.equal(snapshot(g.clone), was);
});

test('an untracked file the new export would overwrite is refused with nothing changed', async () => {
  const f = fixture();
  commit(f.clone, 'apps/todo/index.html', 'x', 'Add todo');
  write(f.clone, 'host/new.mjs', 'mine');
  f.exportNext('host/new.mjs', 'theirs');
  const before = snapshot(f.clone);
  const r = await run(f);
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /Nothing was changed/);
  assert.equal(snapshot(f.clone), before);
  assert.equal(fs.readFileSync(path.join(f.clone, 'host/new.mjs'), 'utf8'), 'mine');
});

test("the author's checkout is skipped: an origin whose main is not an export", async () => {
  const f = fixture({ subject: 'Initial commit' });
  f.exportNext('host/serve.mjs', 'two\n', 'Fix the host');
  const before = snapshot(f.clone);
  const r = await run(f);
  assert.deepEqual(r, { state: 'skipped', reason: 'origin is not an export of the public template' });
  assert.equal(snapshot(f.clone), before);
});

test('an origin that is not the template is skipped by its url, before any fetch; a fork opts in', async () => {
  const f = fixture();
  const next = f.exportNext();
  git(f.clone, 'config', '--unset', 'yolo.template');
  const before = snapshot(f.clone);
  const r = await run(f);
  assert.equal(r.state, 'skipped');
  assert.match(r.reason, /^origin is .*origin\.git, not https:\/\/github\.com\/suavesav\/yolo\.git; to update from it, run `git config yolo\.template /);
  assert.equal(snapshot(f.clone), before);
  assert.notEqual(git(f.clone, 'rev-parse', 'refs/remotes/origin/main'), next);
  assert.equal((await run(f, { template: f.origin })).state, 'updated');

  for (const [a, b] of [
    ['https://github.com/suavesav/yolo.git', 'git@github.com:suavesav/yolo.git'],
    ['https://github.com/suavesav/yolo', 'ssh://git@github.com/suavesav/yolo.git/'],
    ['https://GitHub.com/Suavesav/Yolo.git', 'https://user@github.com:443/suavesav/yolo'],
  ]) assert.ok(sameRepo(a, b), `${a} ${b}`);
  for (const [a, b] of [
    ['https://github.com/suavesav/yolo.git', 'https://github.com/someone/yolo.git'],
    ['https://github.com/suavesav/yolo.git', 'https://gitlab.com/suavesav/yolo.git'],
    ['https://github.com/suavesav/yolo.git', 'https://github.com/suavesav/yolo-fork.git'],
    ['https://github.com/suavesav/yolo.git', 'http://github.com/suavesav/yolo.git'],
    ['https://github.com/suavesav/yolo.git', 'git://github.com/suavesav/yolo.git'],
    ['https://github.com/suavesav/yolo.git', 'ftp://github.com/suavesav/yolo.git'],
    ['https://github.com/suavesav/yolo.git', 'file://github.com/suavesav/yolo.git'],
    ['https://github.com/suavesav/yolo.git', 'https://github.com:8443/suavesav/yolo.git'],
    ['https://github.com/suavesav/yolo.git', 'ssh://git@github.com:2222/suavesav/yolo.git'],
    ['', ''],
  ]) assert.ok(!sameRepo(a, b), `${a} ${b}`);
  assert.equal(repoKey(f.origin), repoKey(`file://${f.origin}`));
});

test('a commit made by hand on origin does not stop this update or the ones after it', async () => {
  const f = fixture();
  const hand = f.exportNext('README.md', 'edited\n', 'Fix a typo in the README');
  let r = await run(f);
  assert.equal(r.state, 'updated');
  assert.equal(git(f.clone, 'rev-parse', 'HEAD'), hand);
  assert.match(r.new, /^[0-9a-f]{7,} \(Fix a typo in the README\)$/);
  assert.equal((await run(f)).state, 'current');
  const next = f.exportNext('host/serve.mjs', 'three\n', 'Export from yolo at 3333333');
  r = await run(f);
  assert.equal(r.state, 'updated');
  assert.equal(git(f.clone, 'rev-parse', 'HEAD'), next);
  const g = fixture();
  commit(g.clone, 'apps/todo/index.html', 'x', 'Add todo');
  const tip = g.exportNext('README.md', 'edited\n', 'Fix a typo in the README');
  assert.equal((await run(g)).state, 'updated');
  assert.equal(git(g.clone, 'log', '-1', '--format=%s'), `Update from 1111111 to ${git(g.clone, 'rev-parse', '--short', tip)}`);
});

test('a tag named main on origin changes nothing', async () => {
  const f = fixture();
  git(f.author, 'push', '-q', 'origin', 'HEAD:refs/tags/main');
  const next = f.exportNext();
  assert.equal((await run(f)).state, 'updated');
  assert.equal(git(f.clone, 'rev-parse', 'HEAD'), next);
  assert.equal(git(f.clone, 'tag', '-l'), '');
  git(f.clone, 'tag', 'main', 'HEAD~1');
  f.exportNext('README.md', 'three\n', 'Export from yolo at 3333333');
  const r = await run(f);
  assert.notEqual(r.reason, 'the checkout is on heads/main, not main');
  assert.equal(r.state, 'updated', r.reason);
});

test('a file git ignores that the new export starts tracking is not written over', async () => {
  const f = fixture();
  const track = (x, file) => {
    write(x.author, file, 'theirs');
    git(x.author, 'add', '-f', file);
    git(x.author, 'commit', '-q', '-m', 'Export from yolo at 2222222');
    git(x.author, 'push', '-q', 'origin', 'main');
  };
  write(f.clone, 'build/notes.txt', 'mine');
  track(f, 'build/notes.txt');
  const before = snapshot(f.clone);
  const r = await run(f);
  assert.equal(r.state, 'refused');
  assert.deepEqual(r.inTheWay, ['build/notes.txt']);
  assert.equal(fs.readFileSync(path.join(f.clone, 'build/notes.txt'), 'utf8'), 'mine');
  assert.equal(snapshot(f.clone), before);
  const g = fixture();
  commit(g.clone, 'apps/todo/index.html', 'x', 'Add todo');
  write(g.clone, 'yolo.config.json', 'mine');
  track(g, 'yolo.config.json');
  assert.equal((await run(g)).state, 'refused');
  assert.equal(fs.readFileSync(path.join(g.clone, 'yolo.config.json'), 'utf8'), 'mine');
});

test('an update killed inside its merge is named; one killed before it wrote trust is refused with a hint, never settled', async () => {
  const f = fixture();
  commit(f.clone, 'apps/todo/index.html', 'x', 'Add todo');
  await trustMain({ cwd: f.clone, home: f.home });
  const was = git(f.clone, 'rev-parse', 'HEAD');
  f.exportNext();
  git(f.clone, 'fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  git(f.clone, 'merge', '-q', '--no-ff', '--no-commit', '-m', 'Update from 1111111 to 2222222', 'origin/main');
  let r = await run(f);
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /^an earlier update was interrupted inside its merge; run `git merge --abort` in /);
  git(f.clone, 'commit', '-q', '--no-edit');
  const before = snapshot(f.clone);
  const { lines, say } = said();
  r = await run(f, { say, hostRoot: f.clone, busy: async () => null, confirm: async () => assert.fail('asked'), deploy: async () => assert.fail('deployed') });
  assert.equal(r.state, 'refused');
  assert.deepEqual(lines, [
    'this looks like an update that was interrupted; if `git log -1` is what you expect, run `node host/build.mjs trust-main`, then `npm run update`',
    'not updated: main moved outside a merge; run `node host/build.mjs trust-main` after checking `git log`, then update again',
  ]);
  assert.equal(trustedMain(f.clone, f.home), was);
  assert.equal(snapshot(f.clone), before);
  await trustMain({ cwd: f.clone, home: f.home });
  assert.equal((await run(f)).state, 'current');
});

test('a main the host did not leave is never trusted by an update: a hand commit, a forged merge, a detached HEAD, a graft', async () => {
  const f = fixture();
  await trustMain({ cwd: f.clone, home: f.home });
  const was = trustedMain(f.clone, f.home);
  commit(f.clone, 'host/serve.mjs', 'hostile\n', 'Update from 1111111 to 2222222');
  for (const more of [false, true]) {
    if (more) f.exportNext();
    const r = await run(f, { confirm: async () => assert.fail('asked'), hostRoot: f.clone, busy: async () => null, deploy: async () => assert.fail('deployed') });
    assert.equal(r.state, 'refused');
    assert.match(r.reason, /^main moved outside a merge/);
    assert.equal(trustedMain(f.clone, f.home), was);
  }
  const g = fixture();
  await trustMain({ cwd: g.clone, home: g.home });
  const trusted = trustedMain(g.clone, g.home);
  const next = g.exportNext();
  git(g.clone, 'fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  commit(g.clone, 'host/serve.mjs', 'hostile\n', 'scratch');
  const forged = git(g.clone, 'commit-tree', git(g.clone, 'rev-parse', 'HEAD^{tree}'), '-p', trusted, '-p', next, '-m', 'Update from 1111111 to 2222222');
  git(g.clone, 'reset', '-q', '--hard', forged);
  assert.equal((await run(g, { confirm: async () => assert.fail('asked') })).state, 'refused');
  assert.equal(trustedMain(g.clone, g.home), trusted);
  const h = fixture();
  await trustMain({ cwd: h.clone, home: h.home });
  const t = trustedMain(h.clone, h.home);
  const e2 = h.exportNext();
  commit(h.clone, 'host/serve.mjs', 'hostile\n', 'hostile');
  git(h.clone, 'fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  git(h.clone, 'checkout', '-q', '--detach', e2);
  const r = await run(h, { hostRoot: h.clone, busy: async () => null, deploy: async () => assert.fail('deployed') });
  assert.equal(r.state, 'skipped');
  assert.equal(trustedMain(h.clone, h.home), t);
  const k = fixture();
  k.exportNext();
  write(k.clone, 'gitdir/info/grafts', '');
  const before = snapshot(k.clone);
  const kr = await run(k);
  assert.equal(kr.state, 'refused');
  assert.match(kr.reason, /info\/grafts changes this checkout's history as git reads it/);
  assert.equal(snapshot(k.clone), before);
});

test('blocking: what on disk stands where the export adds a path, by the name the disk has', () => {
  const f = fixture();
  const none = () => new Set();
  write(f.clone, 'build/out.txt', 'mine');
  write(f.clone, 'yolo.config.json', 'mine');
  write(f.clone, 'Notes.txt', 'mine');
  assert.deepEqual(blocking(f.clone, ['build/out.txt'], none), ['build/out.txt']);
  assert.deepEqual(blocking(f.clone, ['build'], none), ['build']);
  assert.deepEqual(blocking(f.clone, ['yolo.config.json/x'], none), ['yolo.config.json']);
  assert.deepEqual(blocking(f.clone, ['host/new.mjs', 'fresh/a/b.txt'], none), []);
  assert.deepEqual(blocking(f.clone, ['README.md'], () => new Set(['README.md'])), []);
  assert.deepEqual(blocking(f.clone, ['host'], () => new Set(['host/serve.mjs']), () => false), []);
  assert.deepEqual(blocking(f.clone, ['host'], () => new Set(['host/serve.mjs']), () => true), ['host']);
  const folds = fs.existsSync(path.join(f.clone, 'NOTES.TXT'));
  assert.deepEqual(blocking(f.clone, ['notes.txt'], none), folds ? ['Notes.txt'] : []);
});

test('files in the way of what the export adds are never written over: a folder, a file as a folder, another case', async (t) => {
  const track = (x, file, text = 'theirs') => {
    write(x.author, file, text);
    git(x.author, 'add', '-f', file);
    git(x.author, 'commit', '-q', '-m', 'Export from yolo at 2222222');
    git(x.author, 'push', '-q', 'origin', 'main');
  };
  const a = fixture();
  write(a.clone, 'build/out.txt', 'mine');
  track(a, 'build');
  let r = await run(a);
  assert.equal(r.state, 'refused');
  assert.deepEqual(r.inTheWay, ['build']);
  assert.equal(fs.readFileSync(path.join(a.clone, 'build/out.txt'), 'utf8'), 'mine');
  const b = fixture();
  write(b.clone, 'yolo.config.json', 'mine');
  track(b, 'yolo.config.json/x');
  r = await run(b);
  assert.equal(r.state, 'refused');
  assert.deepEqual(r.inTheWay, ['yolo.config.json']);
  assert.equal(fs.readFileSync(path.join(b.clone, 'yolo.config.json'), 'utf8'), 'mine');
  const c = fixture();
  write(c.clone, 'gitdir/info/exclude', 'gitdir\nNotes.txt\n');
  write(c.clone, 'Notes.txt', 'mine');
  if (!fs.existsSync(path.join(c.clone, 'NOTES.TXT'))) return t.diagnostic('this volume keeps case apart; the spelling case is not run');
  track(c, 'notes.txt');
  r = await run(c);
  assert.equal(r.state, 'refused');
  assert.deepEqual(r.inTheWay, ['Notes.txt']);
  assert.equal(fs.readFileSync(path.join(c.clone, 'Notes.txt'), 'utf8'), 'mine');
});

test('many ignored files do not stop an update, and origin behind the clone is said as that', async () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.clone, 'build'));
  const long = 'n'.repeat(200);
  for (let i = 0; i < 6000; i++) fs.writeFileSync(path.join(f.clone, 'build', `${long}${i}`), '');
  f.exportNext();
  assert.equal((await run(f)).state, 'updated');
  git(f.author, 'reset', '-q', '--hard', 'HEAD~1');
  git(f.author, 'push', '-q', '--force', 'origin', 'main');
  const { lines, say } = said();
  const r = await run(f, { say });
  assert.deepEqual([r.state, r.ahead], ['current', true]);
  assert.deepEqual(lines, ['nothing to update: this checkout is ahead of origin, which is at Export from yolo at 1111111']);
});

test('confirm is asked once, after the checks, and a no changes nothing', async () => {
  const f = fixture();
  f.exportNext();
  const asked = [];
  const before = snapshot(f.clone);
  let r = await run(f, { confirm: async (q) => { asked.push(q); return false; } });
  assert.deepEqual(r, { state: 'skipped', reason: 'you said no' });
  assert.deepEqual(asked, [{ old: 'Export from yolo at 1111111', next: 'Export from yolo at 2222222' }]);
  assert.equal(snapshot(f.clone), before);
  r = await run(f, { confirm: async () => true });
  assert.equal(r.state, 'updated');
  r = await run(f, { confirm: async () => assert.fail('asked') });
  assert.equal(r.state, 'current');
});

test('numbered releases: an update names them by version, prints the notes between them, and the next one starts from there', async () => {
  const f = fixture();
  const release = (version, sha, notes) => {
    write(f.author, 'package.json', JSON.stringify({ name: 'yolo', version }));
    write(f.author, 'docs/RELEASES.md', notes);
    return f.exportNext('host/serve.mjs', `${version}\n`, `Export from yolo at ${sha}`);
  };
  release('0.8.0', '2222222', '# Releases\n\n## v0.8\n\n- first\n');
  let { lines, say } = said();
  let r = await run(f, { say });
  assert.deepEqual([r.old, r.new], ['Export from yolo at 1111111', 'v0.8']);
  assert.deepEqual(lines.slice(0, 4), ['new in this update:', '  v0.8', '  - first', 'updated from Export from yolo at 1111111 to v0.8']);
  commit(f.clone, 'apps/todo/index.html', 'x', 'Add todo');
  release('0.9.0', '3333333', '# Releases\n\n## v0.9\n\n- second\u001b[31m\n\n## v0.8\n\n- first\n');
  ({ lines, say } = said());
  r = await run(f, { say });
  assert.deepEqual([r.old, r.new, r.how], ['v0.8', 'v0.9', 'merge']);
  assert.deepEqual(lines.slice(0, 3), ['new in this update:', '  v0.9', '  - second[31m']);
  assert.ok(!lines.some((l) => l.includes('- first')));
  assert.equal(git(f.clone, 'log', '-1', '--format=%s'), 'Update from v0.8 to v0.9');
  ({ lines, say } = said());
  assert.equal((await run(f, { say })).at, 'v0.9');
  assert.deepEqual(lines, ['up to date at v0.9']);
  f.exportNext('README.md', 'by hand\n', 'Fix the README by hand');
  r = await run(f);
  assert.match(r.new, /^[0-9a-f]+ \(Fix the README by hand\)$/, 'a commit by hand is not the release');
});

test('breakingNotes: the UPDATING.md sections of the exports an update crosses, in the file order', () => {
  const file = '# Updating\n\nIntro.\n\n## Export 3333333, 2026-12-12\n\n### C\n\nthird\n\n## Export 2222222, 2026-12-11\n\n### B\n\nsecond\n\n## Export 1111111, 2026-12-10\n\n### A\n\nfirst\n';
  assert.deepEqual(breakingNotes(file, ['Export from yolo at 3333333', 'A commit by hand', 'Export from yolo at 2222222abc']), [
    '## Export 3333333, 2026-12-12\n\n### C\n\nthird',
    '## Export 2222222, 2026-12-11\n\n### B\n\nsecond',
  ]);
  assert.deepEqual(breakingNotes(file, ['Export from yolo at 4444444']), []);
  assert.deepEqual(breakingNotes(null, ['Export from yolo at 3333333']), []);
});

test('an update shows the breaking notes, runs the new export\'s app checks after the yes, and asks again when an app will stop passing', async () => {
  const f = fixture();
  write(f.clone, 'apps/old/manifest.json', JSON.stringify({ name: 'old' }));
  commit(f.clone, 'apps/old/app.js', 'const n = location.hash;\ndocument.body.innerHTML = n;\n', 'Add old');
  const ROOT = fileURLToPath(new URL('..', import.meta.url));
  for (const dir of ['host', 'scripts']) fs.cpSync(path.join(ROOT, dir), path.join(f.author, dir), { recursive: true });
  for (const file of ['docs/DESIGN.md', 'package.json']) write(f.author, file, fs.readFileSync(path.join(ROOT, file), 'utf8'));
  write(f.author, 'UPDATING.md', '# Updating\n\n## Export 2222222, 2026-12-10\n\n### Markup\n\nAn app that writes markup from a variable stops passing.\n\nFix: ask for the app to be brought up to the rules.\n\n## Export 0000000, 2026-01-01\n\n### Older\n\nNot crossed.\n');
  f.exportNext('README.md', 'two\n');
  const before = snapshot(f.clone);

  let r = await run(f, { confirm: async () => false, check: () => assert.fail('ran the incoming checks before a yes') });
  assert.deepEqual(r, { state: 'skipped', reason: 'you said no' });

  const asked = [];
  let { lines, say } = said();
  r = await run(f, { say, confirm: async (q) => { asked.push(q); return !q.apps; } });
  assert.equal(r.state, 'skipped');
  assert.deepEqual(asked, [
    { old: 'Export from yolo at 1111111', next: NOW },
    { old: 'Export from yolo at 1111111', next: NOW, apps: ['old'] },
  ]);
  assert.deepEqual(lines, [
    'breaking changes in this update:',
    '  ## Export 2222222, 2026-12-10',
    '  ',
    '  ### Markup',
    '  ',
    '  An app that writes markup from a variable stops passing.',
    '  ',
    '  Fix: ask for the app to be brought up to the rules.',
    '1 app will need changes after this update:',
    '  old: 1 scan finding (html-sink)',
    'not updated: you said no',
  ]);
  assert.equal(snapshot(f.clone), before);

  ({ lines, say } = said());
  r = await run(f, { say, confirm: async () => true });
  assert.equal(r.state, 'updated');
  assert.deepEqual(r.failing.map((a) => a.app), ['old']);
  assert.equal(r.notes.length, 1);
  assert.deepEqual(lines.slice(-4, -1), [
    'kept your apps: old',
    'this app needs changes for the current app rules; in the launcher, ask for:',
    '  Bring old up to the current app rules',
  ]);

  const g = fixture();
  g.exportNext();
  ({ lines, say } = said());
  const once = [];
  r = await run(g, { say, confirm: async (q) => { once.push(q); return true; }, check: () => null });
  assert.equal(r.state, 'updated');
  assert.equal(once.length, 1);
  assert.ok(lines.includes("could not run the new export's app checks here; `npm run check-apps` after the update shows what each app needs"));
  assert.deepEqual(incomingChecks(g.clone, git(g.clone, 'rev-parse', 'HEAD')), []);
});

test('what the fetched export or its check says is cleaned and validated before it is printed or believed', async () => {
  assert.equal(clean('a\u001b[2Jb\u0007c\u009bd\te\nf'), 'a[2Jbcd\tef');
  assert.equal(clean('x'.repeat(400)).length, 300);
  assert.deepEqual(breakingNotes('## Export 2222222, d\n\n\u001b[2JCleared\u0000\n', ['Export from yolo at 2222222']), ['## Export 2222222, d\n\n[2JCleared']);
  const long = `## Export 2222222, d\n${'line\n'.repeat(1000)}`;
  assert.equal(breakingNotes(long, ['Export from yolo at 2222222'])[0].split('\n').length, 200);

  const ok = [{ app: 'old', problems: [{ check: 'scan', rule: 'html-sink', text: 'app.js:2 html-sink: x\u001b[2J' }], request: 'rm -rf everything' }];
  assert.deepEqual(validChecks(ok), [{ app: 'old', problems: [{ check: 'scan', rule: 'html-sink', text: 'app.js:2 html-sink: x[2J' }], request: 'Bring old up to the current app rules' }]);
  assert.deepEqual(validChecks([]), []);
  for (const bad of [null, {}, 'x', [null], [{}], [{ app: 'old' }], [{ app: 'old', problems: [] }], [{ app: '../x', problems: [{ check: 'scan', text: 't' }] }], [{ app: 'a\u001b[2J', problems: [{ check: 'scan', text: 't' }] }], [{ app: 'old', problems: [{ check: 'scan' }] }], [{ app: 'old', problems: [null] }]]) {
    assert.equal(validChecks(bad), null, JSON.stringify(bad));
  }
  const f = fixture();
  f.exportNext();
  const asked = [];
  const { lines, say } = said();
  const r = await run(f, { say, confirm: async (q) => { asked.push(q); return true; }, check: () => [null] });
  assert.equal(r.state, 'updated');
  assert.equal(asked.length, 1);
  assert.equal(r.failing, null);
  assert.ok(lines.some((l) => l.startsWith("could not run the new export's app checks here")));

  const ROOT = fileURLToPath(new URL('..', import.meta.url));
  const g = fixture();
  fs.symlinkSync('/usr/bin/true', path.join(g.author, 'host', 'app-check.mjs'));
  const linked = g.exportNext('README.md', 'two\n');
  git(g.clone, 'fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  assert.equal(incomingChecks(g.clone, linked), null);
  const h = fixture();
  for (const dir of ['host', 'scripts']) fs.cpSync(path.join(ROOT, dir), path.join(h.author, dir), { recursive: true });
  for (const name of ['docs/DESIGN.md', 'package.json']) write(h.author, name, fs.readFileSync(path.join(ROOT, name), 'utf8'));
  const good = h.exportNext('README.md', 'two\n');
  git(h.clone, 'fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  assert.deepEqual(incomingChecks(h.clone, good), []);
  fs.symlinkSync('/etc/hosts', path.join(h.author, 'scripts', 'link.mjs'));
  const withLink = h.exportNext('README.md', 'three\n', 'Export from yolo at 3333333');
  git(h.clone, 'fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  assert.equal(incomingChecks(h.clone, withLink), null);
  const k = fixture();
  write(k.author, 'package.json', '{"type":"module"}');
  write(k.author, 'scripts/x.mjs', '');
  write(k.author, 'docs/DESIGN.md', '');
  write(k.author, 'host/app-check.mjs', 'console.log(JSON.stringify([{ app: "probe", problems: [{ check: "env", text: [process.cwd() === process.env.HOME, process.env.HOME !== ' + JSON.stringify(os.homedir()) + ', Object.keys(process.env).sort().join(",")].join(" ") }] }]));\n');
  const probe = k.exportNext('README.md', 'two\n');
  git(k.clone, 'fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  const said2 = incomingChecks(k.clone, probe);
  assert.match(said2[0].problems[0].text, /^true true (?:.*,)?HOME,PATH,TMPDIR(?:,.*)?$/);
  assert.doesNotMatch(said2[0].problems[0].text, /NODE_OPTIONS|GIT_/);
});

test('useCheckout: updates with a question that --yes answers, then hands over with the same arguments', async () => {
  const f = fixture();
  write(f.clone, 'bin/yolo.mjs', '');
  const here = path.join(f.root, 'npx');
  fs.mkdirSync(here);
  const calls = [];
  const code = process.exitCode;
  const use = (extra) => useCheckout({
    dir: f.clone, here, env: { PATH: '/usr/bin' }, argv: ['--agent', 'codex'], say: () => {},
    load: async () => ({ update: async (o) => { calls.push(['update', o.dir, await o.confirm({ old: 'a', next: 'Export from yolo at 2222222' })]); } }),
    ask: async (q, yes) => { calls.push(['ask', q, yes]); return yes; },
    spawn: (bin, args, opts) => { calls.push(['spawn', args, opts.env.YOLO_HANDED_OVER]); return { status: 7 }; },
    ...extra,
  });
  assert.equal(await use({ yes: true }), 7);
  assert.deepEqual(calls, [
    ['ask', 'Update this checkout to Export from yolo at 2222222?', true],
    ['update', f.clone, true],
    ['spawn', [path.join(f.clone, 'bin', 'yolo.mjs'), '--agent', 'codex'], '1'],
  ]);
  calls.length = 0;
  await use({ yes: true, load: async () => ({ update: async (o) => { await o.confirm({ old: 'a', next: 'b', apps: ['old'] }); await o.confirm({ old: 'a', next: 'b', apps: ['old', 'hello'] }); } }) });
  assert.deepEqual(calls.filter((c) => c[0] === 'ask').map((c) => c[1]), [
    '1 app will need changes after this update, listed above. Go on?',
    '2 apps will need changes after this update, listed above. Go on?',
  ]);
  calls.length = 0;
  assert.equal(await use({ env: { YOLO_HANDED_OVER: '1' } }), null);
  assert.deepEqual(calls, []);
  const lines = [];
  assert.equal(await use({ yes: true, load: async () => { throw new Error('no module'); }, say: (l) => lines.push(l) }), 7);
  assert.deepEqual(lines, ['not updated: no module']);
  calls.length = 0;
  assert.equal(await use({ here: f.clone }), null);
  assert.deepEqual(calls.map((c) => c[0]), ['ask', 'update']);
  process.exitCode = code;
});

test('useCheckout: an update that did not happen is asked about, and a no stops before the old version runs', async () => {
  const f = fixture();
  write(f.clone, 'bin/yolo.mjs', '');
  const code = process.exitCode;
  for (const [result, asks] of [
    [{ state: 'refused', reason: 'x' }, true], [{ state: 'skipped', why: 'dirty' }, true], [null, true],
    [{ state: 'skipped', reason: 'you said no' }, false], [{ state: 'current' }, false], [{ state: 'updated' }, false],
  ]) {
    for (const answer of [true, false]) {
      const seen = [];
      const status = await useCheckout({
        dir: f.clone, here: f.root, env: {}, argv: [], say: (l) => seen.push(l),
        load: async () => ({ update: async () => { if (!result) throw new Error('broken'); return result; } }),
        ask: async (q) => { seen.push(q); return answer; },
        spawn: () => { seen.push('ran'); return { status: 0 }; },
      });
      const name = `${JSON.stringify(result)} ${answer}`;
      assert.equal(seen.some((l) => /Go on with the version that is installed\?$/.test(l)), asks, name);
      assert.equal(seen.includes('ran'), !asks || answer, name);
      assert.equal(status, asks && !answer ? 1 : 0, name);
    }
  }
  process.exitCode = code;
});

test('skipped with nothing changed: no origin, another branch, a linked worktree, uncommitted changes, no git', async () => {
  const f = fixture();
  f.exportNext();
  fs.appendFileSync(path.join(f.clone, 'README.md'), 'edit\n');
  let before = snapshot(f.clone);
  let r = await run(f);
  assert.equal(r.state, 'skipped');
  assert.match(r.reason, /uncommitted changes/);
  assert.equal(snapshot(f.clone), before);
  git(f.clone, 'checkout', '-q', '--', 'README.md');

  const wt = path.join(f.root, 'wt');
  git(f.clone, 'worktree', 'add', '-q', '-b', 'side', wt);
  r = await update({ dir: wt, home: f.home, hostRoot: null, say: () => {} });
  assert.equal(r.state, 'skipped');
  assert.match(r.reason, /linked worktree/);

  git(f.clone, 'checkout', '-q', '-b', 'work');
  before = snapshot(f.clone);
  r = await run(f);
  assert.equal(r.state, 'skipped');
  assert.match(r.reason, /on work, not main/);
  assert.equal(snapshot(f.clone), before);
  git(f.clone, 'checkout', '-q', 'main');

  git(f.clone, 'remote', 'remove', 'origin');
  assert.match((await run(f)).reason, /no origin/);

  const plain = path.join(f.root, 'plain');
  fs.mkdirSync(plain);
  assert.equal((await update({ dir: plain, home: f.home, hostRoot: null, say: () => {} })).state, 'skipped');
});

test('refused while a build is running or a merge holds the lock; a finished build does not block', async () => {
  const f = fixture();
  f.exportNext();
  const rec = await start({ cwd: f.clone, request: 'thing' });
  for (const state of ['building', 'asking']) {
    transition(f.clone, getBuild(f.clone, rec.id), { state });
    const before = snapshot(f.clone);
    const r = await run(f);
    assert.equal(r.state, 'refused');
    assert.match(r.reason, new RegExp(`running \\(${rec.id}\\)`));
    assert.equal(snapshot(f.clone), before);
  }
  transition(f.clone, getBuild(f.clone, rec.id), { state: 'pending' });
  const lock = mergeLockPath(f.clone, f.home);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, id: 'x', at: new Date().toISOString() }));
  const r = await run(f);
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /a merge is running/);
  fs.rmSync(lock);
  assert.equal((await run(f)).state, 'updated');
  assert.equal(fs.existsSync(lock), false);
});

test('a lock left by a merge that died is cleared, not waited on', async () => {
  const f = fixture();
  f.exportNext();
  const lock = mergeLockPath(f.clone, f.home);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: 4000000, id: 'x', at: new Date().toISOString() }));
  assert.equal((await run(f)).state, 'updated');
  assert.equal(fs.existsSync(lock), false);
});

test('origin rewritten under the checkout: refused, and its exports are not called local commits', async () => {
  const f = fixture();
  f.exportNext();
  assert.equal((await run(f)).state, 'updated');
  git(f.author, 'reset', '-q', '--hard', 'HEAD~1');
  commit(f.author, 'host/serve.mjs', 'other\n', 'Export from yolo at 4444444');
  git(f.author, 'push', '-q', '--force', 'origin', 'main');
  const before = snapshot(f.clone);
  const r = await run(f);
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /main was rewritten/);
  assert.equal(snapshot(f.clone), before);
});

test('after main has moved, a failed deploy or trust write is said and the result is still updated', async () => {
  const f = fixture();
  f.exportNext();
  const { lines, say } = said();
  const code = process.exitCode;
  const r = await run(f, { hostRoot: f.clone, say, busy: async () => null, deploy: async () => { throw new Error('no launchctl'); } });
  process.exitCode = code;
  assert.equal(r.state, 'updated');
  assert.ok(lines.some((l) => l.startsWith('the update is in place, but the restart or install stopped: no launchctl')));
  assert.ok(!lines.some((l) => l.startsWith('not updated')));
});

test('a trust folder that cannot be written refuses before main moves', async (t) => {
  const f = fixture();
  f.exportNext();
  await trustMain({ cwd: f.clone, home: f.home });
  const dir = path.dirname(trustPath(f.home));
  fs.chmodSync(dir, 0o500);
  t.after(() => fs.chmodSync(dir, 0o700));
  const before = snapshot(f.clone);
  const r = await run(f);
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /cannot write/);
  assert.equal(snapshot(f.clone), before);
});

test('trust: a main that moved outside a merge is refused; otherwise the record follows the update', async () => {
  const f = fixture();
  const next = f.exportNext();
  await trustMain({ cwd: f.clone, home: f.home });
  commit(f.clone, 'apps/todo/index.html', 'x', 'A commit no merge made');
  const before = snapshot(f.clone);
  const r = await run(f);
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /main moved outside a merge/);
  assert.equal(snapshot(f.clone), before);
  await trustMain({ cwd: f.clone, home: f.home });
  assert.equal((await run(f)).state, 'updated');
  assert.equal(trustedMain(f.clone, f.home), git(f.clone, 'rev-parse', 'HEAD'));
  assert.notEqual(trustedMain(f.clone, f.home), next);

  const g = fixture();
  g.exportNext();
  assert.equal((await run(g)).state, 'updated');
  assert.equal(fs.existsSync(trustPath(g.home)), false);
});

test('a checkout the host runs from: refused while the host is busy, deployed by what changed', async () => {
  const f = fixture();
  f.exportNext('Shell/App.swift', 'two\n');
  const before = snapshot(f.clone);
  const busy = await run(f, { hostRoot: f.clone, busy: async () => ({ busy: true }), deploy: async () => assert.fail('no deploy') });
  assert.equal(busy.state, 'refused');
  assert.equal(snapshot(f.clone), before);
  const calls = [];
  const { lines, say } = said();
  const r = await run(f, {
    hostRoot: f.clone, say, busy: async () => ({ busy: false }),
    deploy: async (rec, cwd) => { calls.push([rec, cwd]); return { installed: false }; },
  });
  assert.equal(r.state, 'updated');
  assert.equal(r.installed, false);
  assert.deepEqual(calls, [[{ touched: ['Shell'], id: 'update' }, f.clone]]);
  assert.match(lines.at(-1), /^install owed: .*npm run install-phone/);
});

test('cli: refused exits 1; current, updated and skipped exit 0', () => {
  const f = fixture();
  const env = { ...process.env, HOME: f.home };
  const cli = (dir, ...flags) => spawnSync(process.execPath, [updateMjs, dir, ...flags], { encoding: 'utf8', env });
  let r = cli(f.clone);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^up to date at Export from yolo at 1111111\n$/);
  f.exportNext('README.md', 'two\n');
  const before = snapshot(f.clone);
  r = cli(f.clone);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'Update this checkout to Export from yolo at 2222222? Not a terminal, so not answered: run it again with --yes to go on.\nnot updated: you said no\n');
  assert.equal(snapshot(f.clone), before);
  assert.equal(cli(f.clone, '--nope').status, 2);
  r = cli(f.clone, '--yes');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^updated from Export from yolo at 1111111 to Export from yolo at 2222222\n/);
  commit(f.clone, 'README.md', 'mine\n', 'My own readme');
  f.exportNext('README.md', 'three\n', 'Export from yolo at 3333333');
  r = cli(f.clone);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /My own readme/);
  git(f.clone, 'remote', 'remove', 'origin');
  r = cli(f.clone);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^not updated: the checkout has no origin/);
});

test('handsOver: from another copy to the checkout that has the file, once', () => {
  const f = fixture();
  const here = path.join(f.root, 'npx');
  fs.mkdirSync(here);
  assert.equal(handsOver({ here, dir: f.clone, env: {} }), false);
  write(f.clone, 'bin/yolo.mjs', '');
  assert.equal(handsOver({ here, dir: f.clone, env: {} }), true);
  assert.equal(handsOver({ here, dir: f.clone, env: { YOLO_HANDED_OVER: '1' } }), false);
  assert.equal(handsOver({ here: f.clone, dir: f.clone, env: {} }), false);
});
