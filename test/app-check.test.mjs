import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appNames, scopedApps, appProblems, sizeProblems, checkApps, summary, reportLines, fixRequest, designTokens } from '../host/app-check.mjs';
import { start, ready, getBuild, testBuild, untouchedFailing } from '../host/build.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONTRACT = ['test/app-worlds.test.mjs', 'test/changelog.test.mjs', 'test/app-security.test.mjs', 'test/app-style.test.mjs', 'test/comments.test.mjs'];
const roots = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const commit = (dir, file, text, msg = `edit ${file}`) => { write(dir, file, text); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); };

const { block } = designTokens();
const GOOD_CSS = `${block}html,body{height:100%;margin:0;background:var(--bg)}
@media (orientation:landscape) and (max-height:520px){h1{font-size:17px}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
`;
const HEAD = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark">';

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-appcheck-')));
  roots.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  for (const dir of ['host', 'scripts']) fs.cpSync(path.join(ROOT, dir), path.join(repo, dir), { recursive: true });
  for (const f of [...CONTRACT, 'docs/DESIGN.md', 'changelog/README.md']) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(repo, f));
  }
  write(repo, 'changelog/2026-01-01-first.md', '# 2026-01-01 — First\n\nBody.\n');
  write(repo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: 'node --test "test/*.test.mjs"', 'test:platform': 'node --test "test/*.test.mjs"' } }));
  for (const app of ['good', 'old']) {
    write(repo, `apps/${app}/manifest.json`, JSON.stringify({ name: app, icon: 'icon.svg', color: '#f0ad1f', description: 'x' }));
    write(repo, `apps/${app}/index.html`, `<!doctype html>${HEAD}<link rel="stylesheet" href="style.css"><h1>${app}</h1><script src="app.js"></script>`);
    write(repo, `apps/${app}/style.css`, app === 'good' ? GOOD_CSS : GOOD_CSS.replace('orientation:landscape', 'min-width:700px'));
    write(repo, `apps/${app}/app.js`, app === 'good' ? 'document.querySelector("h1").textContent = "hi";\n' : 'const name = location.hash;\ndocument.querySelector("h1").innerHTML = name;\n');
  }
  git(root, 'init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return { root, repo, home: path.join(root, 'home') };
}

const run = (repo, env) => {
  const base = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  return spawnSync(process.execPath, ['--test', ...CONTRACT], { cwd: repo, encoding: 'utf8', env: { ...base, ...env } });
};

test('scopedApps: every app, or the named ones; a name with no folder throws', () => {
  const { repo } = fixture();
  const apps = path.join(repo, 'apps');
  assert.deepEqual(appNames(apps), ['good', 'old']);
  assert.deepEqual(scopedApps(apps, undefined), ['good', 'old']);
  assert.deepEqual(scopedApps(apps, 'old'), ['old']);
  assert.deepEqual(scopedApps(apps, ' old  good old '), ['good', 'old']);
  assert.throws(() => scopedApps(apps, 'gone'), /YOLO_TEST_APPS names gone, which is not under/);
  assert.throws(() => scopedApps(apps, ''), /names no app/);
  assert.deepEqual(appNames(path.join(repo, 'nowhere')), []);
});

test('appProblems and checkApps: each check by name, and the request that fixes an app', () => {
  const { repo } = fixture();
  const apps = path.join(repo, 'apps');
  assert.deepEqual(appProblems(path.join(apps, 'good')), []);
  const old = appProblems(path.join(apps, 'old'));
  assert.deepEqual(old.map((p) => p.check), ['scan', 'style']);
  assert.match(old[0].text, /^app\.js:2 html-sink: /);
  assert.equal(old[1].text, 'no landscape layout');
  write(repo, 'apps/old/changelog/bad name.md', 'x');
  write(repo, 'apps/old/test/x.test.mjs', "import '../../good/app.js';\n");
  assert.deepEqual(appProblems(path.join(apps, 'old')).map((p) => p.check), ['scan', 'style', 'folder', 'changelog']);
  const found = checkApps({ appsDir: apps });
  assert.deepEqual(found.map((r) => r.app), ['old']);
  assert.equal(found[0].request, fixRequest('old'));
  assert.equal(found[0].request, 'Bring old up to the current app rules');
  assert.equal(summary(old), '1 scan finding (html-sink), no landscape layout');
  assert.deepEqual(reportLines([{ app: 'old', problems: old, request: fixRequest('old') }]), ['old: 1 scan finding (html-sink), no landscape layout. To fix, ask for: Bring old up to the current app rules']);
  assert.deepEqual(checkApps({ appsDir: apps, apps: ['good'] }), []);
  write(repo, 'apps/good/app.js', "window.native('photos.list', {});\n");
  const undeclared = checkApps({ appsDir: apps, apps: ['good'] });
  assert.deepEqual(undeclared[0].problems.map((p) => p.rule), ['undeclared-bridge']);
  assert.equal(summary(undeclared[0].problems), '1 scan finding (undeclared-bridge)');
  write(repo, 'apps/good/app.js', 'document.querySelector("h1").textContent = "hi";\n');
  write(repo, 'apps/good/test/locked.test.mjs', '');
  for (const f of ['app.js', 'test/locked.test.mjs']) fs.chmodSync(path.join(apps, 'good', f), 0);
  const locked = checkApps({ appsDir: apps });
  assert.deepEqual(locked.map((r) => r.app), ['good', 'old'], 'the other apps are still checked');
  assert.deepEqual(locked[0].problems.map((p) => p.text), ['app.js:1 not-scanned: could not be read (EACCES)', 'test/locked.test.mjs could not be read']);
  fs.chmodSync(path.join(apps, 'good', 'app.js'), 0o644);
  fs.rmSync(path.join(apps, 'good', 'test'), { recursive: true });
  const design = fs.readFileSync(path.join(ROOT, 'docs', 'DESIGN.md'), 'utf8').replace('--tap:', '--brand-new:1px;--tap:');
  assert.ok(checkApps({ appsDir: apps, design }).find((r) => r.app === 'good').problems.some((p) => p.text === 'light block lacks --brand-new'));
});

