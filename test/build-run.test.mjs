import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, run, adoptBuilds, waitDone, alive, runChild, stopRun, transition, getBuild, readBuilds, trustedMain, testNote, runGroup, waitGone, bootedAt } from '../host/build.mjs';
import { merge, git, makeRepo, fakeClaude, holdFile, release, until, logOf, records, states, rejects, runnerPid } from './build-run-fixture.mjs';

test('run goes requested, building, pending; records the session; logs the fenced argv', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  const { build, done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home });
  assert.equal(build.state, 'building');
  assert.match(build.session, /^[0-9a-f-]{36}$/);
  assert.equal(getBuild(repo, rec.id).state, 'building');
  const final = await done;
  assert.equal(final.state, 'pending');
  assert.equal(final.session, build.session);
  assert.deepEqual(final.apps, ['fake']);
  assert.equal(final.by, 'launcher');
  assert.deepEqual(states(store, rec.id), ['requested', 'building', 'pending']);
  assert.equal(fs.readFileSync(path.join(rec.worktree, 'apps', 'fake', 'index.html'), 'utf8').trim(), build.session);
  const log = logOf(repo, rec.id);
  assert.match(log, /--permission-mode bypassPermissions/);
  const settings = path.join(home, '.config', 'yolo', `agent-settings-${rec.id}.json`);
  assert.match(log, new RegExp(`--settings ${settings}`));
  assert.ok(!fs.existsSync(settings), 'the run\'s fence file goes with the run');
  assert.match(log, new RegExp(`--session-id ${build.session}`));
  assert.match(log, /--strict-mcp-config/);
  assert.match(log, /--output-format stream-json --verbose/);
  assert.ok(!/--output-format json/.test(log));
  assert.ok(!Number.isNaN(Date.parse(build.started)));
  assert.equal(build.built, null);
  assert.deepEqual(build.changes, []);
  assert.ok(Date.parse(final.built) >= Date.parse(build.started));
  assert.match(log, new RegExp(`"session_id":"${build.session}"`));
  const fence = JSON.parse(fs.readFileSync(path.join(root, 'settings-seen.json'), 'utf8'));
  const denied = fence.sandbox.filesystem.denyWrite;
  const admin = /^gitdir: (.+)$/.exec(fs.readFileSync(path.join(rec.worktree, '.git'), 'utf8').trim())[1];
  for (const p of [path.join(repo, 'apps'), path.join(repo, 'gitdir', 'builds.jsonl'), path.join(repo, 'gitdir', 'refs', 'heads', 'main'),
    path.join(rec.worktree, '.git'), path.join(admin, 'commondir'), path.join(admin, 'gitdir')]) assert.ok(denied.includes(p), p);
  assert.ok(fence.sandbox.filesystem.allowWrite.includes(path.join(repo, 'gitdir')));
});

test('an agent that ran ready itself is not re-tested; its record stands', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x', by: 'launcher' });
  const { build, done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { ready: rec.id }), home });
  const final = await done;
  assert.equal(final.state, 'pending');
  assert.equal(final.session, build.session);
  assert.deepEqual(states(store, rec.id), ['requested', 'building', 'pending']);
});

test('a build whose tests fail records what it touched, and its note names the failing tests', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'broken', by: 'launcher' });
  const final = await (await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { failing: true }), home })).done;
  assert.equal(final.state, 'failed');
  assert.deepEqual(final.apps, ['fake']);
  assert.ok(final.touched.includes('apps'));
  const out = ['✖ first failing test (1ms)', ...Array.from({ length: 60 }, (_, i) => `line ${i} ${'x'.repeat(60)}`), '✖ failing tests:', '✖ first failing test (1ms)', '  AssertionError: nope'].join('\n');
  const note = testNote('tests failed in /wt', out, 600);
  assert.ok(note.length <= 600);
  assert.ok(note.startsWith('tests failed in /wt\n✖ first failing test (1ms)\n'));
  assert.ok(note.endsWith('  AssertionError: nope'));
  assert.equal(note.split('✖ first failing test').length - 1 >= 1, true);
  assert.equal(testNote('tests failed in /wt', ''), 'tests failed in /wt');
});

test('run refuses a build that is not requested, and an unknown --by', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  await rejects(run({ cwd: repo, id: rec.id, by: 'nobody', claude: fakeClaude(root), home }), /--by/);
  const { done } = await run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home });
  await done;
  await rejects(run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home }), /is pending; run needs requested/);
});

