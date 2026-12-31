import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEntry, listEntries, listAll, selectEntries, formatList, formatFull, MAX_SLUG, breakingOf, BREAKING } from '../scripts/changelog.mjs';
import { APPS_DIR, appProblems, scopedApps } from '../host/app-check.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHANGELOG_DIR = path.join(REPO_ROOT, 'changelog');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'changelog.mjs');
const temps = [];
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); temps.push(d); return d; };

test('every real changelog entry parses, and there is at least one', { skip: process.env.YOLO_APPS_DIR !== undefined && 'checking apps in their own repo' }, () => {
  const names = fs.readdirSync(CHANGELOG_DIR).filter((f) => f.endsWith('.md') && f !== 'README.md');
  if (names.length === 0 && fs.existsSync(path.join(REPO_ROOT, 'apps', '.gitkeep'))) return;
  assert.ok(names.length > 0, 'changelog/ has no entries');
  for (const name of names) {
    const text = fs.readFileSync(path.join(CHANGELOG_DIR, name), 'utf8');
    assert.doesNotThrow(() => parseEntry(name, text), `${name} failed to parse`);
  }
});

test('every app changelog entry parses', () => {
  const bad = [];
  for (const app of scopedApps(APPS_DIR)) {
    for (const p of appProblems(path.join(APPS_DIR, app), { app })) if (p.check === 'changelog') bad.push(`apps/${app}: ${p.text}`);
  }
  assert.deepEqual(bad, []);
});

test('listAll merges changelog/ and each apps/<name>/changelog/, newest first', () => {
  const root = tempDir('yolo-changelog-all-');
  const put = (rel, date, title) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), `# ${date} — ${title}\n\nBody.\n`);
  };
  put('changelog/2026-01-02-host.md', '2026-01-02', 'Host');
  put('apps/tip/changelog/2026-01-03-tip.md', '2026-01-03', 'Tip');
  put('apps/calc/changelog/2026-01-01-calc.md', '2026-01-01', 'Calc');
  fs.mkdirSync(path.join(root, 'apps', 'bare'));
  const all = listAll(root);
  assert.deepEqual(all.map((e) => e.name), ['apps/tip/changelog/2026-01-03-tip.md', 'changelog/2026-01-02-host.md', 'apps/calc/changelog/2026-01-01-calc.md']);
  assert.deepEqual(all.map((e) => e.app), ['tip', null, 'calc']);
  assert.match(formatList(all), /\(apps\/tip\/changelog\/2026-01-03-tip\.md\)/);
});

test('changelog/README.md exists', () => {
  assert.ok(fs.existsSync(path.join(CHANGELOG_DIR, 'README.md')), 'changelog/README.md is missing');
});

test('parseEntry rejects a name with no slug', () => {
  assert.throws(() => parseEntry('2026-09-15.md', '# 2026-09-15 — title\n\nbody\n'), /2026-09-15\.md/);
});

test('parseEntry rejects uppercase and underscores in the name', () => {
  assert.throws(() => parseEntry('2026-09-15-Foo.md', '# 2026-09-15 — title\n\nbody\n'), /2026-09-15-Foo\.md/);
  assert.throws(() => parseEntry('2026-09-15-foo_bar.md', '# 2026-09-15 — title\n\nbody\n'), /2026-09-15-foo_bar\.md/);
});

test('parseEntry rejects a slug longer than MAX_SLUG', () => {
  const long = `2026-09-15-${'a'.repeat(MAX_SLUG + 1)}.md`;
  assert.throws(() => parseEntry(long, '# 2026-09-15 — title\n\nbody\n'), new RegExp(long));
  const max = `2026-09-15-${'a'.repeat(MAX_SLUG)}.md`;
  assert.doesNotThrow(() => parseEntry(max, '# 2026-09-15 — title\n\nbody\n'));
});

test('parseEntry rejects a body that starts on line 2', () => {
  assert.throws(() => parseEntry('2026-09-15-foo.md', '# 2026-09-15 — title\nline1\nline2\n'), /2026-09-15-foo\.md/);
});

test('parseEntry rejects a heading date that differs from the filename date', () => {
  assert.throws(
    () => parseEntry('2026-09-15-foo.md', '# 2026-09-16 — title\n\nbody\n'),
    /2026-09-15-foo\.md/,
  );
});

test('parseEntry rejects a hyphen separator instead of an em dash', () => {
  assert.throws(
    () => parseEntry('2026-09-15-foo.md', '# 2026-09-15 - title\n\nbody\n'),
    /2026-09-15-foo\.md/,
  );
});

test('parseEntry rejects a second top-level heading', () => {
  assert.throws(
    () => parseEntry('2026-09-15-foo.md', '# 2026-09-15 — title\n\nbody\n\n# another heading\n'),
    /2026-09-15-foo\.md/,
  );
});

test('parseEntry allows a quoted shell comment inside a fence', () => {
  const entry = parseEntry('2026-09-15-foo.md', '# 2026-09-15 — title\n\n```sh\n# a comment\nls\n```\n');
  assert.equal(entry.title, 'title');
});

test('parseEntry rejects an empty body', () => {
  assert.throws(() => parseEntry('2026-09-15-foo.md', '# 2026-09-15 — title\n\n'), /2026-09-15-foo\.md/);
});

test('parseEntry accepts a range heading and returns end', () => {
  const entry = parseEntry('2026-09-15-foo.md', '# 2026-09-15 to 2026-09-17 — title\n\nbody\n');
  assert.equal(entry.date, '2026-09-15');
  assert.equal(entry.end, '2026-09-17');
  assert.equal(entry.title, 'title');
  assert.equal(entry.body, 'body\n');
});

