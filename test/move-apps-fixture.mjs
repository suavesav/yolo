import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { merge, ready, start, trustMain, trustedMain } from '../host/build.mjs';
import { BACKUPS, settleApps } from '../host/move-apps.mjs';
import { appsPath, appsRepo } from '../host/repos.mjs';
import { update } from '../host/update.mjs';
import { tempDir } from './lifecycle.mjs';
import { commit, git, write } from './build-fixture.mjs';
import { initRepo } from './two-repos-fixture.mjs';

export const MOVE = new URL('../host/move-apps.mjs', import.meta.url).href;
export const PKG = JSON.stringify({ name: 't', type: 'module', scripts: { test: 'true' } });
export const IGNORED = 'yolo.config.json\n.DS_Store\nbuild/\n';
export const exists = (p) => fs.existsSync(p);
export const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

export async function appMerge(repo, home, app, text, extra = {}) {
  const rec = await start({ cwd: repo, request: `${app} ${text}`, app });
  commit(rec.worktree, `apps/${app}/index.html`, text);
  for (const [f, t] of Object.entries(extra)) commit(rec.worktree, f, t);
  await ready({ cwd: repo, id: rec.id });
  return merge({ cwd: repo, id: rec.id, home });
}

export function base() {
  const root = fs.realpathSync(tempDir('yolo-move-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  return { root, home, yolo: path.join(root, 'yolo') };
}

export async function privateInstall({ builds = true } = {}) {
  const f = base();
  initRepo(f.yolo);
  write(f.yolo, 'package.json', PKG);
  write(f.yolo, '.gitignore', IGNORED);
  write(f.yolo, 'host/a.mjs', 'export const a = 1;\n');
  commit(f.yolo, 'apps/two/index.html', 'two', 'init');
  await trustMain({ cwd: f.yolo, home: f.home });
  if (builds) {
    f.v1 = await appMerge(f.yolo, f.home, 'tip', 'v1');
    f.v2 = await appMerge(f.yolo, f.home, 'tip', 'v2');
  }
  write(f.yolo, 'yolo.config.json', '{"server":"x"}');
  f.apps = appsPath(f.yolo);
  f.main = git(f.yolo, 'rev-parse', 'main');
  return f;
}

export async function publicInstall() {
  const f = base();
  const author = path.join(f.root, 'author');
  const origin = path.join(f.root, 'origin.git');
  initRepo(author);
  write(author, 'package.json', PKG);
  write(author, '.gitignore', IGNORED);
  write(author, 'host/a.mjs', 'one\n');
  write(author, 'changelog/README.md', 'how\n');
  commit(author, 'apps/.gitkeep', '', 'Export from yolo at 1111111');
  git(f.root, 'clone', '-q', '--bare', author, origin);
  git(f.root, 'clone', '-q', origin, f.yolo);
  git(f.yolo, 'config', 'yolo.template', origin);
  git(f.yolo, 'config', 'user.name', 't');
  git(f.yolo, 'config', 'user.email', 't@t');
  const exportNext = (file, text, sha) => {
    commit(author, file, text, `Export from yolo at ${sha}`);
    git(author, 'push', '-q', origin, 'main');
    return git(author, 'rev-parse', 'HEAD');
  };
  return { ...f, origin, exportNext, apps: appsPath(f.yolo), first: git(f.yolo, 'rev-parse', 'main') };
}

export const go = (f, extra = {}) => settleApps({ yoloDir: f.yolo, home: f.home, say: () => {}, ...extra });
export const updateIt = (f, extra = {}) => update({ dir: f.yolo, home: f.home, hostRoot: null, say: () => {}, check: () => [], ...extra });
export const backups = (f) => git(f.yolo, 'for-each-ref', '--format=%(objectname)', BACKUPS).split('\n').filter(Boolean);
export const noApps = (f) => assert.deepEqual(git(f.yolo, 'ls-files', 'apps').split('\n'), ['apps/.gitkeep']);

export function settled(f) {
  assert.equal(appsRepo(f.yolo), f.apps);
  assert.equal(exists(`${f.apps}.moving`), false);
  noApps(f);
  for (const repo of [f.yolo, f.apps]) {
    assert.equal(git(repo, 'status', '--porcelain'), '', repo);
    assert.equal(trustedMain(repo, f.home), git(repo, 'rev-parse', 'main'), repo);
  }
  assert.ok(backups(f).includes(f.main));
  assert.equal(read(f.yolo, 'yolo.config.json'), '{"server":"x"}');
}

export function crashAt(f, step) {
  const code = `import { settleApps } from ${JSON.stringify(MOVE)};
await settleApps({ yoloDir: ${JSON.stringify(f.yolo)}, home: ${JSON.stringify(f.home)}, step: (s) => { if (s === ${JSON.stringify(step)}) process.kill(process.pid, 'SIGKILL'); } });`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(r.signal, 'SIGKILL', `${step} was not reached: ${r.stdout}${r.stderr}`);
}
