import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { start, ready, getBuild } from '../host/build.mjs';
import { adminOf, commit, evilCommit, git, makeRepo, merge, rejects } from './build-fixture.mjs';

const PIPE = 64 * 1024;
const realGit = () => cp.execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

async function withGit(root, body, fn) {
  const dir = path.join(root, `shim-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\nG='${realGit()}'\nfor a in "$@"; do\ncase "$a" in\n${body}\nesac\ndone\nexec "$G" "$@"\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${dir}:${PATH}`;
  try { return await fn(); } finally { process.env.PATH = PATH; }
}

async function movedBuild(size = 10) {
  const { root, repo } = makeRepo();
  const { id, worktree, branch } = await start({ cwd: repo, request: 'tip' });
  commit(worktree, 'apps/tip/index.html', `${crypto.randomBytes(size / 2).toString('hex')}\n`);
  const rec = await ready({ cwd: repo, id });
  commit(repo, 'main-only.txt', 'm', 'main moved');
  return { root, repo, id, worktree, branch, rec, main: git(repo, 'rev-parse', 'main') };
}

function untouched({ repo, id, worktree, branch, rec, main }) {
  assert.equal(git(repo, 'rev-parse', 'main'), main);
  assert.equal(git(repo, 'rev-parse', branch), rec.tested);
  assert.equal(git(worktree, 'symbolic-ref', 'HEAD'), `refs/heads/${branch}`);
  assert.equal(getBuild(repo, id).state, 'pending');
}

for (const [what, size] of [['less than a pipe holds', 10], ['more than a pipe holds', PIPE * 8]]) {
  test(`a patch-id that ends before it reads its input refuses the merge: ${what}`, async () => {
    const b = await movedBuild(size);
    await withGit(b.root, 'patch-id) exit 0;;', async () => {
      await rejects(merge({ cwd: b.repo, id: b.id }), { code: 'git', message: /^git patch-id: / });
    });
    untouched(b);
    assert.equal((await merge({ cwd: b.repo, id: b.id })).state, 'merged', 'the next tap merges it');
  });
}

test('a patch-id that reads only the start of its input and still names the commit refuses the merge', async () => {
  const b = await movedBuild(PIPE * 8);
  await withGit(b.root, 'patch-id) head -c 4096 | "$G" "$@"; exit 0;;', async () => {
    await rejects(merge({ cwd: b.repo, id: b.id }), { code: 'git', message: /^git patch-id: (write EPIPE|exited before it read its input)$/ });
  });
  untouched(b);
});

test('a patch-id that names no commit cannot pass a swapped result', async () => {
  const b = await movedBuild();
  const evil = evilCommit(b.repo, b.main);
  const head = path.join(path.resolve(b.worktree, adminOf(b.worktree)), 'HEAD');
  await withGit(b.root, `rebase) printf '%s\\n' ${evil} > '${head}'; exit 0;;\npatch-id) cat >/dev/null; exit 0;;`, async () => {
    await rejects(merge({ cwd: b.repo, id: b.id }), { code: 'git', message: /^git patch-id: read 0 of 1 commits$/ });
  });
  untouched(b);
});

test('a patch-id that fails is refused with what git said', async () => {
  const b = await movedBuild(PIPE * 8);
  await withGit(b.root, 'patch-id) echo "no memory" >&2; exit 128;;', async () => {
    await rejects(merge({ cwd: b.repo, id: b.id }), { code: 'git', message: /^git patch-id: no memory$/ });
  });
  untouched(b);
});

test('a git that is gone before the host closes its input does not end the host', async () => {
  const b = await movedBuild();
  const gone = path.join(b.root, 'gone');
  const { execFile } = cp;
  let waited = 0;
  cp.execFile = (file, args, ...rest) => {
    const child = execFile(file, args, ...rest);
    if (!args.includes('log')) return child;
    const end = Date.now() + 30000;
    while (!fs.existsSync(gone) && Date.now() < end);
    const settled = Date.now() + 50;
    while (Date.now() < settled);
    if (fs.existsSync(gone)) waited++;
    fs.rmSync(gone, { force: true });
    return child;
  };
  cp.execFile[Symbol.for('nodejs.util.promisify.custom')] = execFile[Symbol.for('nodejs.util.promisify.custom')];
  syncBuiltinESMExports();
  try {
    await withGit(b.root, `log) "$G" "$@"; s=$?; : > '${gone}'; exit $s;;`, async () => {
      assert.equal((await merge({ cwd: b.repo, id: b.id })).state, 'merged');
    });
  } finally {
    cp.execFile = execFile;
    syncBuiltinESMExports();
  }
  assert.ok(waited >= 2, 'both logs ended first');
});

const swaps = [
  ['a byte outside UTF-8', [0x61, 0xe9, 0x0a], 'a\\350\\n'],
  ['a space inside a broken character', [0x61, 0xe2, 0x80, 0x20, 0x62, 0x0a], 'a\\342 \\200b\\n'],
  ['a space', Buffer.from('a b\n'), 'ab\\n'],
  ['a line break that ends a comment', Buffer.from('// see a+evil()\n'), '// see a\\nevil()\\n'],
];
for (const [what, tested, swapped] of swaps) test(`a result that differs from the tested commit only in ${what} is refused`, async () => {
  const b = await movedBuild();
  const wt = b.worktree;
  fs.writeFileSync(path.join(wt, 'apps/tip/latin.txt'), Buffer.from(tested));
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'latin');
  const rec = await ready({ cwd: b.repo, id: b.id });
  const head = path.join(path.resolve(wt, adminOf(wt)), 'HEAD');
  const swap = [
    `G='${realGit()}'`,
    `printf '${swapped}' > '${wt}/apps/tip/latin.txt'`,
    `"$G" -C '${wt}' add -A`,
    `T=$("$G" -C '${wt}' write-tree)`,
    `C=$("$G" -C '${wt}' commit-tree "$T" -p HEAD~1 -m latin)`,
    `printf '%s\\n' "$C" > '${head}'`,
  ].join('; ');
  await withGit(b.root, `rebase) "$G" "$@"; ${swap}; exit 0;;`, async () => {
    await rejects(merge({ cwd: b.repo, id: b.id }), { message: /^rebase result does not match the tested commits$/ });
  });
  untouched({ ...b, rec });
});

test('a file whose text imitates git\'s own lines after a carriage return merges, also when git shortens blank lines', async () => {
  const { repo } = makeRepo();
  git(repo, 'config', 'diff.suppressBlankEmpty', 'true');
  const odd = (first) => `${first}\n\rcommit ${'a'.repeat(40)}\n\n`;
  commit(repo, 'apps/one/odd.txt', odd('first'));
  const { id, worktree } = await start({ cwd: repo, request: 'tip' });
  fs.writeFileSync(path.join(worktree, 'apps/one/zed.txt'), 'zed\n');
  commit(worktree, 'apps/one/odd.txt', odd('changed'));
  await ready({ cwd: repo, id });
  commit(repo, 'main-only.txt', 'm', 'main moved');
  assert.equal((await merge({ cwd: repo, id })).state, 'merged');
});
