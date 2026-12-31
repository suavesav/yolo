import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, run, continueBuild, retryBuild, retryPrompt, stopRun, getBuild, runGroup, waitGone } from '../host/build.mjs';
import { buildMjs, merge, git, write, makeRepo, fakeClaude, holdFile, release, WAIT, until, logOf, states, rejects, forgetfulClaude } from './build-run-fixture.mjs';

test('a run with questions off that ends on a question is tested as an ordinary run, and its note says what it asked', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'colors', by: 'launcher' });
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { ask: true }), home });
  const final = await done;
  assert.equal(final.state, 'pending', final.note);
  assert.equal(final.question, null);
  assert.equal(final.note, 'the agent asked: Which color?; ask is off');
  const b = await start({ cwd: repo, request: 'more colors', by: 'launcher' });
  const failed = await (await run({ cwd: repo, id: b.id, by: 'launcher', claude: fakeClaude(root, { ask: true, failing: true }), home })).done;
  assert.equal(failed.state, 'failed');
  assert.match(failed.note, /^tests failed in [\s\S]*\nthe agent asked: Which color\?; ask is off$/);
});

test('a run that may ask and ends on a question with an option past the limit asks, after a commit and a preface', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'days', by: 'launcher' });
  const message = `Committed the field.\n\n- **one** thing\n\nQUESTION: What should I fix?\nOPTION: ${'a'.repeat(81)}\nOPTION: Nothing`;
  const final = await (await run({ cwd: repo, id: rec.id, by: 'launcher', ask: true, claude: fakeClaude(root, { ask: message, failing: true }), home })).done;
  assert.equal(final.state, 'asking', final.note);
  assert.equal(final.question.q, 'What should I fix?');
  assert.deepEqual(final.question.options, [`${'a'.repeat(79)}…`, 'Nothing']);
  assert.deepEqual(states(store, rec.id), ['requested', 'building', 'asking']);
});

test('a run that asks ends asking; continue answers it, clears the question and ends pending', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'colors', by: 'launcher' });
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', ask: true, claude: fakeClaude(root, { ask: true, work: false }), home });
  const asked = await done;
  assert.equal(asked.state, 'asking');
  assert.equal(asked.question.q, 'Which color?');
  await rejects(merge({ cwd: repo, id: rec.id }), /is asking/);
  const { build, done: d2 } = await continueBuild({ cwd: repo, id: rec.id, text: 'Red', by: 'launcher', claude: fakeClaude(root), home });
  assert.equal(build.state, 'building');
  assert.equal(build.question, null);
  assert.equal(build.changes.at(-1).text, 'Red');
  assert.equal(asked.pid, null);
  const final = await d2;
  assert.equal(final.state, 'pending', final.note);
  assert.equal(final.question, null);
  assert.match(logOf(repo, rec.id), /-p Answer to your question: Red\n\nCommit as you go\./);
  assert.deepEqual(states(store, rec.id), ['requested', 'building', 'asking', 'building', 'pending']);
});

test('a continue that fails to spawn keeps the session it was to resume', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  const first = await (await run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home })).done;
  const { done } = await continueBuild({ cwd: repo, id: rec.id, text: 'go', claude: path.join(repo, 'no-such-claude'), home });
  const final = await done;
  assert.equal(final.state, 'failed');
  assert.match(final.note, /spawn .*no-such-claude/);
  assert.equal(final.session, first.session);
  const again = await (await continueBuild({ cwd: repo, id: rec.id, text: 'go', claude: fakeClaude(root), home })).done;
  assert.equal(again.state, 'pending');
});

