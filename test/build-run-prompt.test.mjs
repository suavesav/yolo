import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lastMessage, parseQuestion } from '../host/buildlog.mjs';
import { buildBrief, writeOwnerBrief, OWNER_HEADING } from '../host/brief.mjs';
import { start, ready, run, continueBuild, restartPrompt, retryBuild, rebaseBuild, rebasePrompt, REBASE_TEXT, transition, getBuild, composePrompt, childEnv, question, saveAttach, attachDir, attachFiles } from '../host/build.mjs';
import { git, write, REPO_ROOT, makeRepo, fakeClaude, logOf, rejects, conflicted, forgetfulClaude, fakeCodex } from './build-run-fixture.mjs';

test('composePrompt carries the request, the id, the conventions and the ready command', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter' });
  const p = composePrompt(rec, { repoDir: REPO_ROOT });
  assert.ok(p.startsWith('tip splitter\n'));
  assert.match(p, /apps\/<slug>\/icon\.svg, a line drawing on a 24 by 24 grid/);
  assert.match(p, /#f0ad1f, #6fb7ff, #5fd39b, #ff8f7a, #c7a4ff/);
  assert.match(p, /DESIGN\.md is how an app looks and behaves\. Read it before writing any UI\./);
  assert.match(p, /If the request is to remove an app, delete its folder and its tests\./);
  assert.match(p, new RegExp(`build ${rec.id} on branch build/tip-splitter`));
  assert.match(p, /apps\/<slug>\//);
  assert.match(p, /tests in apps\/<slug>\/test\/\*\.test\.mjs and its changelog entries in apps\/<slug>\/changelog\//);
  assert.match(p, /No em dashes/);
  assert.match(p, /run `npm run test:build`/);
  assert.doesNotMatch(p, /build\.mjs ready/);
  assert.match(p, /\nDo not ask the owner questions\./);
  const a = composePrompt(rec, { ask: true, repoDir: REPO_ROOT });
  assert.ok(a.includes('one line `QUESTION: <question>` and then up to four lines `OPTION: <choice>`, nothing else. The answer arrives as your next message. Ask only when a wrong guess would waste the build.'));
  assert.ok(!a.includes('Do not ask'));
  assert.doesNotMatch(a, /build\.mjs ask/);
});

test('composePrompt names each attached file after the request and a blank line', async () => {
  const { repo } = makeRepo();
  const rec = await start({ cwd: repo, request: 'tip splitter' });
  const p = composePrompt(rec, { attach: ['/a/x.jpg', '/a/y.png'], repoDir: REPO_ROOT });
  assert.ok(p.startsWith('tip splitter\n\nAttached file (read it): /a/x.jpg\nAttached file (read it): /a/y.png\n\nThis is yolo build'), p.slice(0, 200));
  assert.doesNotMatch(composePrompt(rec, { repoDir: REPO_ROOT }), /Attached file/);
});

test('run sends the main checkout\'s brief, not the worktree\'s, with the owner\'s notes, and records its hash', async () => {
  const { root, repo, home } = makeRepo();
  write(repo, 'docs/BUILD-BRIEF.md', 'MAIN CORE\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'brief');
  const rec = await start({ cwd: repo, request: 'tip splitter' });
  write(rec.worktree, 'docs/BUILD-BRIEF.md', 'WORKTREE CORE\n');
  writeOwnerBrief('Use km.', { home });
  const { build, done } = await run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home });
  const brief = buildBrief({ repoDir: repo, home });
  assert.equal(brief.text, `MAIN CORE\n\n${OWNER_HEADING}\n\nUse km.`);
  assert.equal(build.brief, brief.hash);
  await done;
  assert.equal(getBuild(repo, rec.id).brief, brief.hash);
  const log = logOf(repo, rec.id);
  assert.match(log, /MAIN CORE/);
  assert.ok(!log.includes('WORKTREE CORE'));
  assert.ok(log.includes(`${OWNER_HEADING}\n\nUse km.`));
  assert.equal(brief.hash, crypto.createHash('sha256').update(brief.text).digest('hex'));
  assert.ok(composePrompt(rec, { repoDir: repo, home }).endsWith(`\n\n${brief.text}`));
});

test('run refuses a checkout whose build brief is missing or a link, and fails the build; composePrompt needs the checkout', async () => {
  const { root, repo, home } = makeRepo();
  fs.rmSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'));
  git(repo, 'commit', '-qam', 'no brief');
  const rec = await start({ cwd: repo, request: 'tip splitter' });
  await rejects(run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home }), /^no build brief: .*docs\/BUILD-BRIEF\.md is missing or unreadable$/);
  assert.equal(getBuild(repo, rec.id).state, 'failed');
  assert.match(getBuild(repo, rec.id).note, /no build brief/);
  const secret = path.join(root, 'secret');
  fs.writeFileSync(secret, 'host token');
  fs.symlinkSync(secret, path.join(repo, 'docs', 'BUILD-BRIEF.md'));
  const next = await start({ cwd: repo, request: 'other thing' });
  await rejects(run({ cwd: repo, id: next.id, claude: fakeClaude(root), home }), /no build brief/);
  assert.throws(() => composePrompt(rec), /composePrompt needs the main checkout/);
});

