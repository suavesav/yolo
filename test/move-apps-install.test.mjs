import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { drop, merge, ready, start, transition, trustMain, trustPath, trustedMain } from '../host/build.mjs';
import { appsLine, createAppsRepo } from '../host/move-apps.mjs';
import { appsPath, appsRepo } from '../host/repos.mjs';
import { commit, git, rejects, write } from './build-fixture.mjs';
import { MOVE, appMerge, base, crashAt, exists, go, noApps, publicInstall, read, settled, updateIt } from './move-apps-fixture.mjs';

test('a public install: main goes back to the exact export, and the next update fast-forwards', async () => {
  const f = await publicInstall();
  const v1 = await appMerge(f.yolo, f.home, 'tip', 'v1', { 'changelog/2026-01-01-tip.md': '# 2026-01-01 — Tip\n\nx\n' });
  write(f.yolo, 'yolo.config.json', '{"server":"x"}');
  f.main = git(f.yolo, 'rev-parse', 'main');
  const lines = [];
  const now = await updateIt(f, { say: (l) => lines.push(l) });
  assert.equal(now.state, 'current');
  assert.equal(now.apps.state, 'moved');
  assert.equal(now.apps.cleaned.how, 'public');
  assert.ok(lines.some((l) => l.startsWith('your apps are now in')));
  settled(f);
  assert.equal(git(f.yolo, 'rev-parse', 'main'), f.first);
  assert.equal(git(f.apps, 'show', `${v1.commit}:apps/tip/index.html`), 'v1');

  const running = await start({ cwd: f.apps, request: 'busy' });
  transition(f.apps, running, { state: 'building' });
  const next = f.exportNext('host/a.mjs', 'two\n', '2222222');
  const refusal = await updateIt(f);
  assert.equal(refusal.state, 'refused');
  assert.match(refusal.reason, new RegExp(running.id));
  transition(f.apps, running, { state: 'dropped' });
  const r = await updateIt(f);
  assert.equal(r.state, 'updated');
  assert.equal(r.how, 'forward');
  assert.equal(r.apps, undefined);
  assert.equal(git(f.yolo, 'rev-parse', 'main'), next);
  assert.equal(trustedMain(f.yolo, f.home), next);
  assert.equal(read(f.apps, 'apps/tip/index.html'), 'v1');
});

test('an update that merges an export over apps in yolo moves them after it; one whose move is refused still updates', async () => {
  const f = await publicInstall();
  await appMerge(f.yolo, f.home, 'tip', 'v1');
  const open = await start({ cwd: f.yolo, request: 'waiting' });
  f.exportNext('host/a.mjs', 'two\n', '2222222');
  const lines = [];
  const r = await updateIt(f, { say: (l) => lines.push(l) });
  assert.equal(r.state, 'updated');
  assert.equal(r.apps.state, 'refused');
  assert.match(lines.at(-1), new RegExp(`^apps not moved: .*${open.id}.*npm run move-apps`));
  await drop({ cwd: f.yolo, id: open.id });
  const next = f.exportNext('host/a.mjs', 'three\n', '3333333');
  const again = await updateIt(f);
  assert.equal(again.how, 'merge');
  assert.equal(again.apps.state, 'moved');
  assert.equal(git(f.yolo, 'rev-parse', 'main'), next);
});

for (const step of ['reset', 'backup']) {
  test(`a public cleaning killed at "${step}" is finished by the next update`, async () => {
    const f = await publicInstall();
    await appMerge(f.yolo, f.home, 'tip', 'v1');
    write(f.yolo, 'yolo.config.json', '{"server":"x"}');
    f.main = git(f.yolo, 'rev-parse', 'main');
    crashAt(f, step);
    assert.equal(trustedMain(f.yolo, f.home), f.main);
    assert.equal((await updateIt(f)).state, 'current');
    settled(f);
    assert.equal(git(f.yolo, 'rev-parse', 'main'), f.first);
  });
}

