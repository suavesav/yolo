import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appScripts, agentBrief, checksText, deployNeeds, failedChecks, getBuild, merge as mergeIn, ready, restore, start, takenText, testBuild, testCommand } from '../host/build.mjs';
import { codexFenceArgs, fenceText } from '../host/fence.mjs';
import { appsRepo, fromAppsRepo, repoRole, yoloOf } from '../host/repos.mjs';
import { reviewPrompt } from '../host/review.mjs';
import { commit, git, rejects, write } from './build-fixture.mjs';
import { makeTwoRepos } from './two-repos-fixture.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const home = (root) => path.join(root, 'home');

async function appBuild(repo, name, { app = null, file = 'index.html', text = name } = {}) {
  const rec = await start({ cwd: repo, request: `make ${name} ${Math.random().toString(36).slice(2)}`, app: app || undefined });
  commit(rec.worktree, `apps/${name}/${file}`, text);
  return rec;
}

test('each repo knows its role, and a folder that names another yolo is not its apps repo', () => {
  const { yolo, apps } = makeTwoRepos();
  assert.equal(yoloOf(apps), yolo);
  assert.equal(yoloOf(yolo), null);
  assert.deepEqual(repoRole(apps), { kind: 'apps', yoloDir: yolo, appsRepoDir: apps });
  assert.deepEqual(repoRole(yolo), { kind: 'yolo', yoloDir: yolo, appsRepoDir: apps });
  git(apps, 'config', 'yolo.root', '/somewhere/else');
  assert.equal(appsRepo(yolo), null);
  git(apps, 'config', '--unset', 'yolo.root');
  assert.equal(appsRepo(yolo), null);
});

test('an app build merges into the apps repo and never deploys; yolo does not move', async () => {
  const { root, yolo, apps } = makeTwoRepos();
  const before = git(yolo, 'rev-parse', 'main');
  const rec = await appBuild(apps, 'tip');
  await ready({ cwd: apps, id: rec.id });
  const merged = await mergeIn({ cwd: apps, id: rec.id, home: home(root) });
  assert.equal(merged.state, 'merged');
  assert.equal(git(apps, 'show', 'main:apps/tip/index.html'), 'tip');
  assert.equal(git(yolo, 'rev-parse', 'main'), before);
  assert.deepEqual(deployNeeds(apps, { touched: ['host', 'Shell'] }), { install: false, restart: false });
  assert.deepEqual(deployNeeds(yolo, { touched: ['host', 'Shell'] }), { install: true, restart: true });
});

test('an app build is refused outside apps/<name>/, a yolo build inside it', async () => {
  const { yolo, apps } = makeTwoRepos();
  const a = await appBuild(apps, 'tip');
  commit(a.worktree, 'host/evil.mjs', 'x');
  await rejects(ready({ cwd: apps, id: a.id }), { message: /changes only apps\/<name>\/.*host\/evil\.mjs/ });
  const said = [];
  assert.equal(await testBuild({ cwd: a.worktree, say: (s) => said.push(s) }), 1);
  assert.match(said.join('\n'), /host\/evil\.mjs/);
  await rejects(start({ cwd: yolo, request: 'x', app: 'tip' }), { message: /apps are in/ });
  const y = await appBuild(yolo, 'tip');
  await rejects(ready({ cwd: yolo, id: y.id }), { message: /apps are in/ });
});

test('an app is checked by the installed yolo, and again when yolo changed since', async () => {
  const { root, yolo, apps } = makeTwoRepos();
  const bad = await appBuild(apps, 'bad', { file: 'BAD' });
  await rejects(ready({ cwd: apps, id: bad.id }), { code: 'tests', message: /bad app/ });
  const rec = await appBuild(apps, 'tip');
  assert.ok((await ready({ cwd: apps, id: rec.id })).rules);
  commit(yolo, 'test/app-worlds.test.mjs', "import test from 'node:test';\ntest('apps', () => { throw new Error('new rule'); });\n");
  await rejects(mergeIn({ cwd: apps, id: rec.id, home: home(root) }), { code: 'tests', message: /new rule/ });
});