test('sizeProblems: a file, a count and a total the phone would not sync; tests and changelog are not synced', () => {
  const { repo } = fixture();
  const app = path.join(repo, 'apps', 'good');
  assert.deepEqual(sizeProblems(app), []);
  write(repo, 'apps/good/big.bin', 'x'.repeat(3 * 1024 * 1024));
  write(repo, 'apps/good/test/huge.bin', 'x'.repeat(9 * 1024 * 1024));
  const MB = 1024 * 1024;
  assert.deepEqual(sizeProblems(app, { files: 100, fileBytes: 2 * MB, totalBytes: 100 * MB }), ['big.bin is over 2 MB, so the phone would not sync']);
  assert.deepEqual(sizeProblems(app, { files: 100, fileBytes: 5 * MB, totalBytes: 4 * MB }), ['more than 2 MB in one app']);
  assert.match(sizeProblems(app, { files: 2, fileBytes: 5 * MB, totalBytes: 100 * MB })[0], /^\d files, more than 1 for one app$/);
});

test('apps that each fit but not together: the largest is named, and a check of one app does not look', () => {
  const { repo } = fixture();
  const apps = path.join(repo, 'apps');
  const MB = 1024 * 1024;
  write(repo, 'apps/good/a.bin', 'x'.repeat(2 * MB));
  write(repo, 'apps/old/a.bin', 'x'.repeat(MB));
  const size = (limits, only = null) => checkApps({ appsDir: apps, apps: only, limits: { files: 5000, fileBytes: 50 * MB, totalBytes: 500 * MB, ...limits } })
    .flatMap((r) => r.problems.filter((p) => p.check === 'size').map((p) => `${r.app}: ${p.text}`));
  assert.deepEqual(size({}), []);
  assert.deepEqual(size({ totalBytes: 3 * MB }), ['good: the apps are over 3 MB together, so the phone would sync none; this is the largest']);
  assert.deepEqual(size({ totalBytes: 3 * MB }, ['good']), []);
  assert.match(size({ files: 3 })[0], /: the apps are over 3 files together/);
});

test('the app tests check the apps YOLO_TEST_APPS names, every app without it, and fail on a name with no folder', () => {
  const { repo } = fixture();
  const all = run(repo, {});
  assert.equal(all.status, 1);
  assert.match(all.stdout, /old: the stylesheet keeps to the token block/);
  const good = run(repo, { YOLO_TEST_APPS: 'good' });
  assert.equal(good.status, 0, good.stdout);
  assert.doesNotMatch(good.stdout, /old: the stylesheet/);
  assert.equal(run(repo, { YOLO_TEST_APPS: 'old' }).status, 1);
  const gone = run(repo, { YOLO_TEST_APPS: 'gone' });
  assert.equal(gone.status, 1);
  assert.match(gone.stdout + gone.stderr, /YOLO_TEST_APPS names gone/);
});

test('an app-only build goes pending with another app failing; a build on the failing app has to fix it', async () => {
  const { repo, home } = fixture();
  const a = await start({ cwd: repo, request: 'good change', app: 'good' });
  commit(a.worktree, 'apps/good/app.js', 'document.querySelector("h1").textContent = "hello";\n');
  const made = await ready({ cwd: repo, id: a.id });
  assert.equal(made.state, 'pending');
  assert.deepEqual(made.apps, ['good']);

  const b = await start({ cwd: repo, request: 'old change', app: 'old' });
  commit(b.worktree, 'apps/old/index.html', `<!doctype html>${HEAD}<link rel="stylesheet" href="style.css"><h1>older</h1><script src="app.js"></script>`);
  await assert.rejects(ready({ cwd: repo, id: b.id }), /tests failed in [\s\S]*old: the stylesheet keeps to the token block/);
  const lines = [];
  const scripts = [];
  const code = await testBuild({ cwd: b.worktree, say: (l) => lines.push(l), spawn: (cmd, args) => { scripts.push(args[1]); return { status: 3 }; } });
  assert.equal(code, 3);
  assert.deepEqual(scripts, [`YOLO_TEST_APPS="old" node --test ${CONTRACT.map((c) => `"${c}"`).join(' ')}`]);
  assert.deepEqual(lines, [`$ ${scripts[0]}`]);
  write(b.worktree, 'apps/old/style.css', GOOD_CSS);
  commit(b.worktree, 'apps/old/app.js', 'document.querySelector("h1").textContent = location.hash;\n');
  assert.equal((await ready({ cwd: repo, id: b.id })).state, 'pending');
  assert.equal(getBuild(repo, a.id).state, 'pending');
  void home;
});

