import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, ready, drop, run, continueBuild, rebaseBuild, rebasePrompt, REBASE_TEXT, stopRun, getBuild } from '../host/build.mjs';
import { git, makeRepo, fakeClaude, holdFile, until, logOf, records, states, rejects, conflicted, fakeCodex } from './build-run-fixture.mjs';

test('run passes --model through', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'm' });
  const { done } = await run({ cwd: repo, id: rec.id, model: 'claude-haiku-5-5', claude: fakeClaude(root), home });
  await done;
  assert.match(logOf(repo, rec.id), /--model claude-haiku-5-5/);
});

test('a Claude Code too old for the fence is stopped before it works', async () => {
  const { root, repo, home } = makeRepo();
  const old = await start({ cwd: repo, request: 'old' });
  const { done } = await run({ cwd: repo, id: old.id, claude: fakeClaude(root, { init: '2.1.313', hold: holdFile(root) }), home });
  const rec = await done;
  assert.equal(rec.state, 'failed');
  assert.match(rec.note, /^Claude Code 2\.1\.313 cannot run builds safely/);
  const now = await start({ cwd: repo, request: 'now' });
  assert.equal((await (await run({ cwd: repo, id: now.id, claude: fakeClaude(root, { init: '2.1.314' }), home })).done).state, 'pending');
});

test('each build has its own npm cache, which goes with its worktree', async () => {
  const { root, repo, home } = makeRepo();
  const caches = [];
  for (const request of ['one', 'two']) {
    const rec = await start({ cwd: repo, request });
    assert.equal((await (await run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home })).done).state, 'pending');
    const cache = path.join(git(rec.worktree, 'rev-parse', '--absolute-git-dir').trim(), 'npm');
    assert.equal(fs.readFileSync(path.join(cache, 'seen'), 'utf8').trim(), cache);
    caches.push(cache);
    await drop({ cwd: repo, id: rec.id });
    assert.ok(!fs.existsSync(cache));
  }
  assert.notEqual(caches[0], caches[1]);
});

test('the building record names the model, effort and ask the run was given; the prompt follows ask', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'm' });
  await rejects(run({ cwd: repo, id: rec.id, effort: 'huge', claude: fakeClaude(root), home }), /--effort must be one of/);
  const { build, done } = await run({ cwd: repo, id: rec.id, model: 'sonnet', effort: 'high', ask: true, claude: fakeClaude(root), home });
  assert.deepEqual([build.model, build.effort, build.ask, build.question], ['sonnet', 'high', true, null]);
  const final = await done;
  assert.deepEqual([final.model, final.effort, final.ask], ['sonnet', 'high', true]);
  const log = logOf(repo, rec.id);
  assert.match(log, /--model sonnet --effort high/);
  assert.match(log, /ask once: end your turn with a final message that is one line `QUESTION: <question>`/);
  const next = await continueBuild({ cwd: repo, id: rec.id, text: 'more', claude: fakeClaude(root), home });
  assert.deepEqual([next.build.model, next.build.effort, next.build.ask], [null, null, true]);
  await next.done;
  await rejects(continueBuild({ cwd: repo, id: rec.id, text: 'more', effort: 'max!', claude: fakeClaude(root), home }), /--effort/);

  const plain = await start({ cwd: repo, request: 'p' });
  const p = await run({ cwd: repo, id: plain.id, claude: fakeClaude(root), home });
  assert.deepEqual([p.build.model, p.build.effort, p.build.ask], [null, null, false]);
  await p.done;
  assert.match(logOf(repo, plain.id), /Do not ask the owner questions\. Decide, and say what you decided in the changelog\./);
  assert.ok(!/--effort/.test(logOf(repo, plain.id)));
  void store;
});

test('a codex build stopped before it named a session takes the next send as a fresh start', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  const { done } = await run({ cwd: repo, id: rec.id, by: 'launcher', agent: 'codex', bin: fakeClaude(root, { hold: holdFile(root) }), home });
  await until('the agent pid', () => getBuild(repo, rec.id).agentPid);
  const stopped = stopRun(repo, rec.id, 'Stopped', { home });
  await done;
  assert.deepEqual([stopped.state, stopped.session, stopped.agent], ['failed', null, 'codex']);
  const codex = fakeCodex(root);
  const { build, done: d2 } = await continueBuild({ cwd: repo, id: rec.id, text: 'bigger buttons', by: 'launcher', bin: codex.file, home });
  assert.equal(build.agent, 'codex');
  assert.deepEqual(build.changes.map((c) => c.text), ['bigger buttons']);
  const final = await d2;
  assert.equal(final.state, 'pending', final.note || '');
  assert.equal(final.session, codex.thread);
  const a = codex.args();
  assert.ok(!a.includes('resume'), 'a fresh exec, not a resume');
  const prompt = a.slice(a.indexOf('--') + 1).join('\n');
  assert.ok(prompt.startsWith('tip splitter\n'));
  assert.match(prompt, /left no session to resume/);
  assert.match(prompt, /\n- bigger buttons\n/);
  const other = await start({ cwd: repo, request: 'dice', by: 'launcher' });
  const f = await (await run({ cwd: repo, id: other.id, by: 'launcher', agent: 'codex', bin: path.join(repo, 'no-such-codex'), home })).done;
  assert.deepEqual([f.state, f.session], ['failed', null]);
  const ok = await (await continueBuild({ cwd: repo, id: other.id, text: 'six sides', by: 'launcher', bin: fakeCodex(root).file, home })).done;
  assert.equal(ok.state, 'pending', ok.note || '');
});