test('a new app whose folder another build holds, or main gained, is refused; an existing app is not', async () => {
  const { root, apps } = makeTwoRepos();
  const [a, b] = [await appBuild(apps, 'tip'), await appBuild(apps, 'tip', { text: 'other' })];
  await ready({ cwd: apps, id: a.id });
  await rejects(ready({ cwd: apps, id: b.id }), { code: 'taken', message: new RegExp(a.id) });
  await mergeIn({ cwd: apps, id: a.id, home: home(root) });
  await rejects(ready({ cwd: apps, id: b.id }), { code: 'taken', message: /an app on main/ });
  assert.match(takenText({ taken: ['tip'] }), /apps\/tip/);
  git(b.worktree, 'mv', 'apps/tip', 'apps/tip2');
  git(b.worktree, 'commit', '-qm', 'rename');
  assert.equal((await ready({ cwd: apps, id: b.id })).state, 'pending');
  const [c, d] = [await appBuild(apps, 'one', { text: 'c' }), await appBuild(apps, 'one', { text: 'd' })];
  await ready({ cwd: apps, id: c.id });
  assert.equal((await ready({ cwd: apps, id: d.id })).state, 'pending');
  await mergeIn({ cwd: apps, id: c.id, home: home(root) });
  await rejects(mergeIn({ cwd: apps, id: d.id, home: home(root) }), { message: /conflicts/ });
  assert.equal(getBuild(apps, d.id).state, 'needs-rebase');
});

test('before the apps repo exists, two builds with one new folder name are both accepted, as they were', async () => {
  const { yolo, apps } = makeTwoRepos();
  fs.renameSync(apps, `${apps}.gone`);
  const [a, b] = [await appBuild(yolo, 'tip'), await appBuild(yolo, 'tip', { text: 'other' })];
  for (const r of [a, b]) assert.equal((await ready({ cwd: yolo, id: r.id })).state, 'pending');
});

test('restore in the apps repo leaves old platform tests out', async () => {
  const { root, apps } = makeTwoRepos();
  commit(apps, 'test/tip.test.mjs', 'old\n');
  const one = await appBuild(apps, 'tip', { text: 'v1' });
  await ready({ cwd: apps, id: one.id });
  await mergeIn({ cwd: apps, id: one.id, home: home(root) });
  const two = await appBuild(apps, 'tip', { text: 'v2' });
  await ready({ cwd: apps, id: two.id });
  await mergeIn({ cwd: apps, id: two.id, home: home(root) });
  const back = await restore({ cwd: apps, id: one.id, app: 'tip' });
  assert.deepEqual(back.touched, ['apps']);
  assert.equal(git(back.worktree, 'show', 'HEAD:apps/tip/index.html'), 'v1');
});