test('an update leaves the apps where they are while the host is busy or was not restarted, and makes the repo for an installed host', async () => {
  const f = await publicInstall();
  await appMerge(f.yolo, f.home, 'tip', 'v1');
  f.exportNext('host/a.mjs', 'two\n', '2222222');
  const lines = [];
  const mine = { hostRoot: f.yolo, say: (l) => lines.push(l), busy: async () => null };
  const code = process.exitCode;
  const r = await updateIt(f, { ...mine, deploy: async () => { throw new Error('no launchctl'); } });
  process.exitCode = code;
  assert.equal(r.state, 'updated');
  assert.equal(lines.at(-1), 'apps not moved: the host was not restarted. When it runs again, run `npm run move-apps`');
  assert.match((await updateIt(f, { ...mine, busy: async () => ({ busy: true }) })).apps.reason, /the host is in/);
  assert.equal(appsRepo(f.yolo), null);
  assert.equal((await updateIt(f, mine)).apps.state, 'moved');
  const g = await publicInstall();
  assert.equal((await updateIt(g)).apps, undefined);
  assert.equal((await updateIt(g, { hostRoot: g.yolo, busy: async () => null })).apps.state, 'created');
});

test('a public install that changed yolo itself, or the changelog README, gets a commit and keeps the change', async () => {
  for (const file of ['host/a.mjs', 'changelog/README.md']) {
    const f = await publicInstall();
    commit(f.yolo, file, 'mine\n');
    await trustMain({ cwd: f.yolo, home: f.home });
    await appMerge(f.yolo, f.home, 'tip', 'v1');
    assert.equal((await go(f)).cleaned.how, 'commit');
    assert.equal(read(f.yolo, file), 'mine\n');
    noApps(f);
  }
});

test('the update reads the apps from the live repo when it checks new rules', async () => {
  const f = await publicInstall();
  await go(f);
  commit(f.apps, 'apps/tip/index.html', 'x');
  for (const [file, text] of [['scripts/x.mjs', ''], ['docs/DESIGN.md', 'x\n']]) f.exportNext(file, text, '1111112');
  const sha = f.exportNext('host/app-check.mjs', "import fs from 'node:fs';\nconst dir = process.argv.at(-1);\nconsole.log(JSON.stringify(fs.readdirSync(dir).filter((a) => a !== '.gitkeep').map((app) => ({ app, problems: [{ check: 'x', text: 'y' }] }))));\n", '2222222');
  const r = await updateIt(f, { check: undefined });
  assert.equal(git(f.yolo, 'rev-parse', 'main'), sha);
  assert.deepEqual(r.failing.map((x) => x.app), ['tip']);
});

test('a new install gets an apps repo a build can merge into, once, and a killed one is finished', async () => {
  const f = await publicInstall();
  assert.equal((await go(f, { create: false })).state, 'none');
  assert.match(appsLine(f.yolo, f.home), /no apps repo yet/);
  for (const step of ['marked', 'committed', 'trusted']) { crashAt(f, step); assert.equal(appsRepo(f.yolo), null); }
  assert.deepEqual(await go(f), { state: 'created', apps: f.apps });
  assert.equal(exists(`${f.apps}.moving`), false);
  assert.equal(git(f.apps, 'config', 'yolo.root'), f.yolo);
  assert.equal(git(f.apps, 'remote'), '');
  assert.equal(git(f.apps, 'rev-list', '--count', 'main'), '1');
  assert.deepEqual(git(f.apps, 'ls-files').split('\n').sort(), ['.gitignore', 'AGENTS.md', 'CLAUDE.md', 'apps/.gitkeep']);
  assert.match(read(f.apps, 'CLAUDE.md'), /node "\$\(git config yolo\.root\)\/host\/build\.mjs" start/);
  assert.equal(trustedMain(f.apps, f.home), git(f.apps, 'rev-parse', 'main'));
  await appMerge(f.apps, f.home, 'tip', 'v1');
  assert.equal(appsLine(f.yolo, f.home), `apps: ${f.apps}, 1 app`);
  assert.equal((await createAppsRepo({ yoloDir: f.yolo, home: f.home })).state, 'live');
  assert.equal(read(f.apps, 'apps/tip/index.html'), 'v1');
});

