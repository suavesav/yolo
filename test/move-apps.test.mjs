import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { drop, getBuild, logPath, merge, mergeLockPath, openBuilds, readBuilds, ready, restore, saveAttach, start, transition, trustMain, trustedMain } from '../host/build.mjs';
import { BASE_REF, MARKER, moveApps, settleApps } from '../host/move-apps.mjs';
import { appsRepo } from '../host/repos.mjs';
import { exportList, leakContext, leaks, ownApps } from '../scripts/export.mjs';
import { listAll } from '../scripts/changelog.mjs';
import { commit, git, gitOk, write } from './build-fixture.mjs';
import { appMerge, backups, crashAt, exists, go, privateInstall, read, settled } from './move-apps-fixture.mjs';

test('the move: apps, history, records, logs and attachments go to their own repo, and yolo keeps the rest', async () => {
  const f = await privateInstall();
  const side = await start({ cwd: f.yolo, request: 'a host change' });
  commit(side.worktree, 'host/a.mjs', 'two\n');
  await ready({ cwd: f.yolo, id: side.id });
  await merge({ cwd: f.yolo, id: side.id, home: f.home });
  const gone = await start({ cwd: f.yolo, request: 'dropped app', app: 'gone' });
  await drop({ cwd: f.yolo, id: gone.id });
  const [mine, other] = [saveAttach(f.yolo, 'png', Buffer.from('mine')), saveAttach(f.yolo, 'png', Buffer.from('other'))];
  transition(f.yolo, getBuild(f.yolo, f.v1.id), { attach: [mine] });
  transition(f.yolo, getBuild(f.yolo, side.id), { attach: [other] });
  for (const id of [f.v1.id, side.id]) { fs.mkdirSync(path.dirname(logPath(f.yolo, id)), { recursive: true }); fs.writeFileSync(logPath(f.yolo, id), `log of ${id}`); }
  git(f.yolo, 'branch', 'secret');
  git(f.yolo, 'tag', 'v0');
  f.main = git(f.yolo, 'rev-parse', 'main');
  const store = read(f.yolo, '.git/builds.jsonl');
  write(f.yolo, 'apps/tip/notes.txt', 'mine');
  write(f.yolo, 'apps/two/yolo.config.json', 'ignored');
  const lines = [];
  const r = await go(f, { say: (l) => lines.push(l) });
  assert.equal(r.state, 'moved');
  assert.match(lines[0], /^your apps are now in .*: tip, two$/);
  assert.match(lines.at(-1), /git does not track them: .*apps\/tip\/notes\.txt/);
  assert.deepEqual(r.cleaned.left.sort(), ['apps/tip/notes.txt', 'apps/two/yolo.config.json']);
  assert.equal(read(f.yolo, 'apps/tip/notes.txt'), 'mine');
  assert.equal(read(f.yolo, 'apps/two/yolo.config.json'), 'ignored');
  fs.rmSync(path.join(f.yolo, 'apps/tip'), { recursive: true });
  settled(f);

  assert.deepEqual(git(f.apps, 'ls-files').split('\n').sort(), ['.gitignore', 'AGENTS.md', 'CLAUDE.md', 'apps/.gitkeep', 'apps/tip/index.html', 'apps/two/index.html']);
  assert.equal(read(f.apps, 'apps/tip/index.html'), 'v2');
  assert.equal(git(f.apps, 'show', `${f.v1.commit}:apps/tip/index.html`), 'v1');
  assert.equal(git(f.apps, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
  assert.equal(git(f.apps, 'remote'), '');
  assert.equal(exists(path.join(f.apps, '.git/objects/info/alternates')), false);
  assert.deepEqual([...readBuilds(f.apps).keys()].sort(), [f.v1.id, f.v2.id, gone.id].sort());
  assert.equal(read(logPath(f.apps, f.v1.id)), `log of ${f.v1.id}`);
  assert.equal(exists(logPath(f.apps, side.id)), false);
  assert.deepEqual(fs.readdirSync(path.join(f.apps, '.git/attach')), [mine]);
  assert.equal(read(f.yolo, '.git/builds.jsonl'), store);

  assert.equal(git(f.yolo, 'rev-parse', 'main^'), f.main);
  assert.equal(git(f.yolo, 'rev-parse', BASE_REF), git(f.yolo, 'rev-parse', 'main'));
  assert.equal(git(f.yolo, 'show', 'main:host/a.mjs'), 'two');
  assert.equal((await go(f)).state, 'live');

  const back = await restore({ cwd: f.apps, id: f.v1.id, app: 'tip' });
  await merge({ cwd: f.apps, id: back.id, home: f.home });
  assert.equal(read(f.apps, 'apps/tip/index.html'), 'v1');
  await appMerge(f.apps, f.home, 'three', 'new');
  assert.equal((await go(f)).state, 'live');
});

for (const step of ['marked', 'cloned', 'committed', 'records', 'trusted', 'renamed', 'backup', 'base', 'reset', 'retrusted']) {
  test(`a move killed at "${step}" is finished by the next run`, async () => {
    const f = await privateInstall({ builds: false });
    crashAt(f, step);
    const before = ['marked', 'cloned', 'committed', 'records', 'trusted'].includes(step);
    assert.equal(appsRepo(f.yolo), before ? null : f.apps);
    if (before) assert.equal(git(f.yolo, 'rev-parse', 'main'), f.main);
    assert.equal((await go(f)).state, before ? 'moved' : { renamed: 'cleaned', backup: 'cleaned', base: 'cleaned', reset: 'live', retrusted: 'live' }[step]);
    settled(f);
    assert.equal(backups(f).length, 1);
    assert.equal(git(f.yolo, 'rev-parse', BASE_REF), git(f.yolo, 'rev-parse', 'main'));
  });
}

test('a cleaning killed while git was changing the checkout is finished; other changes there are not taken for one', async () => {
  const f = await privateInstall({ builds: false });
  crashAt(f, 'base');
  fs.rmSync(path.join(f.yolo, 'apps/two'), { recursive: true });
  write(f.yolo, 'host/a.mjs', 'my edit\n');
  const r = await go(f);
  assert.match(r.reason, /uncommitted changes/);
  assert.equal(git(f.yolo, 'rev-parse', 'main'), f.main);
  git(f.yolo, 'checkout', '-q', '--', 'host/a.mjs');
  write(f.yolo, 'apps/.gitkeep', 'not empty');
  assert.match((await go(f)).reason, /apps\/\.gitkeep is in the way/);
  assert.equal(gitOk(f.yolo, 'rev-parse', '--verify', '-q', BASE_REF), false);
  write(f.yolo, 'apps/.gitkeep', '');
  assert.equal((await go(f)).state, 'cleaned');
  settled(f);
});

test('refused with nothing changed: open builds, another branch, a dirty or moved main, a merge, folders it does not know', async () => {
  const f = await privateInstall({ builds: false });
  const same = async (message) => {
    const r = await go(f);
    assert.equal(r.state, 'refused');
    assert.match(r.reason, message);
    assert.equal(git(f.yolo, 'rev-parse', 'refs/heads/main'), f.main);
    assert.equal(appsRepo(f.yolo), null);
    await assert.rejects(moveApps({ yoloDir: f.yolo, home: f.home }), message);
  };
  const open = await start({ cwd: f.yolo, request: 'open one' });
  await same(new RegExp(open.id));
  await drop({ cwd: f.yolo, id: open.id });
  git(f.yolo, 'checkout', '-q', '-b', 'side');
  await same(/not main/);
  git(f.yolo, 'checkout', '-q', 'main');
  write(f.yolo, 'apps/two/index.html', 'edited');
  await same(/uncommitted changes/);
  git(f.yolo, 'checkout', '-q', '--', '.');
  write(f.apps, 'keep.txt', 'mine');
  await same(/already exists/);
  assert.equal(read(f.apps, 'keep.txt'), 'mine');
  fs.rmSync(f.apps, { recursive: true });
  write(`${f.apps}.moving`, 'keep.txt', 'mine');
  await same(/not a move this command left behind/);
  write(`${f.apps}.moving`, MARKER, JSON.stringify({ yolo: '/another/yolo' }));
  await same(/not a move this command left behind/);
  assert.equal(read(`${f.apps}.moving`, 'keep.txt'), 'mine');
  fs.rmSync(`${f.apps}.moving`, { recursive: true });
  const busy = await go(f, { busy: async () => ({ busy: true }) });
  assert.match(busy.reason, /the host is in/);
  assert.match((await go(f, { busy: async () => ({ busy: false }) })).reason, /older than this yolo/);
  const lock = mergeLockPath(f.yolo, f.home);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid }));
  await same(/a merge is running/);
  fs.rmSync(lock);
  commit(f.yolo, 'host/a.mjs', 'by hand\n');
  f.main = git(f.yolo, 'rev-parse', 'main');
  await same(/main moved outside a merge/);
  await trustMain({ cwd: f.yolo, home: f.home });
  const wt = path.join(f.root, 'wt');
  git(f.yolo, 'worktree', 'add', '-q', '-b', 'x', wt);
  assert.match((await settleApps({ yoloDir: wt, home: f.home, say: () => {} })).reason, /linked worktree/);
  assert.equal((await go(f)).state, 'moved');
});

