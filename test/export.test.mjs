import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { exportList, appsOf, exportTo, listTracked, checkPaths, checkTarget, KEEP_FILE, UPDATING_FILE, parseUpdating, updatingText, lastExport, resolveSince, breakingSince, leakContext, leakKinds, leaks, committedUpdating, privateValues, fileLeaks, uncheckedKinds } from '../scripts/export.mjs';
import { REPO_CODE } from '../host/fence.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmps = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-export-')); tmps.push(d); return d; };
const initRepo = (dir) => execFileSync('git', ['init', '-q', `--separate-git-dir=${path.join(tmp(), 'gitdir')}`, dir]);

const FILES = [
  '.gitignore', 'README.md', 'CLAUDE.md', 'LICENSE', 'package.json',
  'apps/tip/index.html', 'apps/tip/manifest.json', 'apps/tip-calc/index.html',
  'host/serve.mjs', 'scripts/export.mjs',
  'test/host.test.mjs', 'test/tip.test.mjs', 'test/tip-calc.test.mjs', 'test/tip-calc-ui.test.mjs', 'test/tipping.test.mjs', 'test/fixtures/fake-dom.mjs',
  'changelog/README.md', 'changelog/2026-10-19-x.md',
  'docs/BUILDER.md',
  'Shell/Shell/Settings.swift', 'Shell/UITests/ShellUITests.swift', 'scripts/shell-ui.mjs', 'scripts/shell-ui.test.mjs',
  'private/tool.mjs', 'private/tool.test.mjs',
];

test('appsOf: the app folders', () => {
  assert.deepEqual(appsOf(FILES), ['tip', 'tip-calc']);
});

test('exportList: no apps, no app tests, no changelog entries, no shell UI tests; the rest and the keep file', () => {
  const out = exportList(FILES);
  assert.deepEqual(out, [
    '.gitignore', 'CLAUDE.md', 'LICENSE', 'README.md', 'Shell/Shell/Settings.swift', KEEP_FILE,
    'changelog/README.md', 'docs/BUILDER.md', 'host/serve.mjs', 'package.json', 'scripts/export.mjs',
    'test/fixtures/fake-dom.mjs', 'test/host.test.mjs', 'test/tipping.test.mjs',
  ]);
});

test('this checkout: every app and its tests stay out, the framework goes', (t) => {
  const files = listTracked(root);
  if (!files.length) return t.skip('nothing tracked here yet');
  const out = exportList(files);
  assert.ok(!out.some((f) => f.startsWith('apps/') && f !== KEEP_FILE));
  assert.ok(!out.some((f) => f.startsWith('changelog/') && f !== 'changelog/README.md'));
  for (const f of ['host/serve.mjs', 'host/build.mjs', 'scripts/gen-xcodeproj.mjs', 'Shell/Shell/Settings.swift', 'test/host.test.mjs', 'LICENSE', 'yolo.config.example.json', 'docs/BUILD-BRIEF.md']) {
    assert.ok(out.includes(f), f);
  }
  assert.ok(!out.some((f) => f.startsWith('Shell/UITests/') || f.startsWith('scripts/shell-ui')), 'the shell UI tests go public');
  assert.ok(!out.some((f) => f.startsWith('private/')), 'private/ goes public');
  const hidden = [...new Set(files.filter((f) => f.startsWith('private/')).map((f) => path.basename(f).replace(/(\.test)?\.[a-z]+$/, '')))];
  for (const f of hidden.length ? out : []) {
    if (f === KEEP_FILE || f === UPDATING_FILE || /\.(png|jpg|icns)$/.test(f)) continue;
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    for (const name of hidden) assert.ok(!text.includes(name), `${f} names private/${name}`);
  }
  for (const f of ['package.json', 'README.md']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /shell-ui|test:ui|UITests/, f);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.test, 'node --test "test/*.test.mjs" "apps/*/test/*.test.mjs"');
  for (const app of appsOf(files)) {
    assert.ok(!out.some((f) => f.startsWith(`test/${app}.`) || f.startsWith(`test/${app}-`)), app);
  }
});

