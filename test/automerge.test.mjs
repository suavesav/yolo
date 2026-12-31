import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { automergePath, readAutoMerge, writeAutoMerge, mayMerge } from '../host/automerge.mjs';

const tmpHome = (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-automerge-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
};

test('the store: off with no file, the yolo value and an app\'s own round trip, null follows yolo', (t) => {
  const home = tmpHome(t);
  assert.deepEqual(readAutoMerge({ home }), { auto: false, apps: {} });
  writeAutoMerge(true, { app: 'tuner', home });
  assert.deepEqual(readAutoMerge({ home }), { auto: false, apps: { tuner: true } }, 'one app on leaves the rest off');
  writeAutoMerge(null, { app: 'tuner', home });
  writeAutoMerge(false, { home });
  writeAutoMerge(true, { app: 'tuner', home });
  assert.deepEqual(readAutoMerge({ home }), { auto: false, apps: { tuner: true } });
  writeAutoMerge(true, { home });
  assert.deepEqual(readAutoMerge({ home }), { auto: true, apps: { tuner: true } }, 'the app keeps its own');
  assert.deepEqual(writeAutoMerge(null, { app: 'tuner', home }), { auto: true, apps: {} });
  assert.equal(fs.statSync(automergePath(home)).mode & 0o777, 0o600);
});

test('a value that is not one writes nothing', (t) => {
  const home = tmpHome(t);
  for (const bad of [null, undefined, 'off', 0]) assert.throws(() => writeAutoMerge(bad, { home }), (e) => e.code === 'value');
  for (const bad of [undefined, 'off', 0]) assert.throws(() => writeAutoMerge(bad, { app: 'tuner', home }), (e) => e.code === 'value');
  assert.throws(() => writeAutoMerge(false, { app: '__proto__', home }), (e) => e.code === 'value');
  assert.ok(!fs.existsSync(automergePath(home)));
});

test('a file that cannot be read whole is off', (t) => {
  const home = tmpHome(t);
  const file = automergePath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const text of ['', 'null', '[]', '{}', '{"auto":1,"apps":{}}', '{"auto":true}', '{"auto":true,"apps":{"one":"off"}}', '{"auto":true,"apps":{"../x":true}}', '{"auto":true,"apps":[]}']) {
    fs.writeFileSync(file, text);
    assert.deepEqual(readAutoMerge({ home }), { auto: false, apps: {} }, text);
  }
  fs.rmSync(file);
  fs.writeFileSync(path.join(home, 'x.json'), '{"auto":true,"apps":{}}');
  fs.symlinkSync(path.join(home, 'x.json'), file);
  assert.equal(readAutoMerge({ home }).auto, false);
  assert.throws(() => writeAutoMerge(true, { home }), (e) => e.code === 'link');
});

test('mayMerge: every app touched has to be on; none touched goes by yolo', () => {
  const on = { auto: true, apps: { held: false } };
  const off = { auto: false, apps: { free: true } };
  assert.equal(mayMerge(on, ['one']), true);
  assert.equal(mayMerge(on, ['held']), false);
  assert.equal(mayMerge(on, ['one', 'held']), false);
  assert.equal(mayMerge(on, []), true);
  assert.equal(mayMerge(off, ['free']), true);
  assert.equal(mayMerge(off, ['free', 'one']), false);
  assert.equal(mayMerge(off, ['constructor']), false);
  assert.equal(mayMerge(off, []), false);
  assert.equal(mayMerge(on, [], true), false);
  assert.equal(mayMerge(on, ['one'], true), false);
  assert.equal(mayMerge({ auto: true, apps: { one: true } }, [], true), true);
  assert.equal(mayMerge(off, ['free'], true), false);
});