test('retry resumes a failed run with the failure and the last message, adding no entry', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x', by: 'launcher' });
  const first = await (await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home })).done;
  const failed = await (await continueBuild({ cwd: repo, id: rec.id, text: 'bigger buttons', by: 'launcher', claude: fakeClaude(root, { exit: 1, work: false }), home })).done;
  assert.equal(failed.state, 'failed');
  const next = crypto.randomUUID();
  const { build, done } = await retryBuild({ cwd: repo, id: rec.id, model: 'opus', by: 'launcher', claude: fakeClaude(root, { session: next }), home });
  assert.equal(build.state, 'building');
  assert.equal(build.note, null);
  assert.deepEqual(build.changes.map((c) => c.text), ['bigger buttons'], 'no new entry');
  const final = await done;
  assert.equal(final.state, 'pending');
  assert.equal(final.session, next);
  assert.equal(final.model, 'opus');
  const last = logOf(repo, rec.id).split('\n--- ').pop();
  assert.match(last, new RegExp(`--resume ${first.session}`));
  assert.match(last, /-p The last run failed:\nagent exited 1\nboom\n\nRetry the last message: bigger buttons\n/);
  assert.equal(states(store, rec.id).filter((s) => s === 'failed').length, 1);
});

test('retry of a run that never got its agent starts it under a new session', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  const failed = await (await run({ cwd: repo, id: rec.id, by: 'launcher', ask: true, claude: path.join(repo, 'no-such-claude'), home })).done;
  assert.equal(failed.state, 'failed');
  assert.equal(failed.session, null);
  const final = await (await retryBuild({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home })).done;
  assert.equal(final.state, 'pending');
  assert.match(final.session, /^[0-9a-f-]{36}$/);
  assert.deepEqual(final.changes, []);
  const last = logOf(repo, rec.id).split('\n--- ').pop();
  assert.match(last, new RegExp(`--session-id ${final.session}`));
  assert.match(last, /-p tip splitter\n/);
  assert.match(last, /ask once: end your turn/);
});

test('retry of a stopped first run whose session was never saved starts it again', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  const { build, done } = await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { hold: holdFile(root) }), home });
  await until('the agent pid', () => getBuild(repo, rec.id).agentPid);
  stopRun(repo, rec.id, 'Stopped', { home });
  await done;
  const final = await (await retryBuild({ cwd: repo, id: rec.id, by: 'launcher', claude: forgetfulClaude(root), home })).done;
  assert.equal(final.state, 'pending', final.note || '');
  assert.notEqual(final.session, build.session);
  const runs = logOf(repo, rec.id).split('\n--- ').slice(-2);
  assert.match(runs[0], /-p The owner stopped the last run before it finished\.\n\nRetry the request this build started with\./);
  assert.match(runs[1], /-p tip splitter\n/);
  assert.match(runs[1], /left no session to resume[\s\S]*git log refs\/heads\/main\.\.HEAD/, 'the worktree may hold the stopped run\'s commits');
  assert.doesNotMatch(runs[1], /Since the request/, 'no follow-ups to list');
});

test('retry refuses a build that has not failed', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  await (await run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home })).done;
  await rejects(retryBuild({ cwd: repo, id: rec.id, claude: fakeClaude(root), home }), /retry needs failed/);
  assert.equal(retryPrompt({ note: null, changes: [] }).split('\n')[0], 'The last run failed:');
});

