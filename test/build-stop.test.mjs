import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start, run, stopRun, waitGone, getBuild, transition, alive, runGroup, descendants, endRun, endOthers, strayWatch, strayTargets } from '../host/build.mjs';
import { tempDir } from './lifecycle.mjs';
import { accepted } from './accepted.mjs';

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');

const roots = [];
const pids = [];
after(() => {
  for (const p of pids) { try { process.kill(p, 'SIGKILL'); } catch {} try { process.kill(-p, 'SIGKILL'); } catch {} }
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function write(dir, file, content) {
  const p = path.join(dir, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function makeRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-stop-')));
  roots.push(root);
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo]);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  write(repo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: 'test ! -e FAIL' } }));
  write(repo, 'apps/one/index.html', 'one\n');
  write(repo, 'docs/BUILD-BRIEF.md', 'BRIEF\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return { root, repo, home: accepted(path.join(root, 'home')) };
}

const until = async (cond, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return cond();
};

const psWorks = () => { try { execFileSync('ps', ['-o', 'pid=', '-p', String(process.pid)], { stdio: 'ignore', timeout: 3000 }); return true; } catch { return false; } };
const pgidOf = (pid) => Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 }).trim());

function detached(code = 'setTimeout(() => {}, 60000)', opts = {}) {
  const c = spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore', ...opts });
  pids.push(c.pid);
  return c;
}

function runnerFile(home, id, pid) {
  const dir = path.join(home, '.config', 'yolo', 'runners');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id), String(pid));
}

const T0 = 'Tue Dec  9 10:00:00 2026';
const RUNNER_CMD ='Tue Dec  9 10:00:00 2026     /usr/local/bin/node /repo/host/runner.mjs {"id":"x"}';
const TABLE = `
  100     1   100 ${RUNNER_CMD}
  101   100   100
  102   101   100
  103   102   103
  104   103   103
  200     1   200
  201   200   200
  300   300   300
  400   401   400
  401   400   400
  500   501   777
  501   500   777
  601     1   600
  602   601   602
junk
12 abc 3
  7 8
`;
const byPid = (a, b) => a.pid - b.pid;

test('descendants follows the parent chain into a process that left the group', () => {
  const got = descendants(100, { list: () => TABLE }).sort(byPid);
  assert.deepEqual(got, [{ pid: 101, pgid: 100 }, { pid: 102, pgid: 100 }, { pid: 103, pgid: 103 }, { pid: 104, pgid: 103 }]);
  assert.ok(!got.some((p) => p.pid === 200 || p.pid === 201), 'an unrelated process is not one');
});

test('descendants ends on a self-parent row and on a cycle', () => {
  assert.deepEqual(descendants(300, { list: () => TABLE }), []);
  assert.deepEqual(descendants(400, { list: () => TABLE }), [{ pid: 401, pgid: 400 }]);
  assert.deepEqual(descendants(777, { list: () => TABLE }).sort(byPid), [{ pid: 500, pgid: 777 }, { pid: 501, pgid: 777 }]);
});

test('descendants of a runner that exited go through what is left of its group', () => {
  assert.deepEqual(descendants(600, { list: () => TABLE }).sort(byPid), [{ pid: 601, pgid: 600 }, { pid: 602, pgid: 602 }]);
});

test('descendants is empty when the table cannot be read, and never throws', () => {
  assert.deepEqual(descendants(100, { list: () => { throw Object.assign(new Error('spawnSync ps EPERM'), { code: 'EPERM' }); } }), []);
  assert.deepEqual(descendants(100, { list: () => '' }), []);
  assert.deepEqual(descendants(100, { list: () => 'junk\n\n' }), []);
});

test('descendants never returns or walks through pid 1 or below', () => {
  const rows = '100 1 100\n1 100 1\n0 100 0\n150 1 150\n151 0 151\n101 100 101\n';
  assert.deepEqual(descendants(100, { list: () => rows }), [{ pid: 101, pgid: 101 }]);
});

