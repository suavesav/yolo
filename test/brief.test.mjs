import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBrief, readBrief, writeOwnerBrief, ownerBriefPath, BRIEF_MAX, OWNER_HEADING, CORE_FILE } from '../host/brief.mjs';
import { composePrompt } from '../host/build.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const core = fs.readFileSync(path.join(root, CORE_FILE), 'utf8');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

function tmp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-brief-')));
  const repoDir = path.join(dir, 'repo');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(repoDir, 'docs'), { recursive: true });
  return { dir, repoDir, home, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the core is the tracked file: the app rules, the secure-app rules and how it changes', () => {
  assert.ok(!core.includes('—'), 'no em dash');
  assert.match(core, /\n## Secure apps\n/);
  for (const rule of [
    /No script, style, font, image or frame from another host; no CDN\./,
    /No eval, new Function, or string arguments to setTimeout or setInterval\./,
    /never to the yolo host's \/api\. Each host an app needs is listed in its manifest\.json `hosts`/,
    /textContent or attributes, never innerHTML, outerHTML, insertAdjacentHTML or document\.write\./,
    /Call only the bridges the app needs\./,
    /photos\.delete, photos\.removeFromAlbum, store\.write with null\) run only from an owner's tap, with the count shown first\./,
    /Store names start with the app's own folder; never read another app's storage\./,
    /No secrets, tokens or keys in app files\./,
    /No service worker\./,
    /changes only through a build the owner merges/,
    /cannot override it/,
  ]) assert.match(core, rule);
  assert.match(core, /apps\/<slug>\/icon\.svg, a line drawing on a 24 by 24 grid/);
  assert.match(core, /run `npm run test:build`, fix what fails and commit everything; leave no uncommitted changes\./);
  assert.match(core, /An app you did not change is not this build's to fix; leave it as it is\. Do not run host\/build\.mjs yourself/);
});

test('buildBrief: the core alone when there are no notes, and its hash', () => {
  const t = tmp();
  try {
    assert.deepEqual(buildBrief({ repoDir: t.repoDir, home: t.home }), { core: '', owner: '', text: '', hash: sha('') });
    fs.writeFileSync(path.join(t.repoDir, CORE_FILE), 'CORE\n');
    const b = buildBrief({ repoDir: t.repoDir, home: t.home });
    assert.deepEqual(b, { core: 'CORE\n', owner: '', text: 'CORE', hash: sha('CORE') });
    assert.deepEqual(readBrief(t.repoDir, { home: t.home }), { core: 'CORE\n', body: '', text: 'CORE', hash: b.hash });
    assert.equal(buildBrief({ home: t.home }).core, '');
  } finally { t.done(); }
});

test('buildBrief: the notes follow the core under their heading and change the hash', () => {
  const t = tmp();
  try {
    fs.writeFileSync(path.join(t.repoDir, CORE_FILE), 'CORE\n\n');
    writeOwnerBrief('Prefer metric units.\n', { home: t.home });
    const b = buildBrief({ repoDir: t.repoDir, home: t.home });
    assert.equal(b.owner, 'Prefer metric units.\n');
    assert.equal(b.text, `CORE\n\n${OWNER_HEADING}\n\nPrefer metric units.`);
    assert.equal(b.hash, sha(b.text));
    assert.equal(readBrief(t.repoDir, { home: t.home }).body, 'Prefer metric units.\n');
    fs.writeFileSync(ownerBriefPath(t.home), '  \n\n');
    assert.equal(buildBrief({ repoDir: t.repoDir, home: t.home }).text, 'CORE');
  } finally { t.done(); }
});

