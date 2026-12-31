import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { merge, openBuilds, ready, restore, start, trustMain, trustedMain } from '../host/build.mjs';
import { fenceText, readableBy } from '../host/fence.mjs';
import { askHost } from '../host/move-apps.mjs';
import { appsRepo } from '../host/repos.mjs';
import { commit, git, gitOk, rejects, write } from './build-fixture.mjs';
import { appMerge, go, privateInstall, publicInstall, updateIt } from './move-apps-fixture.mjs';
import { makeTwoRepos } from './two-repos-fixture.mjs';

test('an install whose apps were all removed keeps their history, and its yolo goes back to the export', async () => {
  const f = await publicInstall();
  const v1 = await appMerge(f.yolo, f.home, 'tip', 'v1');
  const rm = await start({ cwd: f.yolo, request: 'Remove tip', app: 'tip' });
  git(rm.worktree, 'rm', '-rq', 'apps/tip');
  git(rm.worktree, 'commit', '-qm', 'remove');
  await ready({ cwd: f.yolo, id: rm.id });
  await merge({ cwd: f.yolo, id: rm.id, home: f.home });
  const r = await go(f);
  assert.equal(r.state, 'moved');
  assert.equal(r.cleaned.how, 'public');
  assert.equal(git(f.yolo, 'rev-parse', 'main'), f.first);
  assert.equal((await go(f)).state, 'live');
  assert.equal((await restore({ cwd: f.apps, id: v1.id, app: 'tip' })).state, 'pending');
  f.exportNext('host/a.mjs', 'two\n', '2222222');
  assert.equal((await updateIt(f)).how, 'forward');
});

test('a fresh clone over an older trusted export is trusted; a main moved by a pull is not', async () => {
  const f = await publicInstall();
  await trustMain({ cwd: f.yolo, home: f.home });
  await go(f);
  const next = f.exportNext('host/a.mjs', 'two\n', '2222222');
  fs.rmSync(f.yolo, { recursive: true });
  execFileSync('git', ['clone', '-q', f.origin, f.yolo]);
  assert.equal(trustedMain(f.yolo, f.home), f.first);
  assert.equal((await go(f)).state, 'live');
  assert.equal(trustedMain(f.yolo, f.home), next);
  f.exportNext('host/a.mjs', 'three\n', '3333333');
  git(f.yolo, 'pull', '-q');
  assert.equal((await go(f)).state, 'refused');
  assert.equal(trustedMain(f.yolo, f.home), next);
});

test('only a refused connection counts as no host; silence stops the move', async () => {
  const listen = (fn) => new Promise((done) => { const s = http.createServer(fn).listen(0, '127.0.0.1', () => done(s)); });
  const silent = await listen(() => {});
  const other = await listen((q, r) => r.end('<html>'));
  const host = await listen((q, r) => r.end('{"busy":false,"twoRepos":true}'));
  const [s, o, h] = [silent, other, host].map((x) => x.address().port);
  const closed = await listen(() => {});
  const c = closed.address().port;
  await new Promise((r) => closed.close(r));
  try {
    const ask = (...ports) => askHost('/x', { ports, wait: 100, tries: 2 });
    assert.equal(await ask(c), null);
    assert.equal((await ask(o, h)).twoRepos, true);
    assert.equal((await ask(c, h)).twoRepos, true);
    await rejects(ask(s), { message: /did not answer/ });
  } finally { for (const x of [silent, other, host]) { x.closeAllConnections(); x.close(); } }
});

test('a host that turns busy or old while the apps are copied stops the switch', async () => {
  const f = await privateInstall();
  let asked = 0;
  const r = await go(f, { busy: async () => ({ busy: ++asked > 1, twoRepos: true }) });
  assert.match(r.reason, /the host is in/);
  assert.equal(appsRepo(f.yolo), null);
});

test('a build that starts during the switch is refused and leaves nothing behind', async () => {
  const f = await privateInstall();
  let late;
  const r = await go(f, { step: (s) => { if (s === 'trusted') late = start({ cwd: f.yolo, request: 'late one' }).then(() => null, (e) => e); } });
  assert.equal(r.state, 'moved');
  assert.match((await late).message, /moved to their own repo just now/);
  assert.deepEqual(openBuilds(f.yolo), []);
  assert.ok(!gitOk(f.yolo, 'rev-parse', '--verify', 'refs/heads/build/late-one'));
});

test('an app is tested again when the scripts its checks use changed', async () => {
  const { root, yolo, apps } = makeTwoRepos();
  commit(yolo, 'scripts/changelog.mjs', 'export const a = 1;\n');
  commit(yolo, 'test/app-worlds.test.mjs', "import test from 'node:test';\nimport '../scripts/changelog.mjs';\ntest('apps', () => {});\n");
  const rec = await start({ cwd: apps, request: 'tip' });
  commit(rec.worktree, 'apps/tip/index.html', 'x');
  await ready({ cwd: apps, id: rec.id });
  commit(yolo, 'scripts/changelog.mjs', "throw new Error('new rule');\n");
  await rejects(merge({ cwd: apps, id: rec.id, home: path.join(root, 'home') }), { code: 'tests' });
});

test('the other repo\'s git data and config are unreadable wherever the repos are', () => {
  const { root, yolo, apps } = makeTwoRepos();
  const home = path.join(root, 'elsewhere');
  fs.mkdirSync(home);
  write(yolo, 'yolo.config.json', '{}');
  const conf = JSON.parse(fenceText({ home, repoRoot: apps, yoloRoot: yolo, appsRoot: apps, warn: () => {} }));
  const readable = readableBy(conf.sandbox.filesystem, home);
  for (const p of ['.git/builds.jsonl', '.git/builds/x.log', '.git/attach/x', 'yolo.config.json']) assert.ok(!readable(path.join(yolo, p)), p);
  assert.ok(readable(path.join(yolo, 'docs/DESIGN.md')) && readable(path.join(apps, '.git/HEAD')));
  assert.ok(conf.permissions.deny.includes(`Read(/${yolo}/.git/**)`));
});