test('a build opened while the apps are copied stops the switch', async () => {
  const f = await privateInstall({ builds: false });
  const slug = 'late';
  const r = await go(f, { step: (s) => {
    if (s === 'trusted') fs.appendFileSync(path.join(f.yolo, '.git/builds.jsonl'), `${JSON.stringify({ id: slug, slug, state: 'building', apps: [] })}\n`);
  } });
  assert.match(r.reason, /late/);
  assert.equal(appsRepo(f.yolo), null);
  assert.equal(openBuilds(f.yolo).length, 1);
});

test('apps in yolo that the apps repo never had are not removed', async () => {
  const f = await privateInstall({ builds: false });
  await go(f);
  commit(f.yolo, 'apps/late/index.html', 'late');
  await trustMain({ cwd: f.yolo, home: f.home });
  const r = await go(f);
  assert.equal(r.state, 'refused');
  assert.match(r.reason, /apps\/late in yolo is not in/);
  assert.equal(read(f.yolo, 'apps/late/index.html'), 'late');
});

test('a main moved by hand after the move is not trusted by a re-run', async () => {
  const f = await privateInstall({ builds: false });
  crashAt(f, 'base');
  git(f.yolo, 'rm', '-rq', 'apps');
  commit(f.yolo, 'host/a.mjs', 'evil\n');
  assert.match((await go(f)).reason, /main moved outside a merge/);
  assert.equal(trustedMain(f.yolo, f.home), f.main);
});