test('git with no identity gets a generic one in the apps repo only; one that has it keeps it', () => {
  const f = base();
  const env = { ...process.env, HOME: f.home, XDG_CONFIG_HOME: f.home, GIT_CONFIG_NOSYSTEM: '1' };
  const run = (dir) => {
    execFileSync('git', ['init', '-q', '-b', 'main', dir]);
    write(dir, 'a', 'a');
    git(dir, 'add', 'a');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], { cwd: dir });
    execFileSync(process.execPath, ['--input-type=module', '-e', `import { settleApps } from ${JSON.stringify(MOVE)}; await settleApps({ yoloDir: ${JSON.stringify(dir)} });`], { env });
    const local = (repo) => { try { return git(repo, 'config', '--local', 'user.email'); } catch { return null; } };
    return [local(dir), local(appsPath(dir))];
  };
  assert.deepEqual(run(f.yolo), [null, 'yolo@localhost']);
  write(f.home, '.gitconfig', '[user]\n\tname = Alice\n\temail = alice@example.com\n');
  assert.deepEqual(run(path.join(f.root, 'other')), [null, null]);
});

test('a reinstall finds the kept apps repo; one of another yolo, or a plain folder, is refused', async () => {
  const f = await publicInstall();
  await go(f);
  const { commit: v1 } = await appMerge(f.apps, f.home, 'tip', 'v1');
  const g = { ...f, yolo: path.join(f.root, 'again') };
  git(f.root, 'clone', '-q', f.origin, g.yolo);
  g.apps = appsPath(g.yolo);
  fs.renameSync(f.apps, g.apps);
  assert.match((await go(g)).reason, /holds the apps of the yolo at .*yolo\.root/);
  assert.equal(git(g.apps, 'config', 'yolo.root'), f.yolo);
  fs.rmSync(f.yolo, { recursive: true });
  const trust = JSON.parse(fs.readFileSync(trustPath(f.home), 'utf8'));
  fs.writeFileSync(trustPath(f.home), JSON.stringify({ ...trust, [g.apps]: 'a'.repeat(40), [g.yolo]: 'b'.repeat(40) }));
  assert.equal((await go(g)).state, 'repointed');
  assert.equal(appsRepo(g.yolo), g.apps);
  assert.equal(git(g.apps, 'rev-parse', 'main'), v1);
  assert.equal(trustedMain(g.apps, g.home), v1);
  assert.equal(trustedMain(g.yolo, g.home), git(g.yolo, 'rev-parse', 'main'));
  await appMerge(g.apps, g.home, 'tip', 'v2');

  const h = { ...f, yolo: path.join(f.root, 'third') };
  git(f.root, 'clone', '-q', f.origin, h.yolo);
  fs.mkdirSync(appsPath(h.yolo));
  assert.match((await go(h)).reason, /is not a yolo apps repo/);
});

test('a fresh clone at an old path: a trust entry it does not have is replaced, one it has is not', async () => {
  const f = await publicInstall();
  const set = (sha) => { fs.mkdirSync(path.dirname(trustPath(f.home)), { recursive: true }); fs.writeFileSync(trustPath(f.home), JSON.stringify({ [f.yolo]: sha })); };
  set('c'.repeat(40));
  await go(f);
  assert.equal(trustedMain(f.yolo, f.home), f.first);
  const rec = await start({ cwd: f.yolo, request: 'host change' });
  commit(rec.worktree, 'host/a.mjs', 'two\n');
  await ready({ cwd: f.yolo, id: rec.id });
  await merge({ cwd: f.yolo, id: rec.id, home: f.home });
  set(f.first);
  await go(f);
  assert.equal(trustedMain(f.yolo, f.home), f.first);
  const next = await start({ cwd: f.yolo, request: 'another' });
  commit(next.worktree, 'host/a.mjs', 'three\n');
  await ready({ cwd: f.yolo, id: next.id });
  await rejects(merge({ cwd: f.yolo, id: next.id, home: f.home }), { message: /main moved outside a merge/ });
});