test('run and continue: each names its own attachments, the record keeps them on its entry, a missing one is dropped', async () => {
  const { root, repo, home } = makeRepo();
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
  const a = saveAttach(repo, 'jpg', jpg);
  const b = saveAttach(repo, 'jpg', jpg);
  const gone = saveAttach(repo, 'jpg', jpg);
  const dir = attachDir(repo);
  fs.rmSync(path.join(dir, gone));
  const rec = await start({ cwd: repo, request: 'tip splitter' });
  const { build, done } = await run({ cwd: repo, id: rec.id, attach: [a, gone], claude: fakeClaude(root), home });
  assert.deepEqual(build.attach, [a]);
  assert.equal((await done).state, 'pending');
  const log = logOf(repo, rec.id);
  assert.ok(log.includes(`tip splitter\n\nAttached file (read it): ${path.join(dir, a)}\n\nThis is yolo build`));
  assert.ok(!log.includes(gone));
  const second = await (await continueBuild({ cwd: repo, id: rec.id, text: 'more', attach: [b], claude: fakeClaude(root), home })).done;
  assert.equal(second.state, 'pending');
  assert.deepEqual(second.attach, [a]);
  assert.deepEqual(second.changes.map((c) => c.attach), [[b]]);
  const last = logOf(repo, rec.id).split('\n--- ').at(-1);
  assert.ok(last.includes(`more\n\nAttached file (read it): ${path.join(dir, b)}\n\nCommit as you go`));
  assert.ok(!last.includes(a));
  const third = await (await continueBuild({ cwd: repo, id: rec.id, text: 'again', claude: fakeClaude(root), home })).done;
  assert.ok(!('attach' in third.changes.at(-1)));
  assert.doesNotMatch(logOf(repo, rec.id).split('\n--- ').at(-1), /Attached file/);
  const other = await start({ cwd: repo, request: 'other thing' });
  for (const bad of [['../x.jpg'], 'x', [a, a, a, a, a]]) await rejects(run({ cwd: repo, id: other.id, attach: bad, claude: fakeClaude(root), home }), /bad attach/);
  assert.equal(getBuild(repo, other.id).state, 'requested');
});

test('saveAttach writes 0600 under a 0700 directory and never through a name already there', () => {
  const { root, repo } = makeRepo();
  const id = saveAttach(repo, 'png', Buffer.from('x'));
  assert.match(id, /^[a-f0-9]{16}\.png$/);
  const dir = attachDir(repo);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, id)).mode & 0o777, 0o600);
  const target = path.join(root, 'target');
  fs.writeFileSync(target, 'keep');
  fs.symlinkSync(target, path.join(dir, '0123456789abcdef.jpg'));
  assert.throws(() => saveAttach(repo, 'jpg', Buffer.from('evil'), { id: '0123456789abcdef.jpg' }), /EEXIST/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
  assert.throws(() => attachFiles(repo, ['0123456789abcdef.jpg']), /bad attach/);
  assert.deepEqual(attachFiles(repo, ['0123456789abcdef.jpg'], { drop: true }), []);
});

