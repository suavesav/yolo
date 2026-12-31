import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { getBuild, trustedMain, transition } from '../host/build.mjs';
import { buildMjs, HOME_DIR, git, commit, makeRepo, cli } from './build-fixture.mjs';

test('cli start prints the id alone on stdout', () => {
  const { repo } = makeRepo();
  const out = execFileSync(process.execPath, [buildMjs, 'start', '--request', 'cli thing'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(out, /^cli-thing-[0-9a-f]{4}\n$/);
});

test('cli list prints id and state, and --json parses', () => {
  const { repo } = makeRepo();
  const id = cli(repo, 'start', '--request', 'cli thing').stdout.trim();
  const text = cli(repo, 'list');
  assert.equal(text.status, 0);
  assert.match(text.stdout, new RegExp(`${id}\\s+requested`));
  const json = JSON.parse(cli(repo, 'list', '--json').stdout);
  assert.equal(json.length, 1);
  assert.equal(json[0].id, id);
  assert.equal(json[0].state, 'requested');
  assert.deepEqual(json[0].preview, []);
});

test('cli ready, merge and drop run end to end, and list --all shows them and a failed note', () => {
  const { repo } = makeRepo();
  const a = cli(repo, 'start', '--request', 'flow a').stdout.trim();
  commit(getBuild(repo, a).worktree, 'apps/flow/index.html', 'x');
  const r = cli(repo, 'ready', a);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`${a} pending`));
  const m = cli(repo, 'merge', a);
  assert.equal(m.status, 0, m.stderr);
  assert.equal(m.stdout.trim(), `${a} merged`);
  assert.equal(trustedMain(repo, HOME_DIR), git(repo, 'rev-parse', 'main'), 'the merge records main under the HOME it was given');
  const b = cli(repo, 'start', '--request', 'flow b').stdout.trim();
  const d = cli(repo, 'drop', b);
  assert.equal(d.status, 0, d.stderr);
  assert.equal(d.stdout.trim(), `${b} dropped`);
  const c = cli(repo, 'start', '--request', 'flow c').stdout.trim();
  transition(repo, getBuild(repo, c), { state: 'failed', note: 'tests failed\nsecond line' });

  assert.equal(cli(repo, 'list').stdout.includes(a), false);
  const text = cli(repo, 'list', '--all');
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, new RegExp(`${a}\\s+merged`));
  assert.match(text.stdout, new RegExp(`${b}\\s+dropped`));
  assert.match(text.stdout, new RegExp(`${c}\\s+failed  flow c\\n  note: tests failed\\n`));
  assert.doesNotMatch(text.stdout, /second line|\/preview\//);
  const json = JSON.parse(cli(repo, 'list', '--all', '--json').stdout);
  assert.deepEqual(json.map((rec) => rec.id), [c, b, a]);
});

test('cli unknown command exits non-zero with a message on stderr', () => {
  const { repo } = makeRepo();
  const r = cli(repo, 'frobnicate');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /usage/);
  assert.equal(r.stdout, '');
});

test('cli missing id exits non-zero with a message on stderr', () => {
  const { repo } = makeRepo();
  for (const cmd of ['ready', 'merge', 'drop']) {
    const r = cli(repo, cmd);
    assert.notEqual(r.status, 0, cmd);
    assert.match(r.stderr, /needs an id/, cmd);
  }
});

test('cli unknown id exits non-zero', () => {
  const { repo } = makeRepo();
  const r = cli(repo, 'ready', 'nope-0000');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no build nope-0000/);
});