function recorder(table) {
  const calls = [];
  return {
    calls,
    list: () => { calls.push('list'); return typeof table === 'function' ? table() : table; },
    kill: (p, s) => { assert.equal(s, 'SIGKILL'); calls.push(p); },
  };
}

test('endOthers ends what is below a runner and its remembered strays, never the runner', () => {
  const rows = [
    '100 1 100 Tue Dec  9 10:00:00 2026 node host/runner.mjs',
    '101 100 100 Tue Dec  9 10:00:01 2026 sh',
    '102 1 100 Tue Dec  9 10:00:02 2026 sleep 300',
    '103 101 103 Tue Dec  9 10:00:03 2026 setsid sleep',
    '104 1 104 Tue Dec  9 10:00:04 2026 detached',
    '200 1 200 Tue Dec  9 10:00:05 2026 other',
  ].join('\n');
  const remembered = [{ pid: 104, pgid: 104, start: 'Tue Dec  9 10:00:04 2026' }, { pid: 200, pgid: 200, start: 'Tue Dec  9 09:00:00 2026' }];
  const r = recorder(rows);
  assert.deepEqual(endOthers(100, { ...r, remembered }).sort((a, b) => a - b), [-104, 101, 102, 103]);
  assert.ok(!r.calls.includes(100) && !r.calls.includes(-100) && !r.calls.includes(200));
  const member = recorder(rows.replace('100 1 100', '100 1 50'));
  assert.deepEqual(endOthers(100, member), []);
  assert.deepEqual(member.calls, ['list']);
  assert.deepEqual(endOthers(100, recorder(() => { throw new Error('refused'); })), []);
  assert.deepEqual(endOthers(1, r), []);
});

test('endRun reads the table first, kills the group, then each process that left it', () => {
  const r = recorder(TABLE);
  assert.deepEqual(endRun(100, r), [103, 104]);
  assert.deepEqual(r.calls, ['list', -100, 103, 104]);
});

test('endRun from outside walks only a tree whose root is still the runner or its group', () => {
  const shell = recorder(`100 1 100 Tue Dec  9 11:00:00 2026 -zsh\n101 100 100 ${T0} vim\n103 101 103 ${T0} sleep 60\n`);
  assert.deepEqual(endRun(100, shell), []);
  assert.deepEqual(shell.calls, ['list', -100], 'the group kill alone; 103 is left alone');
  const bare = recorder('100 1 100\n103 100 103\n');
  assert.deepEqual(endRun(100, bare), []);
  assert.deepEqual(bare.calls, ['list', -100]);
  const left = recorder('101 1 100\n103 101 103\n');
  assert.deepEqual(endRun(100, left), [103]);
  assert.deepEqual(left.calls, ['list', -100, 103]);
});

test('endRun with ps refused kills the group as before', () => {
  const r = recorder(() => { throw new Error('operation not permitted'); });
  assert.deepEqual(endRun(100, r), []);
  assert.deepEqual(r.calls, ['list', -100]);
});

test('the runner ending itself kills its strays first and its own group last', () => {
  const me = process.pid;
  const r = recorder(`${me} 1 ${me}\n9001 ${me} ${me}\n9002 9001 9002\n`);
  assert.deepEqual(endRun(me, { ...r, self: true }), [9002]);
  assert.deepEqual(r.calls, ['list', 9002, -me]);
});

test('endRun never signals pid 1 or less, nor this process unless it is the runner ending itself', () => {
  for (const pid of [1, 0, -5, 1.5, NaN, null]) {
    const r = recorder(TABLE);
    assert.deepEqual(endRun(pid, r), []);
    assert.deepEqual(r.calls, []);
  }
  const mine = recorder(TABLE);
  endRun(process.pid, mine);
  assert.deepEqual(mine.calls, [], 'a runner file naming this process is not a run to end');
  const other = recorder(TABLE);
  endRun(100, { ...other, self: true });
  assert.deepEqual(other.calls, [], 'self is only for the runner itself');
  const rows = recorder(`100 1 100 ${RUNNER_CMD}\n1 100 1\n${process.pid} 100 ${process.pid}\n105 100 105\n`);
  assert.deepEqual(endRun(100, rows), [105]);
  assert.deepEqual(rows.calls, ['list', -100, 105]);
});