test('test:build: an untracked file counts, nothing changed runs nothing, and a platform change runs the platform script', async () => {
  const { repo } = fixture();
  const a = await start({ cwd: repo, request: 'docs' });
  const lines = [];
  const scripts = [];
  const opts = { cwd: a.worktree, say: (l) => lines.push(l), spawn: (cmd, args) => { scripts.push(args[1]); return { status: 0 }; } };
  assert.equal(await testBuild(opts), 0);
  assert.deepEqual([lines, scripts], [['nothing to test: no changes against main'], []]);
  write(a.worktree, 'apps/good/extra.js', '1;\n');
  assert.equal(await testBuild(opts), 0);
  assert.match(scripts[0], /^YOLO_TEST_APPS="good" node --test /);
  write(a.worktree, 'host/extra.mjs', '1;\n');
  scripts.length = 0;
  assert.equal(await testBuild(opts), 0);
  assert.deepEqual(scripts, ['node --test "test/*.test.mjs"']);
});

test('a build that deletes or renames an app is tested on what is left of it', async () => {
  const { repo } = fixture();
  const lines = [];
  const scripts = [];
  const opts = (cwd) => ({ cwd, say: (l) => lines.push(l), spawn: (cmd, args) => { scripts.push(args[1]); return { status: 0 }; } });
  const a = await start({ cwd: repo, request: 'remove old', app: 'old' });
  git(a.worktree, 'rm', '-r', '-q', 'apps/old');
  git(a.worktree, 'commit', '-q', '-m', 'Remove old');
  assert.equal(await testBuild(opts(a.worktree)), 0);
  assert.deepEqual([scripts, lines], [[], ['nothing to test: old removed, and nothing of an app is left to check']]);
  assert.equal((await ready({ cwd: repo, id: a.id })).state, 'pending');
  const b = await start({ cwd: repo, request: 'rename good', app: 'good' });
  git(b.worktree, 'mv', 'apps/good', 'apps/better');
  git(b.worktree, 'commit', '-q', '-m', 'Rename good');
  assert.equal(await testBuild(opts(b.worktree)), 0);
  assert.deepEqual(scripts, [`YOLO_TEST_APPS="better" node --test ${CONTRACT.map((c) => `"${c}"`).join(' ')}`]);
  assert.equal((await ready({ cwd: repo, id: b.id })).state, 'pending');
  assert.equal(run(b.worktree, { YOLO_TEST_APPS: 'good' }).status, 1);
});

test('the folder check covers a dot folder under apps/; check-apps refuses a flag it does not know', () => {
  const { repo } = fixture();
  write(repo, 'apps/.dot/a.js', "import '../../host/serve.mjs';\n");
  assert.deepEqual(appNames(path.join(repo, 'apps')), ['good', 'old']);
  assert.deepEqual(appNames(path.join(repo, 'apps'), { dots: true }), ['.dot', 'good', 'old']);
  const worlds = spawnSync(process.execPath, ['--test', 'test/app-worlds.test.mjs'], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(worlds.status, 1);
  assert.match(worlds.stdout, /apps\/\.dot\/a\.js reaches outside the app/);
  const cli = (...args) => spawnSync(process.execPath, [path.join(repo, 'host', 'app-check.mjs'), ...args], { encoding: 'utf8' });
  for (const args of [['--nope'], ['--apps'], ['--apps', '--json'], ['--design'], ['--design', path.join(repo, 'no-such.md')], ['gone']]) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '');
  }
  const ok = cli('good', '--json');
  assert.equal(ok.status, 0);
  assert.deepEqual(JSON.parse(ok.stdout), []);
  const bad = cli('--apps', path.join(repo, 'apps'), '--design', path.join(repo, 'docs', 'DESIGN.md'));
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^old: 2 problems\n {2}scan: app\.js:2 html-sink: .*\n {2}style: no landscape layout\n {2}To fix, ask for: Bring old up to the current app rules\n$/);
});

test('a failed run that covered every app names the apps it did not change', () => {
  const { repo } = fixture();
  assert.deepEqual(untouchedFailing(repo, { apps: ['good'], appOnly: false, whole: false }), ['apps/old fails the app checks and this build did not change it: 1 scan finding (html-sink), no landscape layout']);
  assert.deepEqual(untouchedFailing(repo, { apps: ['old'], appOnly: false, whole: false }), []);
  assert.deepEqual(untouchedFailing(repo, { apps: ['good'], appOnly: true, whole: false }), []);
});