test('the brief and prompts name the installed yolo', () => {
  const { yolo, apps } = makeTwoRepos();
  const { text } = agentBrief(apps, '/nonexistent');
  assert.ok(text.includes(`${yolo}/docs/DESIGN.md`) && text.includes(`node "${yolo}/host/build.mjs" test`));
  assert.ok(!/(^|[^/])docs\/DESIGN\.md|npm run test:build/.test(text));
  assert.equal(agentBrief(yolo, '/nonexistent').text.trim(), 'BRIEF: read docs/DESIGN.md, run `npm run test:build`');
  const real = fromAppsRepo(fs.readFileSync(path.join(REPO_ROOT, 'docs/BUILD-BRIEF.md'), 'utf8'), '/y');
  assert.ok(!/(^|[^/\w])(docs\/(DESIGN|BRIDGES)\.md|changelog\/README\.md)|npm run test:build|node --test test\//.test(real));
  assert.ok(real.includes('apps/<slug>/changelog/ (/y/changelog/README.md'));
});

test('a reviewer in the apps repo reads the rules from the installed yolo, and in yolo from main', () => {
  const p = reviewPrompt({ id: 'a-1', branch: 'build/a', request: 'x', changes: [] });
  assert.ok(p.includes('`git show refs/heads/main:docs/DESIGN.md`'));
  const here = fromAppsRepo(p, '/y');
  assert.ok(here.includes('`cat "/y/docs/DESIGN.md"`') && here.includes('`cat "/y/docs/BRIDGES.md"`'));
  assert.ok(!/git show/.test(here));
});

test('a failure of yolo\'s checks alone is recorded by name; one of the app\'s own tests is not', async () => {
  const { apps } = makeTwoRepos();
  const rec = await appBuild(apps, 'tip');
  write(rec.worktree, 'apps/tip/BAD', '');
  git(rec.worktree, 'add', '-A');
  git(rec.worktree, 'commit', '-qm', 'bad');
  await assert.rejects(ready({ cwd: apps, id: rec.id }), (e) => { assert.deepEqual(e.checks, ['apps']); return true; });
  assert.match(checksText({ checks: ['apps'] }), /"apps"/);
  commit(rec.worktree, 'apps/tip/test/tip.test.mjs', "import test from 'node:test';\ntest('mine', () => { throw new Error('no'); });\n");
  await assert.rejects(ready({ cwd: apps, id: rec.id }), (e) => { assert.deepEqual(e.checks, []); return true; });
  assert.deepEqual(failedChecks('no test ran'), []);
  assert.deepEqual(failedChecks("✖ failing tests:\n\ntest at ../../yolo/test/app-style.test.mjs:53:3\n✖ tip: the stylesheet keeps to the token block (1.29ms)\n"), ['tip: the stylesheet keeps to the token block']);
});

test('the fence protects both repos whichever one a build runs in', async () => {
  const { root, yolo, apps } = makeTwoRepos();
  const h = path.join(root, 'home');
  fs.mkdirSync(h);
  write(yolo, 'yolo.config.json', '{}');
  const roots = { yoloRoot: yolo, appsRoot: apps };
  const rec = await start({ cwd: apps, request: 'x' });
  const fence = (o) => JSON.parse(fenceText({ home: h, ...roots, ...o, warn: () => {} }));
  const a = fence({ repoRoot: apps, worktree: rec.worktree });
  assert.ok(a.permissions.deny.includes(`Edit(/${yolo}/**)`));
  for (const f of ['.git', 'host', 'docs', 'yolo.config.json', 'package.json']) assert.ok(a.sandbox.filesystem.denyWrite.includes(path.join(yolo, f)), f);
  assert.ok(!a.sandbox.filesystem.denyWrite.includes(yolo), 'the root itself is not listed: it would block codex from resolving files in it');
  const y = fence({ repoRoot: yolo });
  assert.ok(y.permissions.deny.includes(`Edit(/${apps}/**)`) && y.sandbox.filesystem.denyWrite.includes(path.join(apps, '.git')));
  assert.ok(!y.permissions.deny.includes(`Edit(/${yolo}/**)`));
  const inHome = codexFenceArgs({ home: root, repoRoot: apps, ...roots, cwd: rec.worktree, commonDir: path.join(apps, '.git'), warn: () => {} }).find((v) => v.includes('.filesystem='));
  const has = (p, v) => inHome.includes(`${JSON.stringify(p)}=${JSON.stringify(v)}`);
  assert.ok(has(path.join(yolo, 'host'), 'read') && has(path.join(yolo, '.git'), 'deny') && has(path.join(yolo, 'yolo.config.json'), 'deny'));
});

test('the installed yolo checks an app outside it under the test sandbox, with both repos in the home folder', async (t) => {
  const { root, yolo, apps } = makeTwoRepos();
  const { HOME, TMPDIR } = process.env;
  fs.mkdirSync(path.join(root, 'tmp'));
  Object.assign(process.env, { HOME: root, TMPDIR: path.join(root, 'tmp') });
  t.after(() => { Object.assign(process.env, { HOME, TMPDIR }); });
  for (const f of ['host', 'test', 'docs', 'scripts', 'deploy', 'changelog', 'package.json']) fs.cpSync(path.join(REPO_ROOT, f), path.join(yolo, f), { recursive: true });
  const rec = await appBuild(apps, 'plain');
  write(rec.worktree, 'apps/plain/manifest.json', '{"name":"Plain"}');
  const [script] = appScripts(rec.worktree, { apps: ['plain'] }, yolo);
  assert.match(script, /app-security\.test\.mjs/);
  assert.match(script, /--test-reporter=spec/, 'Node 22 writes TAP to a pipe, which failedChecks does not read');
  const run = () => { const [cmd, argv] = testCommand(apps, rec.worktree, script); return execFileSync(cmd, argv, { cwd: rec.worktree, encoding: 'utf8', stdio: 'pipe', env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, PATH: process.env.PATH } }); };
  assert.match(run(), /fail 0/);
  write(rec.worktree, 'apps/plain/app.js', "eval('1');\n");
  assert.throws(run, (e) => /plain\/app\.js/.test(e.stdout));
});
