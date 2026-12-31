import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start, ready, merge as mergeIn, getBuild, testScope, testScripts } from '../host/build.mjs';

const roots = [];
const HOME_DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-scope-home-')));
roots.push(HOME_DIR);
const merge = (opts) => mergeIn({ home: HOME_DIR, ...opts });
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function write(dir, file, content) {
  const p = path.join(dir, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}
function commit(dir, file, content, msg = `edit ${file}`) {
  write(dir, file, content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', msg);
}

function makeRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-scope-')));
  roots.push(root);
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo]);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  const marker = path.join(root, 'ran');
  const mark = (c) => `node -e "require('fs').appendFileSync('${marker}','${c}')"`;
  write(repo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: mark('A'), 'test:platform': mark('P') } }));
  write(repo, 'apps/one/index.html', 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const ran = () => { try { return fs.readFileSync(marker, 'utf8'); } catch { return ''; } };
  const appTest = (c) => `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(marker)}, '${c}');\n`;
  return { root, repo, ran, appTest };
}

async function tipBuild(repo, appTest) {
  const rec = await start({ cwd: repo, request: 'tip', app: 'tip' });
  commit(rec.worktree, 'apps/tip/index.html', 'tip\n');
  commit(rec.worktree, 'apps/tip/test/tip.test.mjs', appTest('T'));
  await ready({ cwd: repo, id: rec.id });
  return rec;
}

test('testScope reads the apps and whether anything else changed', () => {
  assert.deepEqual(testScope(['apps/tip/app.js', 'apps/tip/test/t.test.mjs']), { apps: ['tip'], appOnly: true, whole: false });
  assert.deepEqual(testScope(['apps/tip/app.js', 'apps/calc/x.js']), { apps: ['calc', 'tip'], appOnly: true, whole: false });
  assert.deepEqual(testScope(['apps/tip/app.js', 'host/serve.mjs']), { apps: ['tip'], appOnly: false, whole: false });
  assert.deepEqual(testScope(['changelog/2026-01-01-x.md']), { apps: [], appOnly: false, whole: false });
  assert.deepEqual(testScope(['apps/package.json']), { apps: [], appOnly: false, whole: true });
  assert.deepEqual(testScope(['apps/Tip/app.js', 'apps/tip/app.js']), { apps: ['tip'], appOnly: false, whole: true });
  assert.deepEqual(testScope([]), { apps: [], appOnly: false, whole: false });
});

test('a file under apps/ outside every app folder runs the whole suite', async () => {
  const { repo, ran } = makeRepo();
  const a = await start({ cwd: repo, request: 'apps package' });
  commit(a.worktree, 'apps/package.json', '{"type":"module"}\n');
  await ready({ cwd: repo, id: a.id });
  assert.equal(ran(), 'A');
});

test('testScripts picks the app tests, the contract tests, the platform script or the whole suite', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-scripts-')));
  roots.push(dir);
  write(dir, 'package.json', JSON.stringify({ scripts: { test: 'ALL' } }));
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: true }), ['ALL']);
  write(dir, 'package.json', JSON.stringify({ scripts: { test: 'ALL', 'test:platform': 'PLAT' } }));
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: true }), []);
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: false }), ['PLAT']);
  write(dir, 'apps/tip/test/tip.test.mjs', '');
  write(dir, 'apps/calc/test/calc.test.mjs', '');
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: true }), ['YOLO_TEST_APPS="tip" node --test "apps/tip/test/*.test.mjs"']);
  assert.deepEqual(testScripts(dir, { apps: ['calc', 'tip'], appOnly: true }), ['YOLO_TEST_APPS="calc tip" node --test "apps/calc/test/*.test.mjs" "apps/tip/test/*.test.mjs"']);
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: false }), ['PLAT', 'node --test "apps/tip/test/*.test.mjs"']);
  assert.deepEqual(testScripts(dir, { apps: [], appOnly: false }), ['PLAT']);
  write(dir, 'test/app-worlds.test.mjs', '');
  write(dir, 'test/changelog.test.mjs', '');
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: true }), ['YOLO_TEST_APPS="tip" node --test "apps/tip/test/*.test.mjs" "test/app-worlds.test.mjs" "test/changelog.test.mjs"']);
  write(dir, 'test/app-security.test.mjs', '');
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: true }), ['YOLO_TEST_APPS="tip" node --test "apps/tip/test/*.test.mjs" "test/app-worlds.test.mjs" "test/changelog.test.mjs" "test/app-security.test.mjs"']);
  write(dir, 'test/app-style.test.mjs', '');
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: true }), ['YOLO_TEST_APPS="tip" node --test "apps/tip/test/*.test.mjs" "test/app-worlds.test.mjs" "test/changelog.test.mjs" "test/app-security.test.mjs" "test/app-style.test.mjs"']);
  assert.deepEqual(testScripts(dir, { apps: ['tip'], appOnly: false, whole: true }), ['ALL']);
  fs.rmSync(path.join(dir, 'package.json'));
  assert.throws(() => testScripts(dir, { apps: [], appOnly: false }), /no test script/);
});

