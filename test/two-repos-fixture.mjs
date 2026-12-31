import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_KEY, appsPath } from '../host/repos.mjs';
import { tempDir } from './lifecycle.mjs';
import { commit, git, write } from './build-fixture.mjs';

export function initRepo(dir) {
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
}

export function makeTwoRepos() {
  const root = fs.realpathSync(tempDir('yolo-two-'));
  const yolo = path.join(root, 'yolo');
  initRepo(yolo);
  write(yolo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: 'test ! -e FAIL' } }));
  write(yolo, 'docs/BUILD-BRIEF.md', 'BRIEF: read docs/DESIGN.md, run `npm run test:build`\n');
  write(yolo, 'docs/DESIGN.md', 'DESIGN\n');
  write(yolo, 'host/a.mjs', 'export const a = 1;\n');
  write(yolo, 'test/app-worlds.test.mjs', "import fs from 'node:fs';\nimport test from 'node:test';\ntest('apps', () => { for (const a of process.env.YOLO_TEST_APPS.split(' ')) if (fs.existsSync(`${process.env.YOLO_APPS_DIR}/${a}/BAD`)) throw new Error('bad app'); });\n");
  commit(yolo, 'apps/.gitkeep', '', 'init');
  const apps = appsPath(yolo);
  initRepo(apps);
  git(apps, 'config', ROOT_KEY, yolo);
  commit(apps, 'apps/one/index.html', 'one\n', 'one');
  return { root, yolo, apps };
}
