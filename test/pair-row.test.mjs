import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { STEPS } from '../host/setup.mjs';

const read = (...p) => fs.readFileSync(path.join(import.meta.dirname, '..', ...p), 'utf8');

test('Pair this phone: the Settings row calls a bridge method only the launcher gets', () => {
  const html = read('host', 'launcher', 'index.html');
  assert.match(html, /<div id="pairrows" class="rows" hidden><button id="pair" type="button"><span>Pair this phone<\/span><span class="v"><\/span><\/button><\/div>/);
  const js = read('host', 'launcher', 'launcher.js');
  for (const call of ["native('shell.pair')", "native('shell.status')", 'if (!v.row) return v;']) assert.ok(js.includes(call), call);
  assert.ok(read('host', 'launcher', 'model.js').includes("typeof status.paired === 'boolean'"));
  const bridge = read('Shell', 'Shell', 'bridges', 'ShellBridge.swift');
  assert.ok(bridge.includes('r["shell.pair"]'));
  assert.ok(bridge.includes('"paired": DeviceToken.get(Settings.serverURL) != nil'));
  assert.match(read('Shell', 'Shell', 'BridgeDispatcher.swift'), /method == "shell\.pair", !launcher/);
  assert.ok(read('Shell', 'Shell', 'ShellViewController.swift').includes('func askToPairFromLauncher() -> Bool'));
  const bridges = read('docs/BRIDGES.md');
  assert.ok(bridges.includes('| `shell.pair` |'));
  assert.match(bridges, /\| `shell\.status` \| \| `\{ server, lastSync, files, pending, paired, needsPair, asksPerApp \}`/);
});

test('the setup skill has a row for every step, pairing last', () => {
  const skill = read('.claude', 'skills', 'setup', 'SKILL.md');
  for (const s of STEPS) assert.ok(skill.includes(`| \`${s}\` |`), `no row for ${s}`);
  assert.equal(STEPS.at(-1), 'pair');
  assert.ok(skill.includes('npm run setup -- --pair'));
  assert.ok(skill.indexOf('| `sync` |') < skill.indexOf('| `pair` |'));
});

test('the host-down screen names a command that works with either agent', () => {
  const page = read('Shell', 'Shell', 'firstrun.html');
  assert.ok(page.includes('Run `node bin/yolo.mjs`'));
  assert.ok(!/claude \/setup/.test(page), 'the screen still sends a Codex owner to claude /setup');
});