test('question: what a final message asks, or null', () => {
  const q = question(parseQuestion('QUESTION: Which color?\nOPTION: Red\n\nOPTION:  Blue \n'));
  assert.equal(q.q, 'Which color?');
  assert.deepEqual(q.options, ['Red', 'Blue']);
  assert.ok(!Number.isNaN(Date.parse(q.at)));
  assert.deepEqual(question(parseQuestion('QUESTION: Which?')).options, []);
  for (const m of ['', 'Done.', 'QUESTION:', 'question: which?', 'The QUESTION: is open']) assert.equal(question(parseQuestion(m)), null, m);
  const loose = question(parseQuestion('I need one decision first.\n\n**QUESTION:** Which color?\n- OPTION: Red\n- `OPTION: Blue`\nThanks.'));
  assert.deepEqual([loose.q, loose.options], ['Which color?', ['Red', 'Blue']]);
  assert.equal(question(parseQuestion('```\nQUESTION: Which?\n```')).q, 'Which?');
  assert.deepEqual(question({ q: 'Which?', options: ['a\u0007b', '\u0007'] }).options, ['a b']);
  assert.equal(question({ q: 'Wh\u0000ich?', options: [] }).q, 'Wh ich?');
  const long = question(parseQuestion(`QUESTION: ${'x'.repeat(501)}`));
  assert.equal(long.q.length, 500);
  assert.ok(long.q.endsWith('x…'));
  assert.deepEqual(question(parseQuestion('QUESTION: Which?\nOPTION: a\nOPTION: b\nOPTION: c\nOPTION: d\nOPTION: e')).options, ['a', 'b', 'c', 'd']);
  const cut = question(parseQuestion(`QUESTION: Which?\nOPTION: ${'x'.repeat(81)}\nOPTION: ${'y'.repeat(80)}`)).options;
  assert.deepEqual(cut.map((o) => o.length), [80, 80]);
  assert.ok(cut[0].endsWith('…') && !cut[1].endsWith('…'));
  const real = question(parseQuestion([
    'The days field is in and committed.', '', '- **countdowns** app.js uses innerHTML', '- **hello** has no landscape layout', '',
    'QUESTION: npm test has failures from before this change (countdowns innerHTML, plus no landscape or reduced-motion styles in countdowns and hello). What should I fix?',
    'OPTION: Fix all of them in both apps, including adding landscape layouts',
    'OPTION: Fix only countdowns (innerHTML, reduced-motion, landscape) and leave hello failing',
    'OPTION: Fix only the countdowns innerHTML and leave the style failures',
    'OPTION: Leave them all; ship just the days field',
  ].join('\n')));
  assert.match(real.q, /^npm test has failures.*What should I fix\?$/);
  assert.equal(real.options.length, 4);
  assert.equal(real.options[1], `${'Fix only countdowns (innerHTML, reduced-motion, landscape) and leave hello failing'.slice(0, 79)}…`);
  assert.equal(real.options[1].length, 80);
  const claude = '{"type":"assistant","message":{"content":[{"type":"text","text":"first"}]}}\nnot json\n{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"},{"type":"text","text":"QUESTION: A?\\nOPTION: x"}]}}\n{"type":"result","result":"ignored"}';
  assert.equal(lastMessage(claude), 'QUESTION: A?\nOPTION: x');
  assert.equal(lastMessage('{"type":"item.completed","item":{"type":"agent_message","text":"QUESTION: B?"}}\n{"type":"turn.completed"}'), 'QUESTION: B?');
  assert.equal(lastMessage(''), '');
});

