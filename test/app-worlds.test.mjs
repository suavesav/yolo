import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { APPS_DIR, escapes, appProblems, appNames, scopedApps } from '../host/app-check.mjs';

const APPS = APPS_DIR;
const apps = process.env.YOLO_TEST_APPS === undefined ? appNames(APPS, { dots: true }) : scopedApps(APPS);

test('the escape check sees what leaves the folder and passes what stays', () => {
  const dir = path.join(path.sep, 'r', 'apps', 'tip');
  const t = path.join(dir, 'test', 'tip.test.mjs');
  assert.deepEqual(escapes(dir, t, "import a from '../app.js';\nimport './fake-dom.mjs';\nnew URL(`../${f}`, import.meta.url);\npath.resolve(here, '..')"), []);
  assert.deepEqual(escapes(dir, t, "import a from '../../calc/app.js';"), ['../../calc/app.js']);
  assert.deepEqual(escapes(dir, t, "await import('../../../host/serve.mjs')"), ['../../../host/serve.mjs']);
  assert.deepEqual(escapes(dir, t, "new URL('../../../test/fixtures/x.mjs', import.meta.url)"), ['../../../test/fixtures/x.mjs']);
  assert.deepEqual(escapes(dir, t, "path.join(ROOT, '../../host/serve.mjs')"), ['../../host/serve.mjs']);
  assert.deepEqual(escapes(dir, t, "path.resolve(here, '..', '..')"), ["'..', '..'"]);
  assert.deepEqual(escapes(dir, path.join(dir, 'app.js'), "path.resolve(here, '..')"), ["'..'"]);
  assert.deepEqual(escapes(dir, path.join(dir, 'index.html'), '<script src="../shared/x.js"></script><link href="./style.css">'), ['../shared/x.js']);
});

test('every app fits in what the phone syncs', () => {
  const bad = [];
  for (const app of apps) {
    for (const p of appProblems(path.join(APPS, app), { app })) if (p.check === 'size') bad.push(`apps/${app}/${p.text}`);
  }
  assert.deepEqual(bad, []);
});

test('no file under apps/<name>/ reaches outside its own folder', () => {
  const bad = [];
  for (const app of apps) {
    for (const p of appProblems(path.join(APPS, app), { app })) if (p.check === 'folder') bad.push(`apps/${app}/${p.text}`);
  }
  assert.deepEqual(bad, []);
});
