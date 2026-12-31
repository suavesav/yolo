import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const skill = fs.readFileSync(new URL('../.claude/skills/setup/SKILL.md', import.meta.url), 'utf8');
const build = fs.readFileSync(new URL('../host/build.mjs', import.meta.url), 'utf8');

test('the skill watches the first build with a form that shows closed builds', () => {
  assert.match(skill, /node host\/build\.mjs list --all/);
  for (const state of ['merged', 'failed', 'dropped']) assert.match(skill, new RegExp('`' + state + '`'));
  assert.match(build, /a === '--all'/);
});

test('the skill updates with npm run update and leaves a refusal to the owner', () => {
  const at = skill.indexOf('## Updating');
  assert.ok(at > 0);
  const section = skill.slice(at, skill.indexOf('## Copy'));
  assert.match(section, /`npm run update`/);
  for (const line of ['up to date at', 'updated from', 'not updated:', 'install owed']) assert.ok(section.includes(line), line);
  assert.match(section, /do not run `git pull`, `git rebase` or `git reset`/);
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.update, 'node host/update.mjs');
});

test('the skill names read-only commands for a step its note does not explain', () => {
  const at = skill.indexOf('## When the note is not enough');
  assert.ok(at > 0);
  const section = skill.slice(at, skill.indexOf('## The first install'));
  for (const cmd of ['npm run setup -- --check', 'tailscale status', 'xcodebuild -version', 'security find-identity -v -p codesigning', 'xcrun devicectl list devices']) {
    assert.ok(section.includes('`' + cmd + '`'), cmd);
  }
  assert.match(section, /only after the owner says yes/);
  assert.match(skill, /plus the read-only ones under\s+"When the note is not enough"/);
});