const T1 = 'Tue Dec  9 10:00:01 2026';
const T2 = 'Tue Dec  9 10:00:02 2026';
const T3 = 'Tue Dec  9 10:00:03 2026';

test('descendants reads rows with a start time and rows without', () => {
  const rows = `100 1 100 ${T1}\n101 100 100 ${T1}\n103 101 103 ${T2}\n104 103 104\n`;
  assert.deepEqual(descendants(100, { list: () => rows }).sort(byPid), [
    { pid: 101, pgid: 100, start: T1 }, { pid: 103, pgid: 103, start: T2 }, { pid: 104, pgid: 104 },
  ]);
});

test('strayWatch remembers what left the group while its parent lived, and what that left behind', () => {
  const tables = [
    `100 1 100 ${T1}\n101 100 100 ${T1}\n102 101 100 ${T1}\n103 101 103 ${T2}\n105 101 105\n200 1 200 ${T1}`,
    () => { throw new Error('operation not permitted'); },
    `100 1 100 ${T1}\n103 1 103 ${T2}\n104 103 104 ${T3}\n200 1 200 ${T1}`,
  ];
  let i = 0;
  const w = strayWatch(100, { list: () => { const t = tables[i++]; return typeof t === 'function' ? t() : t; } });
  w.sample();
  assert.deepEqual(w.strays(), [{ pid: 103, pgid: 103, start: T2 }], 'group members, rows with no start and unrelated processes are not kept');
  w.sample();
  assert.deepEqual(w.strays().length, 1, 'a refused read is skipped');
  w.sample();
  assert.deepEqual(w.strays().sort(byPid), [{ pid: 103, pgid: 103, start: T2 }, { pid: 104, pgid: 104, start: T3 }]);
});

test('strayWatch does not follow a reused pid', () => {
  let i = 0;
  const tables = [`100 1 100 ${T1}\n103 100 103 ${T2}`, `100 1 100 ${T1}\n103 1 103 ${T3}\n104 103 104 ${T3}`];
  const w = strayWatch(100, { list: () => tables[i++] });
  w.sample();
  w.sample();
  assert.deepEqual(w.strays(), [{ pid: 103, pgid: 103, start: T2 }], 'the new 103 is not the stray, and its child is not followed');
});

test('strayTargets kills a remembered stray only with the same start time', () => {
  const rows = [
    { pid: 103, ppid: 1, pgid: 103, start: T2 },
    { pid: 104, ppid: 1, pgid: 103, start: T3 },
    { pid: 106, ppid: 1, pgid: 106, start: T3 },
    { pid: 107, ppid: 1, pgid: 107 },
    { pid: 1, ppid: 0, pgid: 1, start: T1 },
    { pid: process.pid, ppid: 1, pgid: process.pid, start: T1 },
  ];
  const remembered = [
    { pid: 103, pgid: 103, start: T2 },
    { pid: 104, pgid: 103, start: T3 },
    { pid: 106, pgid: 106, start: T2 },
    { pid: 107, pgid: 107, start: T2 },
    { pid: 108, pgid: 108, start: T2 },
    { pid: 109, pgid: 109 },
    { pid: 1, pgid: 1, start: T1 },
    { pid: 0, pgid: 0, start: T1 },
    { pid: process.pid, pgid: process.pid, start: T1 },
  ];
  assert.deepEqual(strayTargets(remembered, rows), [-103, 104]);
  assert.deepEqual(strayTargets(remembered, null), [], 'no table, no kill');
});

test('the runner ending itself kills live strays, then remembered ones, then its own group', () => {
  const me = process.pid;
  const r = recorder(`${me} 1 ${me} ${T1}\n9001 ${me} ${me} ${T1}\n9002 9001 9002 ${T2}\n9003 1 9003 ${T2}\n9004 1 9004 ${T3}\n`);
  const remembered = [{ pid: 9003, pgid: 9003, start: T2 }, { pid: 9004, pgid: 9004, start: T1 }, { pid: 9002, pgid: 9002, start: T2 }];
  assert.deepEqual(endRun(me, { ...r, self: true, remembered }), [9002, -9003]);
  assert.deepEqual(r.calls, ['list', 9002, -9003, -me]);
});

