import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathWithGit } from '../host/gitpath.mjs';
import { gitEnv, ready, start, testBuild } from '../host/build.mjs';
import { tempDir } from './lifecycle.mjs';

function withGit(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'git'), '#!/bin/sh\n', { mode: 0o755 });
  return dir;
}

test('pathWithGit puts the developer git just before /usr/bin and leaves every other PATH alone', () => {
  const dev = tempDir('yolo-dev-');
  const bin = withGit(path.join(dev, 'usr', 'bin'));
  const own = withGit(path.join(dev, 'own'));
  const mac = (PATH, find = () => dev) => pathWithGit(PATH, { platform: 'darwin', find });
  const never = () => assert.fail('looked up the developer directory');
  assert.equal(mac('/opt/none:/usr/bin:/bin'), `/opt/none:${bin}:/usr/bin:/bin`);
  assert.equal(mac(`${own}:/usr/bin`, never), `${own}:/usr/bin`, 'a git ahead of the shim is kept');
  assert.equal(mac(mac('/usr/bin:/bin'), never), `${bin}:/usr/bin:/bin`, 'a second pass adds nothing');
  assert.equal(mac('/bin', never), '/bin');
  assert.equal(mac(undefined, never), undefined);
  assert.equal(pathWithGit('/usr/bin', { platform: 'linux', find: never }), '/usr/bin');
  for (const find of [() => null, () => 'relative', () => path.join(dev, 'missing')]) assert.equal(mac('/usr/bin', find), '/usr/bin');
});

test('a tools folder with compilers is left off: they need the shim to find the SDK', () => {
  for (const tool of ['swiftc', 'clang']) {
    const dev = tempDir('yolo-clt-');
    const bin = withGit(path.join(dev, 'usr', 'bin'));
    fs.writeFileSync(path.join(bin, tool), '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(pathWithGit('/usr/bin', { platform: 'darwin', find: () => dev }), '/usr/bin', tool);
  }
});

test('host git calls, ready and test:build all run with that PATH', async (t) => {
  const saved = process.env.PATH;
  process.env.PATH = '/usr/bin:/bin';
  t.after(() => { process.env.PATH = saved; });
  const root = fs.realpathSync(tempDir('yolo-gitpath-'));
  const repo = path.join(root, 'repo');
  const seen = path.join(root, 'seen');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  git(root, 'init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: `printf %s "$PATH" > '${seen}'` } }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const rec = await start({ cwd: repo, request: 'path' });
  fs.writeFileSync(path.join(rec.worktree, 'a.txt'), 'a');
  git(rec.worktree, 'add', '-A');
  git(rec.worktree, 'commit', '-q', '-m', 'a');
  await ready({ cwd: repo, id: rec.id });
  assert.equal(fs.readFileSync(seen, 'utf8'), pathWithGit(`${path.dirname(process.execPath)}:/usr/bin:/bin`));
  let env;
  await testBuild({ cwd: rec.worktree, say: () => {}, spawn: (cmd, args, opts) => { env = opts.env; return { status: 0 }; } });
  assert.equal(env.PATH, pathWithGit('/usr/bin:/bin'));
  assert.equal(gitEnv().PATH, pathWithGit('/usr/bin:/bin'));
});
