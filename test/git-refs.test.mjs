import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const host = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'host');
const CALL = /\b(git|gitSync|gitOk|quiet|g|read|execFileSync|spawnSync|execFile|spawn)\(/;
const BARE = /(['"`])(main([~^:@][^'"`]*)?|main\.\.\.?[^'"`]*|[^'"`]*\.\.\.?main([~^:@][^'"`]*)?)\1/;
const callArgs = (line) => {
  const out = [];
  for (const m of line.matchAll(new RegExp(CALL.source, 'g'))) {
    let depth = 0, i = m.index + m[0].length - 1;
    for (; i < line.length; i++) { if (line[i] === '(') depth++; else if (line[i] === ')' && --depth === 0) break; }
    out.push(line.slice(m.index, i + 1).replace(/refSha\([^)]*\)/g, ''));
  }
  return out;
};

test('no git call in host/ passes a short main', () => {
  const hits = [];
  for (const f of fs.readdirSync(host).filter((n) => n.endsWith('.mjs'))) {
    fs.readFileSync(path.join(host, f), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*\/\//.test(line)) return;
      if (callArgs(line).some((a) => BARE.test(a))) hits.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('the scan finds a short main', () => {
  for (const line of ["gitSync(top, 'merge-base', 'main', 'HEAD');", "git(repoDir, 'log', 'main..HEAD');", 'git(d, "diff", `${a}...main`);', "g('show', 'main:host/x');", "read('rev-parse', 'main^{commit}');"]) {
    assert.ok(callArgs(line).some((a) => BARE.test(a)), line);
  }
  for (const line of ["gitSync(top, 'merge-base', 'refs/heads/main', 'HEAD');", "await git(repoDir, 'worktree', 'add', '-b', b, w, await refSha(repoDir, 'main'));", "if (quiet('rev-parse', 'HEAD') !== head || branchOf() !== 'main') return;"]) {
    assert.ok(!callArgs(line).some((a) => BARE.test(a)), line);
  }
});
