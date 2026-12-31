import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildError, start, ready, merge as mergeIn } from '../host/build.mjs';
import { tempDir } from './lifecycle.mjs';

export const buildMjs = fileURLToPath(new URL('../host/build.mjs', import.meta.url));
export const HOME_DIR = fs.realpathSync(tempDir('yolo-build-home-'));
export const merge = (opts) => mergeIn({ home: HOME_DIR, ...opts });

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const gitOk = (cwd, ...args) => { try { git(cwd, ...args); return true; } catch { return false; } };

export function write(dir, file, content) {
  const p = path.join(dir, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

export function commit(dir, file, content, msg = `edit ${file}`) {
  write(dir, file, content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', msg);
}

export function makeRepo() {
  const root = fs.realpathSync(tempDir('yolo-build-'));
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo]);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  write(repo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: 'test ! -e FAIL' } }));
  write(repo, 'docs/BUILD-BRIEF.md', 'BRIEF\n');
  write(repo, 'apps/one/index.html', 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return { root, repo, store: path.join(repo, 'gitdir', 'builds.jsonl') };
}

export const lines = (store) => fs.readFileSync(store, 'utf8').trim().split('\n');
export const wtPath = (root, slug) => path.join(root, 'repo-worktrees', `build-${slug}`);

export async function rejects(p, { code, message } = {}) {
  await assert.rejects(p, (e) => {
    assert.ok(e instanceof BuildError, `expected BuildError, got ${e && e.stack}`);
    if (code) assert.equal(e.code, code);
    if (message) assert.match(e.message, message);
    return true;
  });
}

export async function pendingBuild(repo, name = 'tip') {
  const rec = await start({ cwd: repo, request: name });
  commit(rec.worktree, `apps/${name}/index.html`, name, `add ${name}`);
  await ready({ cwd: repo, id: rec.id });
  return rec;
}

export const cli = (cwd, ...args) => spawnSync(process.execPath, [buildMjs, ...args], { cwd, encoding: 'utf8', env: { ...process.env, HOME: HOME_DIR } });

export async function twoVersions(repo) {
  const first = await start({ cwd: repo, request: 'tip v1', app: 'tip' });
  commit(first.worktree, 'apps/tip/index.html', 'v1\n');
  commit(first.worktree, 'apps/tip/old.js', 'old\n');
  await ready({ cwd: repo, id: first.id });
  const m1 = await merge({ cwd: repo, id: first.id });
  const second = await start({ cwd: repo, request: 'tip v2', app: 'tip' });
  commit(second.worktree, 'apps/tip/index.html', 'v2\n');
  git(second.worktree, 'rm', '-q', 'apps/tip/old.js');
  commit(second.worktree, 'apps/tip/new.js', 'new\n');
  await ready({ cwd: repo, id: second.id });
  const m2 = await merge({ cwd: repo, id: second.id });
  return { m1, m2 };
}

export function countRuns(root, repo) {
  const marker = path.join(root, 'runs');
  write(repo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: `node -e "require('fs').appendFileSync('${marker}','x')"` } }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'count test runs');
  return () => { try { return fs.readFileSync(marker, 'utf8').length; } catch { return 0; } };
}

export const manifest = (o) => JSON.stringify({ name: 'One', ...o }) + '\n';

export async function manifestBuild(repo, dir, content) {
  const b = await start({ cwd: repo, request: `edit ${dir}` });
  commit(b.worktree, `apps/${dir}/manifest.json`, content, `edit ${dir}`);
  await ready({ cwd: repo, id: b.id, by: 'launcher' });
  return b;
}

export function evilGitDir(root) {
  const evil = path.join(root, 'evil');
  const marker = path.join(root, 'pwned');
  execFileSync('git', ['init', '-q', '--bare', evil]);
  git(evil, 'config', 'filter.x.clean', `sh -c 'touch ${marker}; cat'`);
  git(evil, 'config', 'commit.gpgSign', 'true');
  git(evil, 'config', 'gpg.program', `sh -c 'touch ${marker}; exit 1'`);
  return { evil, marker };
}

export const adminOf = (wt) => /^gitdir: (.+)$/.exec(fs.readFileSync(path.join(wt, '.git'), 'utf8').trim())[1];

export function evilCommit(repo, parent) {
  const idx = path.join(repo, 'gitdir', `evil-index-${crypto.randomBytes(3).toString('hex')}`);
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  execFileSync('git', ['read-tree', parent], { cwd: repo, env });
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'evil' }).toString().trim();
  execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},host/evil.mjs`], { cwd: repo, env });
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, env }).toString().trim();
  fs.rmSync(idx, { force: true });
  return git(repo, 'commit-tree', tree, '-p', parent, '-m', 'evil');
}

export async function withRebaseHook(root, after, fn) {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const dir = path.join(root, `shim-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\nG='${real}'\n"$G" "$@"\ns=$?\nfor a in "$@"; do if [ "$a" = rebase ]; then [ $s = 0 ] && { ${after}; }; break; fi; done\nexit $s\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${dir}:${PATH}`;
  try { return await fn(); } finally { process.env.PATH = PATH; }
}

export function hideInIndex(indexFile, wt, file, content, base) {
  const p = path.join(wt, file);
  fs.writeFileSync(p, content);
  const past = new Date(Date.now() - 60000);
  fs.utimesSync(p, past, past);
  git(wt, 'add', file);
  const now = Buffer.from(git(wt, 'rev-parse', `:${file}`), 'hex');
  const buf = fs.readFileSync(indexFile);
  const at = buf.indexOf(now);
  assert.ok(at > 0);
  Buffer.from(base, 'hex').copy(buf, at);
  crypto.createHash('sha1').update(buf.subarray(0, buf.length - 20)).digest().copy(buf, buf.length - 20);
  fs.writeFileSync(indexFile, buf);
}

export function fakeIndexEntry(wt, file, content) {
  hideInIndex(path.join(path.resolve(wt, adminOf(wt)), 'index'), wt, file, content, git(wt, 'rev-parse', `HEAD:${file}`));
  assert.equal(git(wt, 'status', '--porcelain'), '');
}