test('exportTo: writes the list, removes what the target tracks and the export dropped, leaves .git and untracked files', () => {
  const src = tmp();
  for (const f of ['README.md', 'apps/tip/index.html', 'test/tip.test.mjs', 'host/serve.mjs']) {
    fs.mkdirSync(path.join(src, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(src, f), f);
  }
  const dst = tmp();
  initRepo(dst);
  for (const f of ['README.md', 'old.mjs']) fs.writeFileSync(path.join(dst, f), 'old');
  execFileSync('git', ['-C', dst, 'add', '-A']);
  execFileSync('git', ['-C', dst, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x']);
  fs.writeFileSync(path.join(dst, 'notes.txt'), 'mine');
  const files = ['README.md', 'apps/tip/index.html', 'test/tip.test.mjs', 'host/serve.mjs'];
  const dry = exportTo(dst, { root: src, files, dryRun: true });
  assert.deepEqual(dry.written, ['README.md', UPDATING_FILE, KEEP_FILE, 'host/serve.mjs']);
  assert.deepEqual(exportTo(dst, { root: src, files: [...files, UPDATING_FILE], dryRun: true }).written, dry.written);
  assert.deepEqual(dry.removed, ['old.mjs']);
  assert.equal(fs.readFileSync(path.join(dst, 'README.md'), 'utf8'), 'old', 'dry run writes nothing');
  const r = exportTo(dst, { root: src, files });
  assert.deepEqual(r.apps, ['tip']);
  assert.equal(fs.readFileSync(path.join(dst, 'README.md'), 'utf8'), 'README.md');
  assert.equal(fs.readFileSync(path.join(dst, 'host/serve.mjs'), 'utf8'), 'host/serve.mjs');
  assert.equal(fs.readFileSync(path.join(dst, KEEP_FILE), 'utf8'), '');
  assert.match(fs.readFileSync(path.join(dst, UPDATING_FILE), 'utf8'), /^# Updating\n/);
  assert.deepEqual(parseUpdating(fs.readFileSync(path.join(dst, UPDATING_FILE), 'utf8')), []);
  assert.ok(!fs.existsSync(path.join(dst, 'old.mjs')));
  assert.ok(!fs.existsSync(path.join(dst, 'apps/tip')));
  assert.ok(fs.existsSync(path.join(dst, 'notes.txt')));
  assert.ok(fs.existsSync(path.join(dst, '.git')));
});

test('exportTo refuses a missing target, a non-repo, this checkout, its parents, home and the disk root', () => {
  const files = ['README.md'];
  assert.throws(() => exportTo(path.join(tmp(), 'nope'), { root, files }), /not a directory/);
  assert.throws(() => exportTo(tmp(), { root, files }), /not a git checkout/);
  assert.throws(() => exportTo(root, { root, files }), /separate checkout/);
  assert.throws(() => exportTo(path.join(root, 'build'), { root, files }), /separate checkout/);
  assert.throws(() => exportTo(path.dirname(root), { root, files }), /contains this checkout/);
  assert.throws(() => exportTo('/', { root, files }), /contains this checkout/);
  const home = tmp();
  assert.throws(() => exportTo(home, { root, files, home }), /home directory/);
  assert.throws(() => exportTo(path.dirname(root), { root, files, dryRun: true }), /contains this checkout/);
  checkTarget(path.join(tmp(), 'later'), { root, dryRun: true });
});

test('checkPaths: a symlink or a file in the way stops the export before any write', () => {
  const dst = tmp();
  fs.mkdirSync(path.join(dst, 'docs'));
  checkPaths(dst, ['docs/BUILDER.md', 'README.md']);
  fs.writeFileSync(path.join(dst, 'host'), 'a file');
  assert.throws(() => checkPaths(dst, ['host/serve.mjs']), /file where the export needs a folder/);
  fs.mkdirSync(path.join(dst, 'README.md'));
  assert.throws(() => checkPaths(dst, ['README.md']), /folder where the export writes a file/);
  const outside = tmp();
  fs.symlinkSync(outside, path.join(dst, 'scripts'));
  assert.throws(() => checkPaths(dst, ['scripts/export.mjs']), /symlink/);
  assert.deepEqual(fs.readdirSync(outside), []);
  const src = tmp();
  fs.mkdirSync(path.join(src, 'scripts'));
  fs.writeFileSync(path.join(src, 'scripts/export.mjs'), 'x');
  fs.writeFileSync(path.join(src, 'LICENSE'), 'x');
  initRepo(dst);
  assert.throws(() => exportTo(dst, { root: src, files: ['scripts/export.mjs', 'LICENSE'] }), /symlink/);
  assert.ok(!fs.existsSync(path.join(dst, 'LICENSE')));
});

test('updatingText: this export on top under the section\'s own first line; no notes leaves the file alone, its own section included', () => {
  const one = updatingText({ sha: 'aaaaaaa', date: '2026-12-10', notes: [{ text: 'Apps must declare their bridges\n\nAn app that calls photos without declaring it gets nothing.\n\nFix: ask for "Bring <app> up to the current app rules".' }] });
  assert.match(one, /^# Updating\n\n[\s\S]*\n## Export aaaaaaa, 2026-12-10\n\n### Apps must declare their bridges\n\nAn app that calls photos/);
  assert.deepEqual(parseUpdating(one).map((s) => s.sha), ['aaaaaaa']);
  const two = updatingText({ existing: one, sha: 'bbbbbbb', date: '2026-12-11', notes: [{ text: 'A\n\na' }, { text: '### B' }] });
  assert.deepEqual(parseUpdating(two).map((s) => [s.sha, s.heading]), [['bbbbbbb', '## Export bbbbbbb, 2026-12-11'], ['aaaaaaa', '## Export aaaaaaa, 2026-12-10']]);
  assert.equal(parseUpdating(two)[0].body, '### A\n\na\n\n### B');
  assert.equal(updatingText({ existing: two, sha: 'ccccccc', date: '2026-12-12', notes: [] }), two);
  assert.equal(updatingText({ existing: two, sha: 'bbbbbbb', date: '2026-12-11', notes: [] }), two);
  assert.equal(parseUpdating(updatingText({ existing: two, sha: 'bbbbbbb', date: '2026-12-11', notes: [] })).length, 2);
  const again = updatingText({ existing: two, sha: 'bbbbbbb', date: '2026-12-11', notes: [{ text: 'A\n\na2' }] });
  assert.deepEqual(parseUpdating(again).map((s) => [s.sha, s.body]), [['bbbbbbb', '### A\n\na2'], ['aaaaaaa', parseUpdating(one)[0].body]]);
  assert.match(updatingText({ sha: 'x', date: 'y', notes: [] }), /^# Updating\n/);
});

test('breakingSince: the sections of entries added, completed or renamed since the last export, and none that went out before', () => {
  const src = tmp();
  const g = (...a) => execFileSync('git', ['-C', src, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${path.join(tmp(), 'gitdir')}`, src]);
  const put = (name, body) => { fs.mkdirSync(path.join(src, 'changelog'), { recursive: true }); fs.writeFileSync(path.join(src, 'changelog', name), body); g('add', '-A'); g('commit', '-q', '-m', name); };
  put('2026-01-01-first.md', '# 2026-01-01 — First\n\nBody.\n');
  put('2026-01-02-old-break.md', '# 2026-01-02 — Old break\n\nBody.\n\n## Breaking\n\nWent out already.\n');
  put('2026-01-02-renamed.md', '# 2026-01-02 — Renamed\n\nA body long enough for git to see the rename as one.\nSecond line.\nThird line.\n\n## Breaking\n\nAlso went out already.\n');
  put('2026-01-02-fenced.md', '# 2026-01-02 — Fenced\n\nBody.\n\n```\n## Breaking\n```\n');
  const prev = g('rev-parse', 'HEAD');
  put('2026-01-03-plain.md', '# 2026-01-03 — Plain\n\nBody.\n');
  put('2026-01-04-grants.md', '# 2026-01-04 — Private title\n\nBody.\n\n## Breaking\n\nBridges must be declared\n\nFix: ask.\n\n## After\n\nNot part of it.\n');
  put('2026-01-01-first.md', '# 2026-01-01 — First\n\nBody.\n\n## Breaking\n\nAdded later.\n');
  put('2026-01-02-old-break.md', '# 2026-01-02 — Old break\n\nBody, edited.\n\n## Breaking\n\nWent out already.\n');
  g('mv', 'changelog/2026-01-02-renamed.md', 'changelog/2026-01-02-renamed-again.md');
  g('commit', '-q', '-m', 'rename');
  put('2026-01-02-fenced.md', '# 2026-01-02 — Fenced\n\nBody.\n\n## Breaking\n\nReal now.\n');
  assert.deepEqual(breakingSince(prev, src), [
    { name: 'changelog/2026-01-01-first.md', text: 'Added later.' },
    { name: 'changelog/2026-01-02-fenced.md', text: 'Real now.' },
    { name: 'changelog/2026-01-04-grants.md', text: 'Bridges must be declared\n\nFix: ask.' },
  ]);
  assert.deepEqual(breakingSince(null, src), []);
  assert.deepEqual(breakingSince(g('rev-parse', 'HEAD'), src), []);

  const dst = tmp();
  initRepo(dst);
  const d = (...a) => execFileSync('git', ['-C', dst, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
  assert.throws(() => lastExport(dst, src), /has no "Export from yolo at <sha>" commit.*--since <sha>, or --no-notes/);
  d('commit', '-q', '--allow-empty', '-m', 'Initial commit');
  assert.throws(() => lastExport(dst, src), /--since <sha>, or --no-notes/);
  d('commit', '-q', '--allow-empty', '-m', `Export from yolo at ${prev.slice(0, 7)}`);
  assert.equal(lastExport(dst, src), prev);
  d('commit', '-q', '--allow-empty', '-m', 'Fix a typo in the README');
  assert.equal(lastExport(dst, src), prev, 'under a commit made by hand');
  d('commit', '-q', '--allow-empty', '-m', 'Export from yolo at 0000000');
  assert.throws(() => lastExport(dst, src), /newest export names 0000000, which this checkout cannot resolve to one commit/);
  assert.equal(resolveSince(prev.slice(0, 10), src), prev);
  assert.throws(() => resolveSince('nope', src), /--since nope, which this checkout cannot resolve/);
});

test('leaks: each kind of private thing is found by kind and line, and ordinary text is not', () => {
  const ctx = { home: '/Users/somebody', user: 'somebody', config: ['http://mac-1234.tail0abc.ts.net:4790/', 'mac-1234.tail0abc.ts.net', 'mac-1234', 'tail0abc', 'N9X8Y7Z6W5', 'yolo.example.bundle', 'yolo.example'], privateNames: ['hidden-tool'], apps: ['countdowns', 'photo-sorter', 'tuner'] };
  const clean = 'Apps must declare their bridges\n\nAn app that calls photos, shell or store without listing it in manifest.json "bridges" gets nothing from the shell for that area. Run `npm run check-apps`; see https://github.com/suavesav/yolo for the README, or http://localhost:4790/ and http://127.0.0.1:4790/api/deploy on the Mac.\n\nFix: in the launcher, ask for "Bring <app> up to the current app rules" once per app. Export aaaaaaa is this one. A page at /home/index.html is not a person, and yolo-ui is not a session.';
  assert.deepEqual(leaks(clean, ctx, { sha: 'aaaaaaa' }), []);
  const dirty = {
    'a home path': ['See /Users/somebody/yolo for it.', 'It is under /home/somebody.', 'In /home/some-one/x too.'],
    'a user name': ['Ask somebody about it.'],
    'a tailnet host': ['The host is at box.tailnet-1.ts.net.'],
    'a value from yolo.config.json': ['The bundle is yolo.example.bundle today.', 'On mac-1234 it fails.', 'The tailnet tail0abc has it.', 'Ids under yolo.example move.'],
    'an ip address': ['Reach it at 100.101.102.103.'],
    'a bundle id or launchd label': ['The old com.someone.yolo-host job.'],
    'a file only this repo has': ['The hidden-tool does it.', 'see private/tool.mjs', 'see changelog/2026-01-01-x.md'],
    'the name of an app in apps/': ['For example countdowns stops.', 'The photo sorter stops.', 'So does photo_sorter.', 'All tuners stop.'],
    'a session name': ['Found by yolo-85 in review.', 'And solo-40.', 'And yolo-b1.', 'And yolo-abc123.'],
    'a commit sha': ['Since 9ee7ad7 this holds.'],
    "a url that is not the public repo's": ['Read https://solo.example.org/x for more.', 'solo://artifact?session=1'],
    'a team id': ['Signed by N9X8Y7Z6W5.'],
  };
  for (const [kind, sentences] of Object.entries(dirty)) {
    for (const sentence of sentences) {
      const found = leaks(`Heading\n\n${sentence}`, ctx, { sha: 'aaaaaaa' });
      assert.ok(found.some((l) => l.kind === kind && l.line === 3), `${kind}: ${sentence} -> ${JSON.stringify(found)}`);
    }
  }
  assert.deepEqual(leakKinds('one\nper yolo-85\nand yolo-85 again\nsee private/x', ctx), ['a session name', 'a file only this repo has']);
  assert.deepEqual(leaks('one\nper yolo-85\nand yolo-85 again', ctx), [{ kind: 'a session name', line: 2 }, { kind: 'a session name', line: 3 }]);
  assert.deepEqual(leaks('A decade of feedback, 1234567 times, added in 2026, at 127.0.0.1.', ctx), []);
  const own = leakContext(root);
  assert.ok(Array.isArray(own.apps) && Array.isArray(own.privateNames) && own.home.length > 1);
  const cfg = tmp();
  fs.writeFileSync(path.join(cfg, 'yolo.config.json'), JSON.stringify({ server: 'http://mac-1234.tail0abc.ts.net:4790/', team: 'N9X8Y7Z6W5', bundleId: 'yolo.example.bundle', agent: 'claude' }));
  const made = leakContext(cfg, { home: '/Users/somebody', user: 'somebody', files: [] }).config;
  for (const v of ['mac-1234.tail0abc.ts.net', 'mac-1234', 'tail0abc', 'N9X8Y7Z6W5', 'yolo.example.bundle', 'yolo.example']) assert.ok(made.includes(v), v);
  assert.ok(!made.includes('claude'));
  fs.writeFileSync(path.join(cfg, 'yolo.config.json'), JSON.stringify({ bundleId: 'yolo.alice' }));
  const usual = leakContext(cfg, { home: '/Users/somebody', user: 'somebody', files: [] });
  assert.deepEqual(usual.config, ['yolo.alice']);
  assert.deepEqual(leaks('Changes to yolo itself no longer stop an update.', usual), []);
});

test('an export refuses a file with a private value, names the place and not the value, and writes nothing', () => {
  const src = tmp();
  initRepo(src);
  execFileSync('git', ['-C', src, 'config', 'user.email', 'somebody.real@example.com']);
  fs.writeFileSync(path.join(src, 'yolo.config.json'), JSON.stringify({ server: 'http://mac-1234.tail0abc.ts.net:4790/', team: 'N9X8Y7Z6W5', bundleId: 'yolo.example.bundle', solo: 'https://solo.example.org/', notify: 'http://127.0.0.1:4747/api/notify', agent: 'claude' }));
  const interfaces = { lo0: [{ address: '127.0.0.1' }], en0: [{ address: '192.168.1.5' }], utun4: [{ address: '100.101.102.103' }, { address: 'FD7A:115C:A1E0:0:0:0:1234:ABCD' }] };
  const values = privateValues(src, { home: '/Users/somebody', user: 'somebody', interfaces });
  const found = (text) => { fs.writeFileSync(path.join(src, 'a.md'), text); return [...new Set(fileLeaks(src, ['a.md'], values).map((l) => l.kind))]; };
  const dirty = {
    'a home path': '/Users/somebody/x',
    'a user name': 'ask Somebody',
    'a git email': 'Somebody.Real@example.com',
    'a value from yolo.config.json': 'N9X8Y7Z6W5',
  };
  for (const [kind, text] of Object.entries(dirty)) assert.ok(found(text).includes(kind), kind);
  for (const text of ['100.101.102.103', 'fd7a:115c:a1e0::1234:abcd', 'FD7A:115C:A1E0::1234:ABCD', '[FD7A:115C:A1E0:0:0:0:1234:ABCD]:4790', 'at fd7a:115c:a1e0:0000:0000:0000:1234:abcd.', 'fd7a:115c:a1e0:0:0:0:1234:abcd: up', 'addr:fd7a:115c:a1e0:0:0:0:1234:abcd', 'host:fd7a:115c:a1e0:0:0:0:1234:abcd:4790', 'fd7a:115c:a1e0:0::1234:abcd:', 'fd7a:115c:a1e0::18.52.171.205']) assert.deepEqual(found(text), ['a tailnet address'], text);
  for (const text of ['mac-1234.tail0abc.ts.net', 'tail0abc', 'yolo.example.bundle', 'yolo.example.other', 'https://solo.example.org/x']) assert.deepEqual(found(text), ['a value from yolo.config.json'], text);
  assert.deepEqual(found('claude and solo at http://127.0.0.1:4747/, 192.168.1.5, 100.64.0.1, mac.tail1234.ts.net, 1100.101.102.103, fd7a:115c:a1e0::1, fd7a:115c:a1e0::1234:abce, 12:30:45, a::b, aa:bb:cc:dd:ee:ff:00:11:22:33'), []);
  assert.deepEqual(uncheckedKinds(values), []);
  assert.deepEqual(uncheckedKinds(privateValues(tmp(), { home: '/Users/somebody', user: 'somebody', interfaces: {} })).filter((k) => k !== 'a git email'), ['a tailnet address', 'a value from yolo.config.json']);

  const dst = tmp();
  initRepo(dst);
  fs.writeFileSync(path.join(src, 'README.md'), 'fine\nat 100.101.102.103\n');
  const go = (extra = {}) => exportTo(dst, { root: src, files: ['README.md', 'private/x.md'], values, ...extra });
  for (const extra of [{}, { dryRun: true }]) {
    assert.throws(() => go(extra), (e) => {
      assert.match(e.message, /README\.md:2 has a tailnet address$/);
      assert.doesNotMatch(e.message, /100\.101/);
      return true;
    });
  }
  assert.ok(!fs.existsSync(path.join(dst, 'README.md')));
  fs.writeFileSync(path.join(src, 'README.md'), 'fine\n');
  const notes = [{ name: 'changelog/2026-12-10-one.md', text: 'One\n\nat 100.101.102.103' }];
  assert.throws(() => go({ updating: { sha: 'aaaaaaa', date: '2026-12-10', notes, allow: ['2026-12-10-one.md'] } }), /UPDATING\.md:\d+ has a tailnet address$/);
  go();
  assert.equal(fs.readFileSync(path.join(dst, 'README.md'), 'utf8'), 'fine\n');
});

test('nothing an export publishes has a private value of this Mac', (t) => {
  const files = listTracked(root);
  if (!files.some((f) => f.startsWith('private/'))) return t.skip('the private repo only');
  assert.deepEqual(fileLeaks(root, exportList(files).filter((f) => f !== KEEP_FILE), privateValues(root)), []);
});

test('every top-level entry an export writes is in the fence\'s REPO_CODE', (t) => {
  const files = listTracked(root);
  if (!files.length) return t.skip('nothing tracked here yet');
  const dst = tmp();
  initRepo(dst);
  exportTo(dst, { root, files, values: [], updating: { sha: 'aaaaaaa', date: '2026-12-11', notes: [], ctx: { apps: [], privateNames: [], config: [] } } });
  const entries = fs.readdirSync(dst).filter((e) => e !== '.git' && e !== '.claude');
  assert.ok(entries.includes(UPDATING_FILE) && entries.includes('apps') && entries.includes('host'));
  const missing = entries.filter((e) => !REPO_CODE.includes(e));
  assert.deepEqual(missing, [], `an export writes these and host/fence.mjs REPO_CODE does not list them: ${missing.join(', ')}`);
  const onlyThere = entries.filter((e) => !fs.existsSync(path.join(root, e)));
  assert.deepEqual(onlyThere.filter((e) => e !== UPDATING_FILE), []);
});

test('exportTo writes UPDATING.md from the committed copy and the notes, and writes nothing when a note leaks', () => {
  const src = tmp();
  fs.writeFileSync(path.join(src, 'README.md'), 'r');
  const dst = tmp();
  initRepo(dst);
  const d = (...a) => execFileSync('git', ['-C', dst, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
  const commit = (msg) => { d('add', '-A'); d('commit', '-q', '--allow-empty', '-m', msg); };
  const ctx = { home: '/Users/somebody', user: 'somebody', config: [], privateNames: ['hidden-tool'], apps: ['countdowns'] };
  const go = (sha, notes, extra = {}) => exportTo(dst, { root: src, files: ['README.md'], updating: { sha, date: '2026-12-10', notes, ctx, ...extra } });
  const written = () => fs.readFileSync(path.join(dst, UPDATING_FILE), 'utf8');
  const shas = () => parseUpdating(written()).map((s) => s.sha);
  assert.equal(committedUpdating(dst), '');
  go('aaaaaaa', [{ name: 'changelog/2026-12-10-one.md', text: 'One\n\nfirst' }]);
  commit('Export from yolo at aaaaaaa');
  go('bbbbbbb', []);
  commit('Export from yolo at bbbbbbb');
  go('ccccccc', [{ name: 'changelog/2026-12-12-two.md', text: 'Two\n\nsecond' }]);
  assert.deepEqual(parseUpdating(written()).map((s) => [s.sha, s.body]), [['ccccccc', '### Two\n\nsecond'], ['aaaaaaa', '### One\n\nfirst']]);

  go('ddddddd', [{ name: 'changelog/2026-12-12-two.md', text: 'Two\n\nsecond, reworded' }]);
  assert.deepEqual(parseUpdating(written()).map((s) => [s.sha, s.body]), [['ddddddd', '### Two\n\nsecond, reworded'], ['aaaaaaa', '### One\n\nfirst']]);
  commit('Export from yolo at ddddddd');
  go('ddddddd', []);
  assert.deepEqual(shas(), ['ddddddd', 'aaaaaaa']);
  assert.equal(written(), committedUpdating(dst));
  fs.writeFileSync(path.join(dst, UPDATING_FILE), '');
  go('eeeeeee', []);
  assert.deepEqual(shas(), ['ddddddd', 'aaaaaaa']);

  for (const s of parseUpdating(written())) assert.deepEqual(leaks(s.body, ctx, { sha: s.sha }), []);
  const before = written();
  fs.writeFileSync(path.join(src, 'README.md'), 'changed');
  const bad = [
    ['a home path', 'Three\n\nsee /Users/somebody/x', 3],
    ['a file only this repo has', 'Three\n\nfine\n\nthe hidden-tool tool', 5],
    ['the name of an app in apps/', 'countdowns breaks\n\nbody', 1],
    ['a session name', 'Three\n\nper yolo-85', 3],
  ];
  for (const [kind, textOf, line] of bad) {
    assert.throws(() => go('fffffff', [{ name: 'changelog/2026-12-13-three.md', text: textOf }]), (e) => {
      assert.match(e.message, /^the Breaking section of changelog\/2026-12-13-three\.md has /);
      assert.ok(e.message.includes(`${kind} (line ${line} of the note as printed above)`), e.message);
      assert.match(e.message, /pass --allow-note 2026-12-13-three\.md after reading it$/);
      assert.doesNotMatch(e.message, /somebody|hidden-tool|countdowns breaks|yolo-85/);
      return true;
    });
  }
  assert.equal(written(), before);
  assert.equal(fs.readFileSync(path.join(dst, 'README.md'), 'utf8'), 'r');
  assert.throws(() => go('fffffff', [{ name: 'changelog/2026-12-13-three.md', text: bad[2][1] }], { allow: ['2026-12-13-other.md'] }));
  go('fffffff', [{ name: 'changelog/2026-12-13-three.md', text: bad[2][1] }], { allow: ['2026-12-13-three.md'] });
  assert.equal(parseUpdating(written())[0].body, '### countdowns breaks\n\nbody');
  go('fffffff', [{ name: 'changelog/2026-12-13-three.md', text: bad[2][1] }], { allow: ['changelog/2026-12-13-three.md'] });
  exportTo(dst, { root: src, files: ['README.md'] });
  assert.equal(written(), committedUpdating(dst));
});
