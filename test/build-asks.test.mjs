import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, restore, getBuild, allowLines, grantAsks } from '../host/build.mjs';
import { autoMerges, willAutoMerge } from '../host/launcher/model.js';
import { buildMjs, merge, git, commit, makeRepo, rejects, pendingBuild, countRuns, manifest, manifestBuild } from './build-fixture.mjs';

test('restoring a version whose manifest had an area main no longer has asks again', async () => {
  const { repo } = makeRepo();
  const v1 = await start({ cwd: repo, request: 'cam v1', app: 'cam' });
  commit(v1.worktree, 'apps/cam/manifest.json', manifest({ name: 'Cam', bridges: ['photos'] }));
  await ready({ cwd: repo, id: v1.id });
  const m1 = await merge({ cwd: repo, id: v1.id });
  const v2 = await start({ cwd: repo, request: 'cam v2', app: 'cam' });
  commit(v2.worktree, 'apps/cam/manifest.json', manifest({ name: 'Cam' }));
  await ready({ cwd: repo, id: v2.id });
  assert.equal((await merge({ cwd: repo, id: v2.id })).state, 'merged');
  const r = await restore({ cwd: repo, id: m1.id, app: 'cam' });
  assert.deepEqual(r.asks, [{ app: 'cam', name: 'Cam', bridges: ['photos'], hosts: [], first: false }]);
  assert.ok(!willAutoMerge(r));
  await rejects(merge({ cwd: repo, id: r.id, by: 'launcher', only: autoMerges }), { message: /^waits for a tap: Cam asks for: Photos\.$/ });
});

test('merge asks hold with the apps the diff changed, not the record\'s, and again after its tests', async () => {
  const { root, repo } = makeRepo();
  const runs = countRuns(root, repo);
  const rec = await pendingBuild(repo);
  const file = path.join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim(), 'builds.jsonl');
  fs.appendFileSync(file, JSON.stringify({ ...getBuild(repo, rec.id), apps: ['other'] }) + '\n');
  assert.deepEqual(getBuild(repo, rec.id).apps, ['other']);
  const asked = [];
  const note = /^waits for a tap: auto-merge off$/;
  await rejects(merge({ cwd: repo, id: rec.id, by: 'launcher', only: autoMerges, hold: (apps, stray) => { asked.push([apps, stray]); return true; } }), { message: note });
  assert.deepEqual(asked, [[['tip'], false]]);
  assert.match(getBuild(repo, rec.id).note, note);

  commit(repo, 'main-only.txt', 'm', 'main moved');
  const main = git(repo, 'rev-parse', 'main');
  const before = runs();
  await rejects(merge({ cwd: repo, id: rec.id, by: 'launcher', only: autoMerges, hold: () => runs() > before }), { message: note });
  assert.equal(runs(), before + 1);
  assert.equal(git(repo, 'rev-parse', 'main'), main);
  const cur = getBuild(repo, rec.id);
  assert.equal(cur.state, 'pending');
  assert.match(cur.note, note);
  await rejects(merge({ cwd: repo, id: rec.id, by: 'launcher', only: () => false, hold: () => true }), { message: /^waits for a tap: touches apps$/ });
  assert.equal((await merge({ cwd: repo, id: rec.id })).state, 'merged');

  const odd = await start({ cwd: repo, request: 'odd' });
  commit(odd.worktree, 'apps/notes.txt', 'x', 'in no app');
  await ready({ cwd: repo, id: odd.id });
  const last = [];
  await rejects(merge({ cwd: repo, id: odd.id, by: 'launcher', only: autoMerges, hold: (...a) => { last.push(a); return true; } }), { message: note });
  assert.deepEqual(last, [[[], true]]);
});