test('an agent that exits non-zero leaves the build failed with the stderr tail', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  const { done } = await run({ cwd: repo, id: rec.id, claude: fakeClaude(root, { exit: 3 }), home });
  const final = await done;
  assert.equal(final.state, 'failed');
  assert.match(final.note, /agent exited 3\nboom/);
  assert.deepEqual(states(store, rec.id), ['requested', 'building', 'failed']);
});

test('an agent that leaves the tree dirty fails on ready and says so', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  const { done } = await run({ cwd: repo, id: rec.id, claude: fakeClaude(root, { dirty: true }), home });
  const final = await done;
  assert.equal(final.state, 'failed');
  assert.match(final.note, /uncommitted/);
});

test('an agent that commits nothing fails on ready', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  const { done } = await run({ cwd: repo, id: rec.id, claude: fakeClaude(root, { work: false }), home });
  assert.match((await done).note, /no commits/);
});

test('a run past the timeout is killed and failed', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  const { done } = await run({ cwd: repo, id: rec.id, claude: fakeClaude(root, { sleep: 5 }), timeout: 300, home });
  const final = await done;
  assert.equal(final.state, 'failed');
  assert.match(final.note, /agent killed after/);
});

test('a missing claude binary fails the build with the spawn error', async () => {
  const { repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  const { done } = await run({ cwd: repo, id: rec.id, claude: path.join(repo, 'no-such-claude'), home });
  const final = await done;
  assert.equal(final.state, 'failed');
  assert.equal(final.session, null);
  assert.match(final.note, /spawn .*no-such-claude/);
});

test('run re-adds a worktree deleted by hand', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  fs.rmSync(rec.worktree, { recursive: true, force: true });
  const { done } = await run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home });
  assert.equal((await done).state, 'pending');
});

test('a run is its own process: the runner pid is not this one, and the run ends with it gone', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x', by: 'launcher' });
  const hold = holdFile(root);
  const { build, done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { hold }), home });
  assert.equal(build.pid, null);
  const pid = await runnerPid(repo, rec.id);
  assert.notEqual(pid, process.pid);
  assert.ok(alive(pid));
  await until('the agent pid', () => getBuild(repo, rec.id).agentPid);
  release(hold);
  const final = await done;
  assert.equal(final.state, 'pending');
  await until('the runner is gone', () => !alive(pid));
});

test('adoptBuilds keeps a launcher run whose runner is alive, fails one whose runner is gone, leaves the rest', async () => {
  const { root, repo, home } = makeRepo();
  const a = await start({ cwd: repo, request: 'a', by: 'launcher' });
  const b = await start({ cwd: repo, request: 'b' });
  const c = await start({ cwd: repo, request: 'c', by: 'launcher' });
  const hold = holdFile(root);
  const ra = await run({ cwd: repo, id: a.id, by: 'launcher', claude: fakeClaude(root, { hold }), home });
  const rb = await run({ cwd: repo, id: b.id, by: 'laptop', claude: fakeClaude(root, { hold }), home });
  const rc = await run({ cwd: repo, id: c.id, by: 'launcher', claude: fakeClaude(root, { hold }), home });
  await runnerPid(repo, a.id);
  const cPid = await runnerPid(repo, c.id);
  process.kill(cPid, 'SIGKILL');
  await until('the killed runner is gone', () => !alive(cPid));
  const { adopted, failed } = adoptBuilds(repo);
  assert.deepEqual(adopted.map((r) => r.id), [a.id]);
  assert.deepEqual(failed.map((r) => r.id), [c.id]);
  assert.equal(getBuild(repo, a.id).state, 'building');
  assert.equal(getBuild(repo, b.id).state, 'building');
  assert.match(getBuild(repo, c.id).note, /host restarted/);
  release(hold);
  assert.equal((await waitDone(repo, a.id)).state, 'pending');
  assert.equal((await ra.done).state, 'pending');
  assert.equal((await rb.done).state, 'pending');
  assert.equal((await rc.done).state, 'failed');
  assert.equal(readBuilds(repo).size, 3);
});

test('a runner that dies mid-run leaves a failed build, not one building forever', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x', by: 'launcher' });
  const hold = holdFile(root);
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { hold }), home });
  process.kill(await runnerPid(repo, rec.id), 'SIGKILL');
  const final = await done;
  release(hold);
  assert.equal(final.state, 'failed');
  assert.equal(final.note, 'the runner died');
  assert.equal(final.pid, null);
});