test('rebase resumes the session with the conflict named, and the run ends pending on main', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await conflicted(repo, home, root);
  assert.equal(rec.state, 'needs-rebase');
  assert.equal(rec.note, 'conflicts with main in apps/one/index.html');
  const { build, done } = await rebaseBuild({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root, { rebase: true, work: false, ready: rec.id }), home });
  assert.equal(build.state, 'building');
  assert.equal(build.changes.at(-1).text, REBASE_TEXT);
  const final = await done;
  assert.equal(final.state, 'pending', final.note);
  const args = fs.readFileSync(path.join(root, 'rebase-args'), 'utf8').split('\0');
  assert.equal(args[args.indexOf('--resume') + 1], rec.session);
  assert.equal(args[args.indexOf('-p') + 1], rebasePrompt(rec));
  assert.match(rebasePrompt(rec), /conflicts with main in apps\/one\/index\.html/);
  assert.match(rebasePrompt(rec), /run `npm run test:build`/);
  assert.doesNotMatch(rebasePrompt(rec), /build\.mjs ready/);
  assert.ok(git(rec.worktree, 'merge-base', '--is-ancestor', 'main', 'HEAD') === '', 'branch is on main');
  assert.deepEqual(states(store, rec.id).slice(-3), ['needs-rebase', 'building', 'pending']);
});

test('rebase on a build with no session starts one, and refuses any other state', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await conflicted(repo, home, root, { session: false });
  assert.equal(rec.session, null);
  const { build, done } = await rebaseBuild({ cwd: repo, id: rec.id, claude: fakeClaude(root, { rebase: true, work: false, ready: rec.id }), home });
  assert.ok(build.session);
  const final = await done;
  assert.equal(final.state, 'pending', final.note);
  const args = fs.readFileSync(path.join(root, 'rebase-args'), 'utf8').split('\0');
  assert.equal(args[args.indexOf('--session-id') + 1], build.session);
  assert.equal(args.indexOf('--resume'), -1);
  await rejects(rebaseBuild({ cwd: repo, id: rec.id, claude: fakeClaude(root), home }), /is pending; rebase needs needs-rebase/);
  await rejects(rebaseBuild({ cwd: repo, id: rec.id, by: 'nobody', claude: fakeClaude(root), home }), /--by/);
});

test('a rebase whose agent never started is failed and still rebases', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await conflicted(repo, home, root, { session: false });
  const lost = await (await rebaseBuild({ cwd: repo, id: rec.id, claude: path.join(repo, 'no-such-claude'), home })).done;
  assert.equal(lost.state, 'failed');
  assert.equal(lost.changes.at(-1).text, REBASE_TEXT);
  const final = await (await rebaseBuild({ cwd: repo, id: rec.id, claude: fakeClaude(root, { rebase: true, work: false, ready: rec.id }), home })).done;
  assert.equal(final.state, 'pending', final.note);
});

test('a codex run: exec --json under the fence profile, its own session recorded, then a resume', async () => {
  const { root, repo, home, store } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  const codex = fakeCodex(root);
  const { build, done } = await run({ cwd: repo, id: rec.id, by: 'launcher', agent: 'codex', bin: codex.file, home });
  assert.equal(build.agent, 'codex');
  assert.equal(build.session, null, 'codex names its session once it runs');
  const final = await done;
  assert.equal(final.state, 'pending');
  assert.equal(final.session, codex.thread);
  assert.ok(records(store, rec.id).some((r) => r.state === 'building' && r.session === codex.thread), 'the session is on the record while the run is in flight');
  assert.equal(final.agent, 'codex');
  assert.ok(final.phases.committing && final.phases.testing, 'codex events stamp the phases');
  const a = codex.args();
  assert.deepEqual(a.slice(0, 3), ['exec', '--json', '--ignore-user-config']);
  assert.ok(!a.includes('resume'));
  for (const f of ['apps', 'plugins', 'computer_use', 'browser_use']) assert.equal(a[a.indexOf(f) - 1], '--disable', f);
  assert.ok(a.includes('default_permissions="yolo_fence"'));
  assert.ok(a.includes('approval_policy="never"'));
  const table = a.find((x) => x.startsWith('permissions.yolo_fence.filesystem='));
  assert.ok(table.includes(`${JSON.stringify(path.join(repo, 'apps'))}="read"`), 'the checkout code is read-only');
  assert.ok(table.includes(`${JSON.stringify(git(rec.worktree, 'rev-parse', '--absolute-git-dir'))}="write"`), 'the worktree git dir is writable');
  assert.ok(table.includes('"~/.ssh"="deny"'));
  const dash = a.indexOf('--');
  assert.equal(a[dash + 1], 'tip splitter', 'the prompt follows --');
  assert.ok(!a.slice(0, dash).some((x) => x === '--settings' || x === '-p'), 'no claude flags');

  const again = fakeCodex(root, { thread: codex.thread });
  const second = await (await continueBuild({ cwd: repo, id: rec.id, text: 'bigger buttons', by: 'launcher', bin: again.file, home })).done;
  assert.equal(second.state, 'pending');
  assert.equal(second.agent, 'codex');
  const b = again.args();
  assert.deepEqual(b.slice(0, 3), ['exec', 'resume', '--json']);
  const at = b.indexOf('--');
  assert.equal(b[at + 1], codex.thread);
  assert.equal(b[at + 2], 'bigger buttons');
});

test('a codex run spawns the real path of a codex that PATH reaches by a link', async () => {
  const { root, repo, home } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  const codex = fakeCodex(root);
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(codex.file, path.join(bin, 'codex'));
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  try {
    const final = await (await run({ cwd: repo, id: rec.id, by: 'launcher', agent: 'codex', bin: 'codex', home })).done;
    assert.equal(final.state, 'pending');
  } finally { process.env.PATH = PATH; }
  assert.equal(codex.zero(), fs.realpathSync(codex.file));
  assert.equal(codex.args()[0], 'exec');
});