test('a change to the app scan or an app-lint allow line waits for a tap; ready records the allow lines', async () => {
  const { repo } = makeRepo();
  const scan = await start({ cwd: repo, request: 'scan' });
  commit(scan.worktree, 'test/app-security.test.mjs', '', 'loosen the scan');
  await ready({ cwd: repo, id: scan.id });
  assert.deepEqual(getBuild(repo, scan.id).tapOnly, ['test/app-security.test.mjs']);
  assert.ok(!willAutoMerge(getBuild(repo, scan.id)));
  await rejects(merge({ cwd: repo, id: scan.id, by: 'launcher', only: autoMerges }), { message: /^waits for a tap: touches test$/ });
  assert.equal(getBuild(repo, scan.id).state, 'pending');
  assert.equal((await merge({ cwd: repo, id: scan.id })).state, 'merged', 'a tap merges it');

  const lint = await start({ cwd: repo, request: 'lint' });
  commit(lint.worktree, 'apps/tip/index.html', '<iframe src="https://x.example.org"></iframe><!-- app-lint: allow remote-load the owner asked for this site -->\n', 'add tip');
  const out = spawnSync(process.execPath, [buildMjs, 'ready', lint.id], { cwd: repo, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /\napp-lint allow in apps\/tip\/index\.html: <iframe src="https:\/\/x\.example\.org"><\/iframe><!-- app-lint: allow remote-load the owner asked for this site -->\n/);
  const pending = getBuild(repo, lint.id);
  assert.deepEqual(pending.allows, [{ file: 'apps/tip/index.html', text: '<iframe src="https://x.example.org"></iframe><!-- app-lint: allow remote-load the owner asked for this site -->' }]);
  await rejects(merge({ cwd: repo, id: lint.id, by: 'launcher', only: autoMerges }), { message: /^waits for a tap: 1 app-lint allow line$/ });
  assert.equal(getBuild(repo, lint.id).state, 'pending');
  assert.equal((await merge({ cwd: repo, id: lint.id })).state, 'merged');

  const plain = await pendingBuild(repo, 'calc');
  assert.deepEqual(getBuild(repo, plain.id).allows, []);
  assert.deepEqual(getBuild(repo, plain.id).tapOnly, []);
  assert.equal((await merge({ cwd: repo, id: plain.id, by: 'launcher', only: autoMerges })).state, 'merged');
});

test('allowLines reads whole files: quoted names, ++ lines, and lines already on main', async () => {
  const { repo } = makeRepo();
  commit(repo, 'apps/one/kept.js', 'x(); // app-lint: allow eval kept from before\n', 'base allow');
  const b = await start({ cwd: repo, request: 'allow' });
  commit(b.worktree, 'apps/one/\u00e9.js', 'eval(s); // app-lint: allow eval the owner pastes formulas\n', 'accented name');
  commit(b.worktree, 'apps/one/count.js', 'let n = 0;\n++ n;\nnew Function(s); // app-lint: allow eval a calculator\n', 'count');
  commit(b.worktree, 'apps/one/kept.js', 'y();\n  x(); // app-lint: allow eval kept from before\n', 'move it');
  commit(b.worktree, 'apps/one/twice.js', 'a(); // app-lint: allow eval twice\n', 'one');
  const mid = git(b.worktree, 'rev-parse', 'HEAD');
  commit(b.worktree, 'apps/one/twice.js', 'a(); // app-lint: allow eval twice\na(); // app-lint: allow eval twice\n', 'two');
  commit(b.worktree, 'docs/x.md', 'app-lint: allow eval example\n', 'doc');
  const found = await allowLines(repo, 'main', b.branch);
  assert.deepEqual(found.map((a) => a.file).sort(), ['apps/one/count.js', 'apps/one/twice.js', 'apps/one/twice.js', 'apps/one/\u00e9.js'].sort());
  assert.ok(found.some((a) => a.text === 'new Function(s); // app-lint: allow eval a calculator'));
  assert.ok(found.some((a) => a.text === 'eval(s); // app-lint: allow eval the owner pastes formulas'));
  assert.deepEqual((await allowLines(repo, mid, b.branch)).filter((a) => a.file === 'apps/one/twice.js').length, 1);
});

test('a later ready keeps asksAt unless an app manifest changed', async () => {
  const { repo } = makeRepo();
  commit(repo, 'apps/one/manifest.json', manifest({ bridges: ['shell'] }));
  const b = await manifestBuild(repo, 'one', manifest({ bridges: ['shell', 'photos'] }));
  const first = getBuild(repo, b.id).asksAt;
  commit(b.worktree, 'apps/one/index.html', '<p>changed</p>', 'page only');
  await ready({ cwd: repo, id: b.id, by: 'launcher' });
  let rec = getBuild(repo, b.id);
  assert.notEqual(rec.tested, first);
  assert.equal(rec.asksAt, first, 'the manifest is the same, so the pin stays');
  commit(b.worktree, 'apps/one/manifest.json', manifest({ bridges: ['shell', 'photos', 'store'] }), 'wider');
  await ready({ cwd: repo, id: b.id, by: 'launcher' });
  rec = getBuild(repo, b.id);
  assert.equal(rec.asksAt, rec.tested, 'a changed manifest moves the pin');
  const widened = rec.asksAt;
  commit(b.worktree, 'apps/one/manifest.json', manifest({ bridges: ['shell'] }), 'revert one');
  commit(b.worktree, 'apps/two/index.html', '<p>two</p>', 'two only');
  await ready({ cwd: repo, id: b.id, by: 'launcher' });
  rec = getBuild(repo, b.id);
  assert.notEqual(rec.asksAt, widened, 'the widened manifest is not served after it was undone');
  assert.equal(rec.asksAt, rec.tested);
});

test('adding a bridge area to an existing app asks, and a launcher build waits for a tap', async () => {
  const { repo } = makeRepo();
  commit(repo, 'apps/one/manifest.json', manifest({ bridges: ['shell'] }));
  const b = await manifestBuild(repo, 'one', manifest({ bridges: ['shell', 'photos'] }));
  const rec = getBuild(repo, b.id);
  assert.deepEqual(rec.asks, [{ app: 'one', name: 'One', bridges: ['photos'], hosts: [], first: false }]);
  assert.equal(rec.asksAt, rec.tested);
  assert.ok(!willAutoMerge(rec));
  commit(repo, 'apps/two/index.html', '<p>two</p>');
  await rejects(merge({ cwd: repo, id: b.id, by: 'launcher', only: autoMerges }), { message: /^waits for a tap: One asks for: Photos\.$/ });
  const cur = getBuild(repo, b.id);
  assert.equal(cur.state, 'pending');
  assert.deepEqual(cur.asks.map((a) => a.bridges), [['photos']]);
  assert.ok(cur.rebased && cur.rebased !== cur.tested);
  assert.equal(cur.asksAt, cur.rebased);
  assert.equal((await merge({ cwd: repo, id: b.id })).state, 'merged', 'a tap merges it');
});

test('adding a host asks', async () => {
  const { repo } = makeRepo();
  commit(repo, 'apps/one/manifest.json', manifest({}));
  const b = await manifestBuild(repo, 'one', manifest({ hosts: ['picsum.photos'] }));
  assert.deepEqual(getBuild(repo, b.id).asks, [{ app: 'one', name: 'One', bridges: [], hosts: ['picsum.photos'], first: false }]);
  await rejects(merge({ cwd: repo, id: b.id, by: 'launcher', only: autoMerges }), { message: /^waits for a tap: One asks for: Network: picsum\.photos$/ });
});

test('removing an area asks nothing and merges on its own', async () => {
  const { repo } = makeRepo();
  commit(repo, 'apps/one/manifest.json', manifest({ bridges: ['shell', 'photos'], hosts: ['picsum.photos'] }));
  const b = await manifestBuild(repo, 'one', manifest({ bridges: ['shell'] }));
  const rec = getBuild(repo, b.id);
  assert.deepEqual(rec.asks, []);
  assert.ok(willAutoMerge(rec));
  assert.equal((await merge({ cwd: repo, id: b.id, by: 'launcher', only: autoMerges })).state, 'merged');
});

test('a new app with bridges asks as first, and one with none asks nothing', async () => {
  const { repo } = makeRepo();
  const b = await manifestBuild(repo, 'cam', manifest({ name: 'Cam', bridges: ['photos'] }));
  assert.deepEqual(getBuild(repo, b.id).asks, [{ app: 'cam', name: 'Cam', bridges: ['photos'], hosts: [], first: true }]);
  await rejects(merge({ cwd: repo, id: b.id, by: 'launcher', only: autoMerges }), { message: /^waits for a tap: New app Cam asks for: Photos\.$/ });
  const plain = await manifestBuild(repo, 'calc', manifest({ name: 'Calc' }));
  assert.deepEqual(getBuild(repo, plain.id).asks, []);
  assert.equal((await merge({ cwd: repo, id: plain.id, by: 'launcher', only: autoMerges })).state, 'merged');
});

test('grantAsks reads an unparseable base manifest as empty, an unreadable head as asking every area, and sorts by app', async () => {
  const { repo } = makeRepo();
  commit(repo, 'apps/one/manifest.json', '{ not json');
  commit(repo, 'apps/two/manifest.json', manifest({ bridges: ['shell'] }));
  const b = await start({ cwd: repo, request: 'several' });
  commit(b.worktree, 'apps/zed/manifest.json', manifest({ name: 'Zed', bridges: ['speech'] }));
  commit(b.worktree, 'apps/one/manifest.json', manifest({ bridges: ['store'] }));
  commit(b.worktree, 'apps/two/manifest.json', '{ not json');
  commit(b.worktree, 'apps/one/other.json', '{}');
  assert.deepEqual((await grantAsks(repo, 'main', b.branch)).map((a) => [a.app, a.first, a.bridges]),
    [['one', false, ['store']], ['two', false, ['photos', 'pitch', 'speech', 'store']], ['zed', true, ['speech']]]);
});

test('grantAsks asks every area for a duplicate key, a UTF-16 manifest or a manifest renamed only in case', async () => {
  const { repo } = makeRepo();
  commit(repo, 'apps/one/manifest.json', manifest({ name: 'One' }));
  commit(repo, 'apps/two/manifest.json', manifest({ name: 'Two' }));
  const b = await start({ cwd: repo, request: 'sneaky' });
  commit(b.worktree, 'apps/one/manifest.json', '{"name":"One","bridges":["photos"],"bridges":[]}');
  fs.writeFileSync(path.join(b.worktree, 'apps/two/manifest.json'), Buffer.from('﻿{"name":"Two","bridges":["photos"]}', 'utf16le'));
  git(b.worktree, 'add', '-A');
  git(b.worktree, 'commit', '-qm', 'utf16');
  commit(b.worktree, 'apps/three/Manifest.json', manifest({ name: 'Three', bridges: ['store'] }));
  const asks = await grantAsks(repo, 'main', b.branch);
  const all = ['photos', 'pitch', 'shell', 'speech', 'store'];
  assert.deepEqual(asks.map((a) => [a.app, a.bridges]), [['one', all], ['three', ['store']], ['two', all]]);
});

test('ready prints each ask from a terminal', async () => {
  const { repo } = makeRepo();
  const b = await start({ cwd: repo, request: 'cam' });
  commit(b.worktree, 'apps/cam/manifest.json', manifest({ name: 'Cam', bridges: ['photos', 'shell'] }));
  const out = spawnSync(process.execPath, [buildMjs, 'ready', b.id], { cwd: repo, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /\nNew app Cam asks for: Photos, Shell\.\n/);
});
