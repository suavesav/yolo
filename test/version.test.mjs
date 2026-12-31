import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FIRST_RELEASE, RELEASES_FILE, installedVersion, parseReleases, releaseOf, releasesBetween, shellRelease, versionReader } from '../host/version.mjs';
import { olderVersion, shellBehind } from '../host/launcher/model.js';
import { releaseToPublish } from '../scripts/export.mjs';
import { generate } from '../scripts/gen-xcodeproj.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmps = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-version-'))); tmps.push(d); return d; };
const pkg = (version) => JSON.stringify({ name: 'yolo', version });
function repo() {
  const dir = tmp();
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main', `--separate-git-dir=${path.join(tmp(), 'gitdir')}`);
  const commit = (files, msg = 'x') => {
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', msg);
    return git('rev-parse', 'HEAD');
  };
  return { dir, git, commit };
}

test('one number: package.json has a release version and the newest notes are its own, in falling order', () => {
  const version = installedVersion(ROOT);
  assert.ok(version, 'package.json version is x.y.z, from 0.8.0 on');
  const all = parseReleases(fs.readFileSync(path.join(ROOT, RELEASES_FILE), 'utf8'));
  assert.equal(all[0].version, version, `the first section of ${RELEASES_FILE} is the version in package.json`);
  for (const [i, r] of all.entries()) {
    assert.ok(r.body, `v${r.version} has notes`);
    if (i) assert.ok(olderVersion(r.version, all[i - 1].version), `v${r.version} is below v${all[i - 1].version}`);
  }
});

test('releaseOf: a release from 0.8.0 on, without a last zero; anything else is no release', () => {
  assert.equal(releaseOf(pkg('0.8.0')), FIRST_RELEASE);
  assert.equal(releaseOf(pkg('0.8.1')), '0.8.1');
  assert.equal(releaseOf(pkg('0.10.0')), '0.10');
  assert.equal(releaseOf(pkg('1.0.0')), '1.0');
  for (const v of ['0.1.0', '0.7.9', '0.8', 'v0.8.0', '0.8.0-x', '0.08.0', '0.8.0\n', 8, undefined]) assert.equal(releaseOf(pkg(v)), null, String(v));
  assert.equal(releaseOf('not json'), null);
  assert.equal(releaseOf('null'), null);
  assert.equal(releaseOf(null), null);
});

test('olderVersion compares by number; shellBehind speaks only of a phone that is behind', () => {
  assert.ok(olderVersion('0.9', '0.10'));
  assert.ok(olderVersion('0.8', '0.8.1'));
  assert.ok(!olderVersion('0.8', '0.8.0'));
  assert.ok(!olderVersion('1.0', '0.9.9'));
  assert.equal(shellBehind('0.7', '0.8'), 'v0.7, out of date');
  for (const [have, needs] of [['0.8', '0.8'], ['0.9', '0.8'], [null, '0.8'], ['0.7', null], ['0.7', undefined], ['x', '0.8']]) assert.equal(shellBehind(have, needs), null);
});

test('releasesBetween: above the one you have, up to the new one', () => {
  const text = '# Releases\n\nIntro.\n\n## v0.10\n\n- c\n\n## v0.9\n\n- b\n\n## v0.8\n\n- a\n';
  assert.deepEqual(releasesBetween(text, '0.8', '0.10'), [{ version: '0.10', body: '- c' }, { version: '0.9', body: '- b' }]);
  assert.deepEqual(releasesBetween(text, null, '0.9').map((r) => r.version), ['0.9', '0.8']);
  assert.deepEqual(releasesBetween(text, '0.9', '0.9'), []);
  assert.deepEqual(releasesBetween(text, '0.9', null), []);
  assert.deepEqual(releasesBetween(null, '0.8', '0.9'), []);
});