test('ready on an app-only build runs that app\'s tests alone', async () => {
  const { repo, ran, appTest } = makeRepo();
  const rec = await tipBuild(repo, appTest);
  assert.equal(ran(), 'T');
  assert.deepEqual(getBuild(repo, rec.id).apps, ['tip']);
});

test('merge retests an app when the platform moved on main before ready', async () => {
  const { repo, ran, appTest } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip', app: 'tip' });
  commit(repo, 'host/x.mjs', 'x\n', 'platform moved while the build ran');
  commit(rec.worktree, 'apps/tip/test/tip.test.mjs', appTest('T'));
  await ready({ cwd: repo, id: rec.id });
  assert.equal(ran(), 'T');
  await merge({ cwd: repo, id: rec.id });
  assert.equal(ran(), 'TT');
});

test('merge retests an app when main added a file directly under apps/', async () => {
  const { repo, ran, appTest } = makeRepo();
  const rec = await tipBuild(repo, appTest);
  commit(repo, 'apps/package.json', '{"type":"module"}\n', 'apps package');
  await merge({ cwd: repo, id: rec.id });
  assert.equal(ran(), 'TT');
});

test('merge retests when main and the build wrote the same changelog entry', async () => {
  const { repo, ran, appTest } = makeRepo();
  commit(repo, 'apps/tip/changelog/2026-01-01-x.md', 'a\nb\nc\nd\ne\nf\ng\n', 'entry');
  const rec = await start({ cwd: repo, request: 'tip', app: 'tip' });
  commit(rec.worktree, 'apps/tip/test/tip.test.mjs', appTest('T'));
  commit(rec.worktree, 'apps/tip/changelog/2026-01-01-x.md', 'a\nb\nc\nd\ne\nf\nG\n');
  await ready({ cwd: repo, id: rec.id });
  commit(repo, 'apps/tip/changelog/2026-01-01-x.md', 'A\nb\nc\nd\ne\nf\ng\n', 'main edits the entry');
  await merge({ cwd: repo, id: rec.id });
  assert.equal(ran(), 'TT');
});

test('ready on a platform build runs the platform script, and a touched app\'s tests after it', async () => {
  const { repo, ran, appTest } = makeRepo();
  const a = await start({ cwd: repo, request: 'host change' });
  commit(a.worktree, 'host/x.mjs', 'x\n');
  await ready({ cwd: repo, id: a.id });
  assert.equal(ran(), 'P');
  commit(a.worktree, 'apps/tip/test/tip.test.mjs', appTest('T'));
  await ready({ cwd: repo, id: a.id });
  assert.equal(ran(), 'PPT');
});

test('merge does not retest an app when main moved in another app', async () => {
  const { repo, ran, appTest } = makeRepo();
  const rec = await tipBuild(repo, appTest);
  commit(repo, 'apps/one/index.html', 'one v2\n', 'another app moved');
  const m = await merge({ cwd: repo, id: rec.id });
  assert.equal(m.state, 'merged');
  assert.equal(ran(), 'T');
  assert.equal(fs.readFileSync(path.join(repo, 'apps/tip/index.html'), 'utf8'), 'tip\n');
});

test('merge does not retest an app when main gained an entry in its changelog', async () => {
  const { repo, ran, appTest } = makeRepo();
  const rec = await tipBuild(repo, appTest);
  commit(repo, 'apps/tip/changelog/2026-01-01-x.md', 'x\n', 'changelog');
  await merge({ cwd: repo, id: rec.id });
  assert.equal(ran(), 'T');
});

test('merge retests an app when main changed that app\'s folder', async () => {
  const { repo, ran, appTest } = makeRepo();
  const rec = await tipBuild(repo, appTest);
  commit(repo, 'apps/tip/other.js', 'o\n', 'same app moved');
  await merge({ cwd: repo, id: rec.id });
  assert.equal(ran(), 'TT');
});

test('merge retests an app when main moved outside apps/', async () => {
  const { repo, ran, appTest } = makeRepo();
  const rec = await tipBuild(repo, appTest);
  commit(repo, 'host/x.mjs', 'x\n', 'platform moved');
  await merge({ cwd: repo, id: rec.id });
  assert.equal(ran(), 'TT');
});

test('merge retests a platform build whenever main moved', async () => {
  const { repo, ran } = makeRepo();
  const a = await start({ cwd: repo, request: 'host change' });
  commit(a.worktree, 'host/x.mjs', 'x\n');
  await ready({ cwd: repo, id: a.id });
  commit(repo, 'apps/one/index.html', 'one v2\n', 'an app moved');
  await merge({ cwd: repo, id: a.id });
  assert.equal(ran(), 'PP');
});

test('a failing app test fails ready and names the worktree', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip', app: 'tip' });
  commit(rec.worktree, 'apps/tip/test/tip.test.mjs', "import { test } from 'node:test';\ntest('no', () => { throw new Error('boom'); });\n");
  await assert.rejects(ready({ cwd: repo, id: rec.id }), /tests failed in /);
});
