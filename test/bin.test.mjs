import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, refusal, inspect, target, installedRoot, REPO, MIN_NODE } from '../bin/yolo.mjs';
import { HOST_LABEL } from '../host/deploy.mjs';
import { hostPlist } from '../host/setup.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const tmpDir = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-bin-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const checkout = (dir) => {
  fs.mkdirSync(path.join(dir, 'host'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'yolo' }));
  fs.writeFileSync(path.join(dir, 'host', 'setup.mjs'), '');
};

test('parseArgs: one folder, --yes, --help; anything else refused', () => {
  assert.deepEqual(parseArgs([]), { dir: null, yes: false, help: false, agent: null });
  assert.deepEqual(parseArgs(['~/code/yolo', '--yes']), { dir: '~/code/yolo', yes: true, help: false, agent: null });
  assert.deepEqual(parseArgs(['-y', '-h']), { dir: null, yes: true, help: true, agent: null });
  assert.throws(() => parseArgs(['--force']), /unknown option --force/);
  assert.throws(() => parseArgs(['a', 'b']), /unexpected argument b/);
});

test('refusal: a Mac with a current Node, nothing else', () => {
  assert.equal(refusal({ platform: 'darwin', node: `${MIN_NODE}.0.0` }), null);
  assert.match(refusal({ platform: 'linux', node: '22.0.0' }), /needs a Mac/);
  assert.match(refusal({ platform: 'darwin', node: '18.19.0' }), /Node 22 or newer is needed; this is 18\.19\.0/);
});

test('inspect: absent, empty, a yolo checkout, anything else', (t) => {
  const tmp = tmpDir(t);
  assert.equal(inspect(path.join(tmp, 'nowhere')), 'absent');
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty);
  assert.equal(inspect(empty), 'empty');
  const co = path.join(tmp, 'co');
  checkout(co);
  assert.equal(inspect(co), 'checkout');
  const other = path.join(tmp, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: 'something' }));
  assert.equal(inspect(other), 'other');
  fs.writeFileSync(path.join(tmp, 'file'), '');
  assert.equal(inspect(path.join(tmp, 'file')), 'other');
  assert.equal(inspect(ROOT), 'checkout');
});

test('target: the argument, else the git checkout it runs from, else ~/yolo', (t) => {
  const tmp = tmpDir(t);
  const home = path.join(tmp, 'home');
  assert.equal(target({ dir: '~/code/yolo', here: tmp, home }), path.join(home, 'code', 'yolo'));
  assert.equal(target({ dir: '~', here: tmp, home }), home);
  assert.equal(target({ dir: path.join(tmp, 'x'), here: tmp, home }), path.join(tmp, 'x'));
  const cache = path.join(tmp, 'cache');
  checkout(cache);
  assert.equal(target({ here: cache, home }), path.join(home, 'yolo'));
  fs.writeFileSync(path.join(cache, '.git'), 'gitdir: elsewhere\n');
  assert.equal(target({ here: cache, home }), path.join(home, 'yolo'));
  fs.rmSync(path.join(cache, '.git'));
  fs.mkdirSync(path.join(cache, '.git'));
  assert.equal(target({ here: cache, home }), cache);
});

test('target: under npx, the checkout an installed host runs wins over a second clone', (t) => {
  const tmp = tmpDir(t);
  const home = path.join(tmp, 'home');
  const agents = path.join(home, 'Library', 'LaunchAgents');
  fs.mkdirSync(agents, { recursive: true });
  assert.equal(installedRoot(home), null);
  const existing = path.join(tmp, 'code', 'a&b');
  checkout(existing);
  const plist = (dir) => `<plist><dict>\n  <key>WorkingDirectory</key><string>${dir.replace(/&/g, '&amp;')}</string>\n</dict></plist>\n`;
  fs.writeFileSync(path.join(agents, 'yolo.host.plist'), plist(`${existing}/`));
  assert.equal(installedRoot(home), existing);
  assert.equal(target({ here: tmp, home }), existing);
  assert.equal(target({ dir: path.join(tmp, 'x'), here: tmp, home }), path.join(tmp, 'x'));
  fs.writeFileSync(path.join(agents, 'yolo.host.plist'), plist(path.join(tmp, 'gone')));
  assert.equal(target({ here: tmp, home }), path.join(home, 'yolo'));
  fs.writeFileSync(path.join(agents, 'yolo.host.plist'), '<plist/>');
  assert.equal(installedRoot(home), null);
  fs.rmSync(path.join(agents, 'yolo.host.plist'));
  fs.writeFileSync(path.join(agents, `${HOST_LABEL}.plist`), hostPlist(existing));
  assert.equal(installedRoot(home), existing);
});

test('package.json names the bin, with no dependencies; the skill it opens exists', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.bin, { yolo: 'bin/yolo.mjs' });
  for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) assert.equal(pkg[k], undefined, k);
  assert.ok(fs.statSync(path.join(ROOT, 'bin', 'yolo.mjs')).mode & 0o100, 'bin/yolo.mjs is executable');
  assert.match(REPO, /^https:\/\/github\.com\/[\w-]+\/yolo\.git$/);
  const skill = fs.readFileSync(path.join(ROOT, '.claude', 'skills', 'setup', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: setup\n/);
  assert.ok(skill.includes('--probe --json'));
  assert.ok(!skill.includes('—'), 'no em dashes');
});