test('shellRelease: the newest version among the commits that changed the shell, its UI tests left out', () => {
  const r = repo();
  r.commit({ 'package.json': pkg('0.1.0'), 'Shell/Shell/A.swift': '1' });
  const read = versionReader(r.dir);
  assert.deepEqual(read(), { version: null, shellNeeds: null }, 'a shell from before the first release');
  r.commit({ 'package.json': pkg('0.8.0'), 'Shell/Shell/A.swift': '2' });
  assert.deepEqual(read(), { version: '0.8', shellNeeds: '0.8' });
  r.commit({ 'package.json': pkg('0.9.0'), 'host/x.mjs': '1', 'Shell/UITests/T.swift': '1' });
  assert.deepEqual(read(), { version: '0.9', shellNeeds: '0.8' });
  r.git('checkout', '-q', '-b', 'local', 'main~1');
  r.commit({ 'Shell/Shell/B.swift': 'mine' });
  r.git('checkout', '-q', 'main');
  r.commit({ 'package.json': pkg('0.10.0'), 'Shell/Shell/A.swift': '3' });
  r.git('checkout', '-q', 'local');
  r.commit({ 'Shell/Shell/B.swift': 'mine, later' });
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--no-ff', '-m', 'merge', 'local');
  assert.equal(shellRelease(r.dir), '0.10', 'a later commit made on an older release does not lower it');
  r.commit({ 'Shell/Shell/A.swift': '4' });
  r.git('rm', '-q', 'package.json');
  r.commit({ 'Shell/Shell/A.swift': '5' });
  assert.equal(shellRelease(r.dir), '0.10', 'a commit without a package.json is passed over');
  assert.equal(shellRelease(tmp()), null);
  assert.deepEqual(versionReader(null)(), { version: null, shellNeeds: null });
});

test('releaseToPublish: a newer version with notes of its own, or a refusal', () => {
  const src = tmp();
  const put = (version, notes) => { fs.writeFileSync(path.join(src, 'package.json'), pkg(version)); fs.mkdirSync(path.join(src, 'docs'), { recursive: true }); fs.writeFileSync(path.join(src, RELEASES_FILE), notes); };
  const target = repo();
  target.commit({ 'package.json': pkg('0.1.0') });
  const go = () => releaseToPublish(target.dir, { root: src });
  put('0.8.0', '# Releases\n\n## v0.8\n\n- first\n');
  assert.deepEqual(go(), { version: '0.8', last: null, notes: '- first' }, 'the first one over an export with no number');
  target.commit({ 'package.json': pkg('0.8.0') });
  assert.throws(go, /the target is already at v0\.8; merge a build that sets a newer version/);
  put('0.9.0', '# Releases\n\n## v0.8\n\n- first\n');
  assert.throws(go, /package\.json says v0\.9 and the first section of docs\/RELEASES\.md is v0\.8/);
  put('0.9.0', '# Releases\n\n## v0.9\n\n## v0.8\n\n- first\n');
  assert.throws(go, /no notes under v0\.9/);
  put('0.9.0', '# Releases\n\n## v0.9\n\n- second\n\n## v0.8\n\n- first\n');
  assert.deepEqual(go(), { version: '0.9', last: '0.8', notes: '- second' });
  put('0.1.0', '');
  assert.throws(go, /no release version/);
});

test('the iPhone app is built with the version in package.json', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'package.json'), pkg('0.9.2'));
  fs.mkdirSync(path.join(root, 'Shell'));
  generate({ server: 'http://mac.tail1234.ts.net:4790/', team: 'ABCDE12345', bundleId: 'yolo.alice' }, { root, quiet: true });
  const text = fs.readFileSync(path.join(root, 'Shell', 'Shell.xcodeproj', 'project.pbxproj'), 'utf8');
  const found = [...text.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((m) => m[1]);
  assert.ok(found.length);
  assert.deepEqual([...new Set(found)], ['0.9.2']);
});

test('Settings paints the version it was served and asks the shell for its own', () => {
  const js = fs.readFileSync(path.join(ROOT, 'host/launcher/launcher.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'host/launcher/index.html'), 'utf8');
  for (const id of ['versionrows', 'version', 'shellold']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(js, /paintPair\(\);\n\s+paintVersion\(\);/);
  assert.match(js, /shellBehind\(have, data\.shellNeeds\)/);
  assert.match(js, /native\('device\.info'\)\)\.shellVersion/);
});

test('setup --check prints the version first', (t) => {
  const linked = fs.statSync(path.join(ROOT, '.git'), { throwIfNoEntry: false })?.isFile();
  if (linked) return t.skip('--check refuses in a linked worktree');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'host/setup.mjs'), '--check'], { encoding: 'utf8', env: { ...process.env, YOLO_DEVICES_DIR: tmp() } });
  assert.equal(r.stdout.split('\n')[0], `yolo v${installedVersion(ROOT)}`);
});