test('continue resumes the recorded session, records the new session id, and ends in ready', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x', by: 'launcher' });
  const first = await (await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home })).done;
  const next = crypto.randomUUID();
  const { build, done } = await continueBuild({ cwd: repo, id: rec.id, text: 'bigger buttons', by: 'launcher', claude: fakeClaude(root, { session: next }), home });
  assert.equal(build.state, 'building');
  assert.equal(build.built, null);
  assert.ok(Date.parse(build.started) >= Date.parse(first.built));
  assert.equal(build.changes.length, 1);
  assert.equal(build.changes[0].text, 'bigger buttons');
  assert.ok(!Number.isNaN(Date.parse(build.changes[0].at)));
  const final = await done;
  assert.equal(final.state, 'pending');
  assert.equal(final.session, next);
  assert.equal(final.started, build.started);
  assert.deepEqual(final.changes, build.changes);
  assert.deepEqual(states(store, rec.id).slice(-3), ['building', 'building', 'pending']);
  const log = logOf(repo, rec.id);
  assert.match(log, new RegExp(`--resume ${first.session}`));
  assert.match(log, /-p bigger buttons\n\nCommit as you go\. Before you finish, run `npm run test:build`/);
  assert.match(log, /Do not rebase or merge main in: the merge on the host brings it in\. If a rebase or merge is in progress, abort it first \(`git rebase --abort` or `git merge --abort`\)\./);
  assert.doesNotMatch(log.split('bigger buttons')[1], /build\.mjs ready/);
  assert.ok(!/--session-id/.test(log.split('--resume')[1]));
  const third = await (await continueBuild({ cwd: repo, id: rec.id, text: '  and a title  ', by: 'launcher', claude: fakeClaude(root), home })).done;
  assert.deepEqual(third.changes.map((c) => c.text), ['bigger buttons', 'and a title']);
});

test('continue refuses an empty follow-up, a building build, a closed build, and one with no session', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  await rejects(continueBuild({ cwd: repo, id: rec.id, text: ' ', home }), /needs a follow-up/);
  await rejects(continueBuild({ cwd: repo, id: rec.id, text: 'go', home }), /no session/);
  const hold = holdFile(root);
  const { done } = await run({ cwd: repo, id: rec.id, claude: fakeClaude(root, { hold }), home });
  await rejects(continueBuild({ cwd: repo, id: rec.id, text: 'go', home }), /is building/);
  release(hold);
  await done;
  const solo = await start({ cwd: repo, request: 'y', by: 'solo' });
  write(solo.worktree, 'apps/y/index.html', 'y');
  git(solo.worktree, 'add', '-A');
  git(solo.worktree, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'y');
  await ready({ cwd: repo, id: solo.id });
  await rejects(continueBuild({ cwd: repo, id: solo.id, text: 'go', home }), /no session/);
});

test('continue works on a failed build', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x' });
  await (await run({ cwd: repo, id: rec.id, claude: fakeClaude(root, { exit: 1 }), home })).done;
  const { done } = await continueBuild({ cwd: repo, id: rec.id, text: 'fix it', claude: fakeClaude(root), home });
  assert.equal((await done).state, 'pending');
});

test('a send after a stop that left no conversation starts the build again under a new session', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'log the time of each set', by: 'launcher' });
  const { build, done } = await run({ cwd: repo, id: rec.id, by: 'launcher', ask: true, claude: fakeClaude(root, { hold: holdFile(root) }), home });
  await until('the agent pid', () => getBuild(repo, rec.id).agentPid);
  const stopped = stopRun(repo, rec.id, 'Stopped', { home });
  assert.equal(stopped.session, build.session);
  await done;
  const next = await continueBuild({ cwd: repo, id: rec.id, text: 'infer supersets from it', model: 'opus', by: 'launcher', claude: forgetfulClaude(root), home });
  assert.equal(next.build.session, build.session, 'the resume is tried first');
  const final = await next.done;
  assert.equal(final.state, 'pending', final.note || '');
  assert.notEqual(final.session, build.session);
  assert.match(final.session, /^[0-9a-f-]{36}$/);
  assert.deepEqual(final.changes.map((c) => c.text), ['infer supersets from it']);
  assert.equal(states(store, rec.id).filter((s) => s === 'failed').length, 1, 'only the stop failed it');
  const log = logOf(repo, rec.id);
  const runs = log.split('\n--- ').slice(-2);
  assert.match(runs[0], new RegExp(`--resume ${build.session}`));
  assert.match(runs[0], /No conversation found with session ID/);
  assert.match(runs[1], new RegExp(`--session-id ${final.session} --model opus`));
  assert.match(runs[1], /-p log the time of each set\n/);
  assert.match(runs[1], /This is yolo build .* already started/);
  assert.match(runs[1], /left no session to resume/);
  assert.match(runs[1], /\n- infer supersets from it\n/);
  assert.match(runs[1], /ask once: end your turn/, 'the build still may ask');
  const third = await (await continueBuild({ cwd: repo, id: rec.id, text: 'and circuits', by: 'launcher', claude: fakeClaude(root), home })).done;
  assert.equal(third.state, 'pending');
  assert.match(logOf(repo, rec.id).split('\n--- ').pop(), new RegExp(`--resume ${final.session}`));
});