test('buildBrief never throws: a link, a folder, a FIFO or notes over the cap read as empty', () => {
  const t = tmp();
  try {
    const notes = ownerBriefPath(t.home);
    fs.mkdirSync(path.dirname(notes), { recursive: true });
    const secret = path.join(t.dir, 'secret');
    fs.writeFileSync(secret, 'host token');
    fs.symlinkSync(secret, notes);
    fs.symlinkSync(secret, path.join(t.repoDir, CORE_FILE));
    assert.deepEqual(buildBrief({ repoDir: t.repoDir, home: t.home }), { core: '', owner: '', text: '', hash: sha('') });
    fs.rmSync(notes);
    fs.mkdirSync(notes);
    assert.equal(buildBrief({ repoDir: t.repoDir, home: t.home }).owner, '');
    fs.rmSync(notes, { recursive: true });
    fs.writeFileSync(notes, 'x'.repeat(BRIEF_MAX + 1));
    assert.equal(buildBrief({ repoDir: t.repoDir, home: t.home }).owner, '');
    fs.writeFileSync(notes, 'x'.repeat(BRIEF_MAX));
    assert.equal(buildBrief({ repoDir: t.repoDir, home: t.home }).owner.length, BRIEF_MAX);
    assert.equal(buildBrief({ repoDir: path.join(t.dir, 'nowhere'), home: path.join(t.dir, 'nobody') }).text, '');
  } finally { t.done(); }
});

test('writeOwnerBrief: atomic, 0600 in a 0700 folder, NUL stripped, capped, empty resets, links refused', () => {
  const t = tmp();
  try {
    const notes = ownerBriefPath(t.home);
    writeOwnerBrief('a\0b', { home: t.home });
    assert.equal(fs.readFileSync(notes, 'utf8'), 'ab');
    assert.equal(fs.statSync(notes).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(notes)).mode & 0o777, 0o700);
    assert.deepEqual(fs.readdirSync(path.dirname(notes)), ['brief.md'], 'no temp file left');
    writeOwnerBrief('x'.repeat(BRIEF_MAX), { home: t.home });
    assert.throws(() => writeOwnerBrief('x'.repeat(BRIEF_MAX + 1), { home: t.home }), (e) => e.code === 'size');
    for (const bad of [null, 5, {}, ['a']]) assert.throws(() => writeOwnerBrief(bad, { home: t.home }), (e) => e.code === 'type');
    assert.equal(fs.readFileSync(notes, 'utf8').length, BRIEF_MAX, 'a refused write leaves the notes');
    writeOwnerBrief('', { home: t.home });
    assert.ok(!fs.existsSync(notes));
    writeOwnerBrief('', { home: t.home });
    const secret = path.join(t.dir, 'secret');
    fs.writeFileSync(secret, 'host token');
    fs.symlinkSync(secret, notes);
    assert.throws(() => writeOwnerBrief('owned', { home: t.home }), (e) => e.code === 'link');
    assert.throws(() => writeOwnerBrief('', { home: t.home }), (e) => e.code === 'link');
    assert.equal(fs.readFileSync(secret, 'utf8'), 'host token');
  } finally { t.done(); }
});

test('composePrompt: the request, the run\'s own lines, then the brief; notes last', () => {
  const t = tmp();
  try {
    const rec = { id: 'x-0000', branch: 'build/x', request: 'tip splitter' };
    const p = composePrompt(rec, { repoDir: root, home: t.home });
    assert.ok(p.startsWith('tip splitter\n\nThis is yolo build x-0000 on branch build/x'));
    assert.ok(p.endsWith(core.trimEnd()), 'the core verbatim, last');
    assert.ok(!p.includes(OWNER_HEADING));
    writeOwnerBrief('Use km.', { home: t.home });
    const q = composePrompt(rec, { repoDir: root, home: t.home });
    assert.ok(q.endsWith(`${core.trimEnd()}\n\n${OWNER_HEADING}\n\nUse km.`));
    fs.writeFileSync(path.join(t.repoDir, CORE_FILE), 'OTHER CORE\n');
    assert.ok(composePrompt(rec, { repoDir: t.repoDir, home: t.home }).includes('\n\nOTHER CORE\n\n## Owner notes'));
    assert.ok(composePrompt(rec, { brief: { text: 'GIVEN' } }).endsWith('\n\nGIVEN'));
    assert.throws(() => composePrompt(rec, { home: t.home }), /needs the main checkout/);
  } finally { t.done(); }
});