test('a runner arriving for a record that is no longer building does nothing', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'w', by: 'launcher' });
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { hold: holdFile(root), work: false }), home });
  process.kill(await runnerPid(repo, rec.id), 'SIGKILL');
  assert.equal((await done).state, 'failed');
  const out = await runChild({ repoDir: repo, commonDir: path.join(repo, 'gitdir'), id: rec.id, args: ['-p', 'x'], by: 'launcher', claude: fakeClaude(root), settings: path.join(home, 'none.json') });
  assert.equal(out.state, 'failed');
  assert.equal(out.pid, null);
  assert.ok(!fs.existsSync(path.join(rec.worktree, 'apps', 'fake')), 'no agent ran');
});

test('the grace path: a building record whose runner never wrote a pid is failed, and adopt gives it the same grace', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'v', by: 'launcher' });
  const young = transition(repo, rec, { state: 'building', by: 'launcher', pid: null, agentPid: null, started: new Date().toISOString() });
  assert.deepEqual(adoptBuilds(repo).adopted.map((r) => r.id), [rec.id], 'a record started a moment ago is still coming up');
  const final = await waitDone(repo, rec.id, { grace: 100, poll: 20 });
  assert.equal(final.state, 'failed');
  assert.equal(final.note, 'the runner died');
  const old = await start({ cwd: repo, request: 'older', by: 'launcher' });
  transition(repo, old, { state: 'building', by: 'launcher', pid: null, agentPid: null, started: new Date(Date.now() - 120000).toISOString() });
  const { adopted, failed } = adoptBuilds(repo);
  assert.deepEqual(adopted, []);
  assert.deepEqual(failed.map((r) => r.id), [old.id]);
  void young;
});

test('stopRun ends the agent and the runner and records why', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const { build, done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { hold: holdFile(root) }), home });
  const pid = await runnerPid(repo, rec.id);
  const agent = await until('the agent pid', () => getBuild(repo, rec.id).agentPid);
  assert.equal(runGroup(rec.id, { home }), pid, 'the pid file names the runner');
  const stopped = stopRun(repo, rec.id, 'Stopped', { home });
  assert.equal(stopped.state, 'failed');
  assert.equal(stopped.note, 'Stopped');
  assert.equal(stopped.session, build.session, 'a follow-up resumes the stopped session');
  const final = await done;
  assert.equal(final.state, 'failed');
  await until('the runner and the agent are gone', () => !alive(pid) && !alive(agent));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(getBuild(repo, rec.id).note, 'Stopped');
  assert.equal(runGroup(rec.id, { home }), null, 'nothing of the run is left');
  assert.ok(!fs.existsSync(path.join(home, '.config', 'yolo', 'runners', rec.id)), 'and its pid file is gone: the pid will be reused');
});

test('a pid file from before this boot names nothing', async () => {
  const { repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'ignore' });
  after(() => { try { process.kill(-other.pid, 'SIGKILL'); } catch {} });
  const dir = path.join(home, '.config', 'yolo', 'runners');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, rec.id);
  fs.writeFileSync(file, String(other.pid));
  assert.equal(runGroup(rec.id, { home }), other.pid);
  if (!bootedAt()) return;
  const old = new Date(bootedAt() - 60000);
  fs.utimesSync(file, old, old);
  assert.equal(runGroup(rec.id, { home }), null);
  transition(repo, getBuild(repo, rec.id), { state: 'building' });
  stopRun(repo, rec.id, 'Stopped', { home });
  assert.equal(await waitGone(repo, rec.id, { cap: 50, home }), true);
  assert.ok(alive(other.pid), 'a process that took the pid after a reboot is left alone');
});

