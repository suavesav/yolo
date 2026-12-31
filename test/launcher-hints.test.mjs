import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { nextHint, HINTS } from '../host/launcher/model.js';

const LAUNCHER = path.join(import.meta.dirname, '..', 'host', 'launcher');
const APPS = [{ dir: 'tuner', name: 'Tuner' }];
const rec = (state) => ({ id: state, slug: state, state });

test('nextHint: the empty grid, a build in flight, then the gestures', () => {
  assert.equal(nextHint({}), 'plus');
  assert.equal(nextHint({ seen: ['plus'] }), null);
  assert.equal(nextHint({ history: [rec('building')] }), 'build');
  assert.equal(nextHint({ history: [rec('pending')] }), null);
  assert.equal(nextHint({ history: [rec('merged')] }), 'plus');
  assert.equal(nextHint({ seen: ['build'], history: [rec('requested')] }), null);
  assert.equal(nextHint({ apps: APPS }), 'around');
  assert.equal(nextHint({ apps: APPS, shell: false }), null);
  assert.equal(nextHint({ shell: false }), 'plus');
  assert.equal(nextHint({ apps: APPS, history: [rec('building')] }), 'build');
  assert.equal(nextHint({ apps: APPS, seen: ['build'], history: [rec('building')] }), 'around');
  assert.equal(nextHint({ apps: APPS, seen: ['plus', 'build', 'ready', 'around'], history: [rec('building')] }), null);
});

test('nextHint: nothing over wiggle mode or the home composer', () => {
  assert.equal(nextHint({ edit: true }), null);
  assert.equal(nextHint({ composing: true }), null);
  assert.equal(nextHint({ apps: APPS, edit: true }), null);
});

test('nextHint: the log shows only the ready hint, with the actions up', () => {
  assert.equal(nextHint({ page: 'log' }), null);
  assert.equal(nextHint({ page: 'log', apps: APPS, history: [rec('building')] }), null);
  assert.equal(nextHint({ page: 'log', acts: true }), 'ready');
  assert.equal(nextHint({ page: 'log', acts: true, composing: true }), 'ready');
  assert.equal(nextHint({ page: 'log', acts: true, seen: ['ready'] }), null);
  assert.equal(nextHint({ page: 'home', acts: true, seen: ['plus'] }), null);
});

test('the copy has no em dashes and the page has the hint elements', () => {
  for (const text of Object.values(HINTS)) assert.ok(text && !text.includes('—'), text);
  assert.deepEqual(Object.keys(HINTS), ['plus', 'build', 'ready', 'around']);
  const html = fs.readFileSync(path.join(LAUNCHER, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(LAUNCHER, 'launcher.js'), 'utf8');
  assert.ok(html.includes('id="hint"') && html.includes('id="around"'));
  assert.ok(!html.includes('—'));
  for (const name of ['nextHint(', 'HINTS[', "prefGet('hints')", "native('shell.welcome')"]) assert.ok(js.includes(name), name);
  for (const name of ["say('/api/queue', { text, ...app, agent, model, effort, ask, ...level, ...attach })", "say('/api/queue', { text, ...app, build: a.id, ...pickFor(a.id, pick), ...attach })", "say('/api/build', { request: text, agent, model, effort, ask, ...level, ...attach })", '/continue`, { text, ...pickFor(a.id, pick), ...attach })', 'queuedNode(', "'/api/queue'", '/remove`', '/stop`', '/stream`']) assert.ok(js.includes(name), name);
  assert.deepEqual(js.match(/.*\$\('text'\)\.disabled.*|.*\bt\.disabled.*/g).map((l) => l.trim()), ["$('text').disabled = !!away;"], 'a run does not turn the text box off');
  assert.ok(!js.includes('—'));
});

test('the composer has the attach button, the file input and the thumbnail row', () => {
  const html = fs.readFileSync(path.join(LAUNCHER, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(LAUNCHER, 'launcher.js'), 'utf8');
  for (const name of ['<button id="cattach" type="button" class="chip" aria-label="Attach">', '<input id="cfile" type="file" accept="image/*" multiple', '<div id="cthumbs" hidden></div>', '<script type="application/json" id="data">{{DATA}}</script>']) assert.ok(html.includes(name), name);
  assert.ok(html.indexOf('id="cattach"') < html.indexOf('id="cmodel"'));
  assert.ok(html.indexOf('id="cthumbs"') < html.indexOf('id="text"'));
  for (const name of ["postRaw('/api/attach', f, f.type)", "native('shell.attachScreen')", '`/api/attach/${encodeURIComponent(id)}`', "'Not a supported image'", '`${ATTACH_MAX} attachments at most`',
    "label: 'Photo'", "label: 'This screen'", "setAttribute('aria-label', 'Remove')", 'URL.revokeObjectURL(', 'withPhotos(', "Array.isArray(data.agents) && data.agents.length"]) assert.ok(js.includes(name), name);
  assert.ok(!js.includes('innerHTML'));
});