test('the runner ending itself kills what is below a remembered stray', () => {
  const me = process.pid;
  const r = recorder(`${me} 1 ${me} ${T1}\n9003 1 9003 ${T2}\n9005 1 9003 ${T2}\n9006 9005 9003 ${T3}\n9007 9005 9007 ${T3}\n9008 9005 9008\n`);
  const remembered = [{ pid: 9005, pgid: 9003, start: T2 }];
  assert.deepEqual(endRun(me, { ...r, self: true, remembered }).sort(), [9005, 9006, 9007, 9008].sort());
  assert.equal(r.calls.at(-1), -me, 'its own group last');
  assert.ok(!r.calls.includes(-9003), 'the group 9005 does not lead is not signalled');
});

test('stopRun kills the runner group and a process the table puts below it in another group', async () => {
  const { repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const runner = detached();
  const stray = detached();
  runnerFile(home, rec.id, runner.pid);
  transition(repo, getBuild(repo, rec.id), { state: 'building' });
  const list = () => `${runner.pid} 1 ${runner.pid} ${RUNNER_CMD}\n${stray.pid} ${runner.pid} ${stray.pid}\n`;
  assert.equal(stopRun(repo, rec.id, 'Stopped', { home, list }).note, 'Stopped');
  assert.ok(await until(() => !alive(runner.pid) && !alive(stray.pid)), 'runner and stray are gone');
  assert.equal(runGroup(rec.id, { home }), null);
});

test('stopRun with ps refused still kills the group, and only the group', async () => {
  const { repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const runner = detached();
  const stray = detached();
  runnerFile(home, rec.id, runner.pid);
  transition(repo, getBuild(repo, rec.id), { state: 'building' });
  const list = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }); };
  assert.equal(stopRun(repo, rec.id, 'Stopped', { home, list }).note, 'Stopped');
  assert.ok(await until(() => !alive(runner.pid)), 'the runner is gone');
  assert.ok(alive(stray.pid), 'nothing outside the group was signalled');
});