test('a resume whose event stream quotes the words and fails for another reason keeps its session', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x', by: 'launcher' });
  const first = await (await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home })).done;
  const quoter = path.join(root, 'claude-quoter');
  fs.writeFileSync(quoter, `#!/bin/sh
printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"The docs say: No conversation found with session ID: abc"}]}}'
echo boom >&2
exit 1
`, { mode: 0o755 });
  const final = await (await continueBuild({ cwd: repo, id: rec.id, text: 'quote the error', by: 'launcher', claude: quoter, home })).done;
  assert.equal(final.state, 'failed');
  assert.match(final.note, /agent exited 1\nboom/);
  assert.equal(final.session, first.session, 'the session is kept');
  assert.equal(logOf(repo, rec.id).split('\n--- ').length - 1, 2, 'no restart');
});

test('a resume that fails for another reason fails the build and keeps its session', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'x', by: 'launcher' });
  const first = await (await run({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home })).done;
  const final = await (await continueBuild({ cwd: repo, id: rec.id, text: 'more', by: 'launcher', claude: fakeClaude(root, { exit: 1, work: false }), home })).done;
  assert.equal(final.state, 'failed');
  assert.match(final.note, /agent exited 1\nboom/);
  assert.equal(final.session, first.session);
  assert.equal(logOf(repo, rec.id).split('\n--- ').length - 1, 2, 'no second attempt');
});

test('a follow-up kills what the last run left behind', async () => {
  const { repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'u', by: 'launcher' });
  const left = spawn(process.execPath, ['-e', 'require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" }); setTimeout(() => process.exit(0), 300)'], { detached: true, stdio: 'ignore' });
  after(() => { try { process.kill(-left.pid, 'SIGKILL'); } catch {} });
  const dir = path.join(home, '.config', 'yolo', 'runners');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, rec.id), String(left.pid));
  assert.equal(runGroup(rec.id, { home }), left.pid);
  assert.equal(await waitGone(repo, rec.id, { cap: WAIT, home }), true, 'the runner exited by itself');
  assert.equal(runGroup(rec.id, { home }), null, 'and its leftover is gone');
  assert.ok(!fs.existsSync(path.join(dir, rec.id)), 'the pid file goes once its run is gone');
  const stuck = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'ignore' });
  after(() => { try { process.kill(-stuck.pid, 'SIGKILL'); } catch {} });
  fs.writeFileSync(path.join(dir, rec.id), String(stuck.pid));
  assert.equal(await waitGone(repo, rec.id, { cap: 200, home }), false);
  assert.equal(runGroup(rec.id, { home }), null);
});

test('cli run and continue print the final state', () => {
  const { root, repo, home } = makeRepo();
  const env = { ...process.env, YOLO_CLAUDE: fakeClaude(root), HOME: home };
  const cli = (...args) => spawnSync(process.execPath, [buildMjs, ...args], { cwd: repo, encoding: 'utf8', env });
  const id = cli('start', '--request', 'cli run').stdout.trim();
  const r = cli('run', id);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `${id} pending`);
  const c = cli('continue', id, 'more');
  assert.equal(c.status, 0, c.stderr);
  assert.equal(c.stdout.trim(), `${id} pending`);
  const bad = spawnSync(process.execPath, [buildMjs, 'continue', id, 'x'], { cwd: repo, encoding: 'utf8', env: { ...env, YOLO_CLAUDE: fakeClaude(root, { exit: 2 }) } });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /failed\nagent exited 2/);
});