test('a no-session retry names the request\'s and every follow-up\'s attachments', async () => {
  const { root, repo, home } = makeRepo();
  const ids = [];
  for (const n of [1, 2, 3]) ids.push(saveAttach(repo, 'jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, n])));
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  await (await run({ cwd: repo, id: rec.id, by: 'launcher', attach: [ids[0]], claude: fakeClaude(root), home })).done;
  await (await continueBuild({ cwd: repo, id: rec.id, text: 'second', attach: [ids[1]], by: 'launcher', claude: fakeClaude(root), home })).done;
  const failed = await (await continueBuild({ cwd: repo, id: rec.id, text: 'third', attach: [ids[2]], by: 'launcher', claude: path.join(repo, 'no-such-claude'), home })).done;
  assert.equal(failed.state, 'failed');
  transition(repo, failed, { session: null });
  const final = await (await retryBuild({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home })).done;
  assert.equal(final.state, 'pending', final.note || '');
  const last = logOf(repo, rec.id).split('\n--- ').pop();
  assert.match(last, new RegExp(`--session-id ${final.session}`));
  for (const id of ids) assert.ok(last.includes(id), `names ${id}`);
  assert.match(last, /\n- second\n- third\n/);
});

test('a rebase that starts a session sends the brief and records its hash; a resume does not; an empty core refuses', async () => {
  const { root, repo, home } = makeRepo();
  writeOwnerBrief('Rebase notes.', { home });
  const brief = buildBrief({ repoDir: repo, home });
  const rec = await conflicted(repo, home, root, { session: false });
  const { build, done } = await rebaseBuild({ cwd: repo, id: rec.id, claude: fakeClaude(root, { rebase: true, work: false, ready: rec.id }), home });
  assert.equal(build.brief, brief.hash);
  assert.equal((await done).state, 'pending');
  const args = fs.readFileSync(path.join(root, 'rebase-args'), 'utf8').split('\0');
  const sent = args[args.indexOf('-p') + 1];
  assert.equal(sent, rebasePrompt(rec, { brief }));
  assert.ok(sent.startsWith(rebasePrompt(rec)));
  assert.ok(sent.endsWith(`\n\n${brief.text}`));
  assert.ok(sent.includes(`${OWNER_HEADING}\n\nRebase notes.`));

  const b = makeRepo();
  const other = await conflicted(b.repo, b.home, b.root);
  const before = getBuild(b.repo, other.id).brief;
  writeOwnerBrief('Later notes.', { home: b.home });
  const later = buildBrief({ repoDir: b.repo, home: b.home });
  const r = await rebaseBuild({ cwd: b.repo, id: other.id, claude: forgetfulClaude(b.root), home: b.home });
  assert.equal(r.build.brief, before, 'a resume sends no brief');
  await r.done;
  assert.equal(getBuild(b.repo, other.id).brief, later.hash);
  const runs = logOf(b.repo, other.id).split('\n--- ').slice(-2);
  assert.match(runs[0], /--resume /);
  assert.ok(!runs[0].includes('Later notes.'));
  assert.ok(runs[1].includes(`${OWNER_HEADING}\n\nLater notes.`));

  const c = makeRepo();
  const third = await conflicted(c.repo, c.home, c.root, { session: false });
  fs.rmSync(path.join(c.repo, 'docs', 'BUILD-BRIEF.md'));
  await rejects(rebaseBuild({ cwd: c.repo, id: third.id, claude: fakeClaude(c.root), home: c.home }), /^no build brief: /);
  assert.equal(getBuild(c.repo, third.id).state, 'needs-rebase');
});

test('the child PATH starts with node and has ~/.local/bin once, where claude installs', () => {
  const dirs = childEnv().PATH.split(':');
  assert.equal(dirs[0], path.dirname(process.execPath));
  assert.equal(dirs.filter((d) => d === path.join(os.homedir(), '.local', 'bin')).length, 1);
  assert.ok(dirs.includes('/usr/bin'));
});

test('a retry and a fresh-session fallback send the brief with the owner\'s notes and record its hash; an empty core refuses both', async () => {
  const { root, repo, home } = makeRepo();
  write(repo, 'docs/BUILD-BRIEF.md', 'MAIN CORE\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'brief');
  const rec = await start({ cwd: repo, request: 'tip splitter', by: 'launcher' });
  writeOwnerBrief('First notes.', { home });
  const failed = await (await run({ cwd: repo, id: rec.id, by: 'launcher', claude: path.join(repo, 'no-such-claude'), home })).done;
  assert.deepEqual([failed.state, failed.session], ['failed', null]);
  const first = buildBrief({ repoDir: repo, home });
  assert.equal(failed.brief, first.hash);

  writeOwnerBrief('Second notes.', { home });
  const second = buildBrief({ repoDir: repo, home });
  const { build, done } = await retryBuild({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home });
  assert.equal(build.brief, second.hash);
  const retried = await done;
  assert.equal(retried.state, 'pending', retried.note || '');
  assert.equal(retried.brief, second.hash);
  const last = logOf(repo, rec.id).split('\n--- ').pop();
  assert.ok(last.includes(`MAIN CORE\n\n${OWNER_HEADING}\n\nSecond notes.`));

  writeOwnerBrief('Third notes.', { home });
  const third = buildBrief({ repoDir: repo, home });
  const sent = await continueBuild({ cwd: repo, id: rec.id, text: 'bigger buttons', by: 'launcher', claude: forgetfulClaude(root), home });
  assert.equal(sent.build.brief, second.hash, 'a resume sends no brief, so the record keeps the last one sent');
  const fellBack = await sent.done;
  assert.equal(fellBack.state, 'pending', fellBack.note || '');
  assert.equal(fellBack.brief, third.hash);
  const runs = logOf(repo, rec.id).split('\n--- ').slice(-2);
  assert.match(runs[0], /--resume /);
  assert.ok(!runs[0].includes('MAIN CORE'));
  assert.ok(runs[1].includes(`MAIN CORE\n\n${OWNER_HEADING}\n\nThird notes.`));
  assert.match(runs[1], /left no session to resume[\s\S]*\n- bigger buttons\n/);

  fs.rmSync(path.join(repo, 'docs', 'BUILD-BRIEF.md'));
  await rejects(continueBuild({ cwd: repo, id: rec.id, text: 'more', by: 'launcher', claude: fakeClaude(root), home }), /^no build brief: /);
  transition(repo, getBuild(repo, rec.id), { state: 'failed', note: 'boom' });
  await rejects(retryBuild({ cwd: repo, id: rec.id, by: 'launcher', claude: fakeClaude(root), home }), /^no build brief: /);
  assert.equal(getBuild(repo, rec.id).state, 'failed');
});

test('restartPrompt: the request, then every follow-up, the answer naming its question', () => {
  const rec = { id: 'tip-1a2b', branch: 'build/tip', request: 'tip splitter', ask: true, changes: [{ text: 'round up' }, { text: REBASE_TEXT }], question: { q: 'Which color?', options: ['Red', 'Blue'] } };
  const p = restartPrompt(rec, { text: 'Blue', answers: true, repoDir: REPO_ROOT });
  assert.ok(p.startsWith('tip splitter\n'));
  assert.ok(p.startsWith(composePrompt(rec, { ask: true, repoDir: REPO_ROOT })));
  assert.match(p, /\n- round up\n- Answer to your question "Which color\?": Blue\nWhere these differ/);
  assert.doesNotMatch(p, new RegExp(REBASE_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.throws(() => restartPrompt(rec, { text: 'Blue' }), /composePrompt needs the main checkout/);
  assert.match(restartPrompt({ ...rec, ask: false, changes: [] }, { text: 'smaller', repoDir: REPO_ROOT }), /Do not ask the owner questions[\s\S]*\n- smaller\n/);
});

test('the agent comes from yolo.config.json; a bad one refuses the run', async () => {
  const { root, repo, home } = makeRepo();
  const conf = { server: 'http://mac.tail1234.ts.net:4790/', team: 'ABCDE12345', bundleId: 'yolo.alice' };
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\nyolo.config.json\n');
  write(repo, 'yolo.config.json', JSON.stringify({ ...conf, agent: 'codex' }));
  const rec = await start({ cwd: repo, request: 'tip splitter' });
  const codex = fakeCodex(root);
  const final = await (await run({ cwd: repo, id: rec.id, bin: codex.file, home })).done;
  assert.equal(final.agent, 'codex');
  assert.equal(codex.args()[0], 'exec');

  const other = await start({ cwd: repo, request: 'unit converter' });
  await rejects(run({ cwd: repo, id: other.id, agent: 'gemini', bin: codex.file, home }), /--agent must be one of claude, codex/);
  write(repo, 'yolo.config.json', JSON.stringify({ ...conf, agent: 'gemini' }));
  const third = await start({ cwd: repo, request: 'dice roller' });
  await rejects(run({ cwd: repo, id: third.id, bin: codex.file, home }), /agent must be one of claude, codex/);
});