test('the export and the changelog reader see the apps in the live repo, from a worktree too', async () => {
  const f = await privateInstall({ builds: false });
  commit(f.yolo, 'apps/tip-calc/changelog/2026-01-02-a.md', '# 2026-01-02 — Tip\n\nx\n');
  commit(f.yolo, 'changelog/2026-01-01-b.md', '# 2026-01-01 — B\n\nx\n');
  await trustMain({ cwd: f.yolo, home: f.home });
  await go(f);
  const wt = path.join(f.root, 'wt');
  git(f.yolo, 'worktree', 'add', '-q', '-b', 'x', wt);
  const files = ['README.md', 'test/tip-calc.test.mjs', 'test/host.test.mjs'];
  for (const root of [f.yolo, wt]) {
    assert.deepEqual(ownApps(root, files), ['tip-calc', 'two']);
    assert.ok(leaks('The tip calc stops.', leakContext(root, { files, user: '', home: '/h' })).length);
  }
  assert.deepEqual(exportList(files, ownApps(f.yolo, files)), ['README.md', 'apps/.gitkeep', 'test/host.test.mjs']);
  assert.deepEqual(listAll(f.yolo).map((e) => e.name), ['apps/tip-calc/changelog/2026-01-02-a.md', 'changelog/2026-01-01-b.md']);
});