test('waitGone at the cap kills a stray with the runner', async () => {
  const { repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const runner = detached();
  const stray = detached();
  runnerFile(home, rec.id, runner.pid);
  const list = () => `${runner.pid} 1 ${runner.pid} ${RUNNER_CMD}\n${stray.pid} ${runner.pid} ${stray.pid}\n`;
  assert.equal(await waitGone(repo, rec.id, { cap: 200, home, list }), false);
  assert.ok(await until(() => !alive(runner.pid) && !alive(stray.pid)));
});

test('waitGone after the runner exited reaches a stray through what is left of its group', async () => {
  const { repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const runner = spawn(process.execPath, ['-e', 'const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" }); console.log(c.pid); setTimeout(() => process.exit(0), 300)'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  pids.push(runner.pid);
  let out = '';
  runner.stdout.on('data', (c) => { out += c; });
  assert.ok(await until(() => /\d+\n/.test(out), 5000));
  const member = Number(out.trim());
  pids.push(member);
  const stray = detached();
  runnerFile(home, rec.id, runner.pid);
  const list = () => `${member} 1 ${runner.pid}\n${stray.pid} ${member} ${stray.pid}\n`;
  assert.equal(await waitGone(repo, rec.id, { cap: 5000, home, list }), true, 'the runner exited by itself');
  assert.ok(await until(() => !alive(member) && !alive(stray.pid)), 'the member and the stray are gone');
});

function launcher(root) {
  const file = path.join(root, 'launcher.cjs');
  fs.writeFileSync(file, `const { spawn } = require('child_process');
const fs = require('fs');
const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
fs.writeFileSync(process.argv[2] + '.launcher', String(process.pid));
fs.writeFileSync(process.argv[2], String(c.pid));
setTimeout(() => {}, 60000);
`);
  return file;
}

function holdingAgent(root, strayFile) {
  const file = path.join(root, 'agent-hold');
  fs.writeFileSync(file, `#!/bin/sh
"${process.execPath}" "${launcher(root)}" "${strayFile}" >/dev/null 2>&1 &
while [ ! -s "${strayFile}" ]; do sleep 0.1; done
sleep 60
`, { mode: 0o755 });
  return file;
}

const readPid = (file) => { try { return Number(fs.readFileSync(file, 'utf8').trim()) || null; } catch { return null; } };

function track(repo, id, files) {
  const seen = () => {
    const rec = getBuild(repo, id);
    for (const p of [rec.pid, rec.agentPid, ...files.map(readPid)]) if (p && !pids.includes(p)) pids.push(p);
  };
  const timer = setInterval(seen, 50);
  timer.unref();
  after(() => clearInterval(timer));
  return seen;
}

test('live: stopRun kills the agent, the runner and a process the agent moved to a new session', async (t) => {
  if (!psWorks()) return t.skip('ps is refused here');
  const { root, repo, home } = makeRepo();
  const strayFile = path.join(root, 'stray.pid');
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: holdingAgent(root, strayFile), home });
  const seen = track(repo, rec.id, [strayFile, `${strayFile}.launcher`]);
  assert.ok(await until(() => readPid(strayFile) && readPid(`${strayFile}.launcher`) && getBuild(repo, rec.id).pid && getBuild(repo, rec.id).agentPid), 'the stray started');
  seen();
  const stray = readPid(strayFile);
  const helper = readPid(`${strayFile}.launcher`);
  const runner = getBuild(repo, rec.id).pid;
  const agent = getBuild(repo, rec.id).agentPid;
  assert.notEqual(pgidOf(stray), runner, 'the stray left the runner group');
  assert.equal(stopRun(repo, rec.id, 'Stopped', { home }).note, 'Stopped');
  assert.equal((await done).state, 'failed');
  assert.ok(await until(() => !alive(runner) && !alive(agent) && !alive(helper) && !alive(stray)), 'runner, agent, helper and stray are gone');
});

function setsidAgent(root, strayFile, goFile) {
  const file = path.join(root, 'agent-setsid');
  fs.writeFileSync(file, `#!${process.execPath}
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const args = process.argv.slice(2);
const at = args.indexOf('--session-id');
const sid = at >= 0 ? args[at + 1] : '';
const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
c.unref();
fs.writeFileSync(${JSON.stringify(strayFile)}, String(c.pid));
const wait = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(goFile)})) return;
  clearInterval(wait);
  fs.mkdirSync('apps/fake', { recursive: true });
  fs.writeFileSync('apps/fake/index.html', 'x\\n');
  execFileSync('git', ['add', '-A']);
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'fake']);
  console.log(JSON.stringify({ type: 'result', session_id: sid }));
}, 50);
`, { mode: 0o755 });
  return file;
}

test('live: a run that ends on its own kills a process the agent moved to a new session', async (t) => {
  if (!psWorks()) return t.skip('ps is refused here');
  const { root, repo, home } = makeRepo();
  const strayFile = path.join(root, 'stray.pid');
  const goFile = path.join(root, 'go');
  const mark = path.join(root, 'sampled');
  after(() => { try { fs.writeFileSync(goFile, ''); } catch {} });
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: setsidAgent(root, strayFile, goFile), home, sample: 100, sampleMark: mark });
  const seen = track(repo, rec.id, [strayFile]);
  assert.ok(await until(() => readPid(strayFile) && getBuild(repo, rec.id).pid), 'the agent started the sleeper');
  seen();
  const stray = readPid(strayFile);
  assert.notEqual(pgidOf(stray), getBuild(repo, rec.id).pid, 'the sleeper left the runner group');
  assert.ok(await until(() => readPid(mark) >= 1), 'a sample saw the sleeper');
  fs.writeFileSync(goFile, '');
  const final = await done;
  assert.equal(final.state, 'pending', final.note);
  assert.ok(await until(() => !alive(stray)), 'the sleeper went with the runner');
});