test('a run kills what its agent left running, and the runner writes nothing over a record that left its run', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const pidOut = path.join(root, 'left.pid');
  const bin = path.join(root, 'claude-leaves');
  fs.writeFileSync(bin, `#!/bin/sh\nSID=\nwhile [ $# -gt 0 ]; do [ "$1" = --session-id ] && SID=$2; shift; done\nsleep 30 >/dev/null 2>&1 &\necho $! > "${pidOut}"\nmkdir -p apps/fake; echo x > apps/fake/index.html; git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake\necho "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"\n`, { mode: 0o755 });
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: bin, home });
  const final = await done;
  assert.equal(final.state, 'pending', final.note);
  const left = Number(fs.readFileSync(pidOut, 'utf8').trim());
  await until('the leftover went with the runner', () => !alive(left));
  assert.ok(!fs.existsSync(path.join(home, '.config', 'yolo', 'runners', rec.id)));

  const two = await start({ cwd: repo, request: 'v', by: 'launcher' });
  const hold = holdFile(root);
  const r2 = await run({ cwd: repo, id: two.id, by: 'launcher', claude: fakeClaude(root, { hold, exit: 3 }), home });
  const pid2 = await runnerPid(repo, two.id);
  transition(repo, getBuild(repo, two.id), { state: 'dropped', note: 'by hand' });
  release(hold);
  await r2.done;
  await until('the runner is gone', () => !alive(pid2));
  assert.deepEqual([getBuild(repo, two.id).state, getBuild(repo, two.id).note], ['dropped', 'by hand']);
});

test('stopRun and waitGone ignore the pids on the record', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'ignore' });
  after(() => { try { process.kill(-bystander.pid, 'SIGKILL'); } catch {} });
  for (const pid of [bystander.pid, -1, 0, 1]) {
    transition(repo, getBuild(repo, rec.id), { state: 'building', pid, agentPid: bystander.pid });
    assert.equal(stopRun(repo, rec.id, 'Stopped', { home }).note, 'Stopped');
    assert.equal(await waitGone(repo, rec.id, { cap: 50, home }), true);
  }
  assert.ok(alive(bystander.pid));
  const dir = path.join(home, '.config', 'yolo', 'runners');
  fs.mkdirSync(dir, { recursive: true });
  for (const junk of ['-1', '0', '1', 'x', '1.5', '']) {
    fs.writeFileSync(path.join(dir, rec.id), junk);
    assert.equal(runGroup(rec.id, { home }), null);
  }
  void root;
});

test('ready refuses to write over a record that changed while its tests ran', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  fs.writeFileSync(path.join(rec.worktree, 'x.txt'), 'x');
  execFileSync('git', ['-C', rec.worktree, 'add', '-A']);
  execFileSync('git', ['-C', rec.worktree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']);
  const going = ready({ cwd: repo, id: rec.id });
  transition(repo, getBuild(repo, rec.id), { state: 'failed', note: 'Stopped' });
  await assert.rejects(going, /changed while its tests ran/);
  assert.equal(getBuild(repo, rec.id).note, 'Stopped');
});

test('a run stamps the phases the countdown reads and records its test run', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  const { build, done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home });
  const final = await done;
  assert.equal(final.state, 'pending');
  assert.ok(Date.parse(final.phases.committing) >= Date.parse(build.started), 'no commit stamp');
  assert.ok(Date.parse(final.phases.testing) >= Date.parse(final.phases.committing), 'no test-run stamp');
  assert.ok(Date.parse(final.built) >= Date.parse(final.phases.testing));
  assert.ok(Number.isInteger(final.testSecs), `testSecs ${final.testSecs}`);
  const open = records(store, rec.id).filter((r) => r.state === 'building');
  assert.ok(open.some((r) => r.phases.committing), 'commit stamp came after the run');
  assert.ok(open.some((r) => r.phases.testing), 'test-run stamp came after the run');
});

test('a run the agent readied itself keeps its phase stamps', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { ready: rec.id }), home });
  const final = await done;
  assert.equal(final.state, 'pending');
  assert.ok(Date.parse(final.phases.committing) >= Date.parse(final.started));
  assert.ok(Number.isInteger(final.testSecs));
});

test('a link at the run log is refused, and nothing is appended through it', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  const target = path.join(root, 'target');
  fs.writeFileSync(target, 'keep\n');
  fs.mkdirSync(path.join(repo, 'gitdir', 'builds'), { recursive: true });
  fs.symlinkSync(target, path.join(repo, 'gitdir', 'builds', `${rec.id}.log`));
  await rejects(run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home }), /^run log .*ELOOP/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep\n');
  assert.equal(getBuild(repo, rec.id).state, 'failed');
});

test('the first run on a Mac records main, so a main moved during it stops the merge', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  const main = git(repo, 'rev-parse', 'main');
  const final = await (await run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home })).done;
  assert.equal(final.state, 'pending', final.note);
  assert.equal(trustedMain(repo, home), main);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'moved');
  await rejects(merge({ cwd: repo, id: rec.id, home }), /^main moved outside a merge/);
});