function writeFixtures(dir) {
  fs.writeFileSync(path.join(dir, '2026-09-01-first.md'), '# 2026-09-01 — first thing\n\nFirst body.\n');
  fs.writeFileSync(path.join(dir, '2026-09-02-alpha.md'), '# 2026-09-02 — second thing alpha\n\nAlpha body.\n');
  fs.writeFileSync(path.join(dir, '2026-09-02-beta.md'), '# 2026-09-02 — second thing beta\n\nBeta body.\n');
  fs.writeFileSync(path.join(dir, '2026-09-03-third.md'), '# 2026-09-03 to 2026-09-04 — third thing\n\nThird body.\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# not an entry\n');
}

test('listEntries: newest first, README excluded', () => {
  const dir = tempDir('yolo-changelog-');
  writeFixtures(dir);
  const entries = listEntries(dir);
  assert.equal(entries.length, 4);
  assert.deepEqual(
    entries.map((e) => e.name),
    ['2026-09-03-third.md', '2026-09-02-beta.md', '2026-09-02-alpha.md', '2026-09-01-first.md'],
  );
});

test('selectEntries: since, last, and both together', () => {
  const dir = tempDir('yolo-changelog-');
  writeFixtures(dir);
  const entries = listEntries(dir);

  const sinceOnly = selectEntries(entries, { since: '2026-09-02' });
  assert.deepEqual(sinceOnly.map((e) => e.name), ['2026-09-03-third.md', '2026-09-02-beta.md', '2026-09-02-alpha.md']);

  const lastOnly = selectEntries(entries, { last: 2 });
  assert.deepEqual(lastOnly.map((e) => e.name), ['2026-09-03-third.md', '2026-09-02-beta.md']);

  const both = selectEntries(entries, { since: '2026-09-02', last: 2 });
  assert.deepEqual(both.map((e) => e.name), ['2026-09-03-third.md', '2026-09-02-beta.md']);
});

test('formatList and formatFull produce the expected strings', () => {
  const dir = tempDir('yolo-changelog-');
  writeFixtures(dir);
  const entries = selectEntries(listEntries(dir), { last: 2 });

  assert.equal(
    formatList(entries),
    '2026-09-03 to 2026-09-04  third thing  (2026-09-03-third.md)\n' +
      '2026-09-02  second thing beta  (2026-09-02-beta.md)',
  );

  assert.equal(
    formatFull(entries),
    '# 2026-09-03 to 2026-09-04 — third thing\n\nThird body.\n' +
      '\n' +
      '# 2026-09-02 — second thing beta\n\nBeta body.\n',
  );
});

test('CLI: no flag prints one line per entry and exits 0', () => {
  const dir = tempDir('yolo-changelog-');
  writeFixtures(dir);
  const r = spawnSync(process.execPath, [SCRIPT, '--dir', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    '2026-09-03 to 2026-09-04  third thing  (2026-09-03-third.md)\n' +
      '2026-09-02  second thing beta  (2026-09-02-beta.md)\n' +
      '2026-09-02  second thing alpha  (2026-09-02-alpha.md)\n' +
      '2026-09-01  first thing  (2026-09-01-first.md)\n',
  );
});

test('CLI: --full --last 1 prints the newest entry in full', () => {
  const dir = tempDir('yolo-changelog-');
  writeFixtures(dir);
  const r = spawnSync(process.execPath, [SCRIPT, '--full', '--last', '1', '--dir', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '# 2026-09-03 to 2026-09-04 — third thing\n\nThird body.\n');
});

test('CLI: a bad or missing flag value exits 1 with a stderr message', () => {
  const dir = tempDir('yolo-changelog-');
  writeFixtures(dir);
  const cases = [
    ['--last', '0', '--dir', dir],
    ['--since', '2026-9-1', '--dir', dir],
    ['--nope', '--dir', dir],
    ['--dir', dir, '--since'],
    ['--dir', dir, '--last'],
    ['--dir'],
  ];
  for (const argv of cases) {
    const r = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8' });
    assert.equal(r.status, 1, argv.join(' '));
    assert.ok(r.stderr.length > 0, argv.join(' '));
  }
});

test('breakingOf: the section under "## Breaking", and near misses refused', () => {
  const n = '2026-01-01-x.md';
  const entry = (rest) => `# 2026-01-01 — X\n\nBody.\n${rest}`;
  assert.equal(BREAKING, '## Breaking');
  assert.equal(breakingOf(n, entry('')), null);
  assert.equal(parseEntry(n, entry('')).breaking, null);
  assert.equal(parseEntry(n, entry('\n## Breaking\n\nApps that call photos stop.\n\nFix: ask for it.\n\n## Tests\n\nNot this.\n')).breaking, 'Apps that call photos stop.\n\nFix: ask for it.');
  assert.equal(breakingOf(n, entry('\n## Breaking\n\nTo the end.\n')), 'To the end.');
  assert.equal(breakingOf(n, entry('\n## Breaking\n\n### Who\n\nOwners.\n')), '### Who\n\nOwners.');
  assert.equal(breakingOf(n, entry('\nBreaking nothing.\n\n```\n## Breaking\n```\n')), null);
  for (const bad of ['## Breaking changes', '## breaking', '##Breaking', '## Breaking:', '## BREAKING']) {
    assert.throws(() => parseEntry(n, entry(`\n${bad}\n\nText.\n`)), /the heading is spelled "## Breaking" and nothing else/, bad);
  }
  assert.throws(() => breakingOf(n, entry('\n## Breaking\n\n## Tests\n\nx\n')), /empty "## Breaking" section/);
  assert.throws(() => breakingOf(n, entry('\n## Breaking\n\na\n\n## Breaking\n\nb\n')), /second "## Breaking" heading/);
});
