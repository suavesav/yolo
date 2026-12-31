import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENTS, AGENT_NAMES, DEFAULT_AGENT, EFFORTS, agentArgv, agentInfo, CLAUDE_MIN, CLAUDE_TOOLS, claudeFlags, claudeTooOld, configuredAgent, lostSession, newSession, sessionOf, CODEX_FLAGS, installedAgents, newestModels, readCodexModels, setModels, currentModel } from '../host/agents.mjs';
import { codexFenceArgs, fenceText, CODEX_PROFILE, CODEX_SECRETS, CREDENTIAL_PATHS, HOME_READ } from '../host/fence.mjs';
import { summarize, milestone } from '../host/buildlog.mjs';
import { agentStep, parseArgs as setupArgs } from '../host/setup.mjs';
import { parseArgs, chooseAgent, nextLine, configuredAgent as checkoutAgent } from '../bin/yolo.mjs';
import { validateConfig } from '../scripts/config.mjs';

const J = (o) => JSON.stringify(o);
const tmp = (t) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-agents-')));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const conf = { server: 'http://mac.tail1234.ts.net:4790/', team: 'ABCDE12345', bundleId: 'yolo.alice' };

test('the table: one entry per name in the config list, each with what setup needs', () => {
  assert.deepEqual(Object.keys(AGENTS), AGENT_NAMES);
  assert.ok(AGENT_NAMES.includes(DEFAULT_AGENT));
  for (const n of AGENT_NAMES) {
    const a = agentInfo(n);
    for (const k of ['name', 'bin', 'install', 'docs']) assert.equal(typeof a[k], 'string', `${n}.${k}`);
    assert.ok(Array.isArray(a.setup) && a.setup.length, `${n}.setup`);
    assert.ok(!a.setup.join(' ').includes('—'));
  }
  assert.throws(() => agentInfo('gemini'), /unknown agent gemini; one of claude, codex/);
  assert.ok(AGENTS.codex.setup[0].includes('.claude/skills/setup/SKILL.md'));
});

test('config: agent defaults to claude, takes a known name, refuses the rest', () => {
  assert.equal(validateConfig(conf).agent, 'claude');
  assert.equal(validateConfig({ ...conf, agent: '' }).agent, 'claude');
  assert.equal(validateConfig({ ...conf, agent: 'codex' }).agent, 'codex');
  assert.throws(() => validateConfig({ ...conf, agent: 'gemini' }), /agent must be one of claude, codex/);
});

test('configuredAgent: the default with no config, the config value, an error for a bad file', (t) => {
  const d = tmp(t);
  assert.equal(configuredAgent(d), 'claude');
  fs.writeFileSync(path.join(d, 'yolo.config.json'), J({ ...conf, agent: 'codex' }));
  assert.equal(configuredAgent(d), 'codex');
  fs.writeFileSync(path.join(d, 'yolo.config.json'), J({ ...conf, agent: 'gemini' }));
  assert.throws(() => configuredAgent(d), /agent must be one of/);
});

test('codex models: the newest listed one of each family, read from the CLI, and a retired one moves on', async (t) => {
  const m = (slug, priority, visibility = 'list') => ({ slug, priority, visibility });
  const catalog = { models: [m('gpt-6.2-sol', 2), m('gpt-6-sol', 1), m('gpt-6.10-astra', 3), m('gpt-6.9-astra', 0), m('gpt-9-sol', 9, 'hide'), m('bad slug', 1), null] };
  assert.deepEqual(newestModels(catalog), ['gpt-6.10-astra', 'gpt-6.2-sol']);
  assert.deepEqual([newestModels(null), newestModels({ models: 'x' })], [[], []]);
  const d = tmp(t);
  const bin = path.join(d, 'codex');
  fs.writeFileSync(path.join(d, 'c.json'), J(catalog));
  fs.writeFileSync(bin, `#!/bin/sh\n[ "$*" = "debug models" ] && /bin/cat "${d}/c.json"\n`, { mode: 0o755 });
  assert.deepEqual(await readCodexModels({ bin, env: { HOME: d } }), ['gpt-6.10-astra', 'gpt-6.2-sol']);
  assert.deepEqual(await readCodexModels({ bin: path.join(d, 'none'), env: { HOME: d } }), []);
  t.after(() => setModels('codex', []));
  assert.equal(currentModel('codex', 'gpt-5.6-sol'), 'gpt-5.6-sol', 'left alone with no list read');
  setModels('codex', ['gpt-6.10-astra', 'gpt-6.2-sol']);
  assert.deepEqual(['gpt-5.6-sol', 'gpt-6.2-sol', 'gpt-5-other', null].map((x) => currentModel('codex', x)), ['gpt-6.2-sol', 'gpt-6.2-sol', 'gpt-5-other', null]);
  assert.equal(currentModel('claude', 'opus'), 'opus');
});

test('installedAgents: the configured one first, always; the others whose binary resolves; cached for a minute', (t) => {
  const d = tmp(t);
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  const env = { PATH: `${bin}:relative/dir` };
  assert.deepEqual(installedAgents({ env, configured: 'claude', now: 0 }), ['claude']);
  assert.deepEqual(installedAgents({ env, configured: 'codex', now: 0 }), ['codex'], 'listed with its binary missing');
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
  assert.deepEqual(installedAgents({ env, configured: 'claude', now: 1000 }), ['claude'], 'cached');
  assert.deepEqual(installedAgents({ env, configured: 'claude', now: 61000 }), ['claude', 'codex']);
  assert.deepEqual(installedAgents({ env, configured: 'codex', now: 61000 }), ['codex']);
  fs.writeFileSync(path.join(bin, 'claude'), 'not executable', { mode: 0o644 });
  assert.deepEqual(installedAgents({ env, configured: 'codex', now: 200000 }), ['codex'], 'a file that is not executable is not installed');
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  assert.deepEqual(installedAgents({ env, configured: 'codex', now: 400000 }), ['codex', 'claude']);
  const fake = path.join(d, 'fake-agent');
  fs.writeFileSync(fake, '#!/bin/sh\n', { mode: 0o755 });
  assert.deepEqual(installedAgents({ env: { PATH: '' }, configured: 'claude', binOf: () => fake, now: 0 }), ['claude', 'codex']);
  assert.deepEqual(installedAgents({ env: { PATH: '' }, configured: 'claude', binOf: () => 'rel/fake-agent', now: 0 }), ['claude']);
  assert.deepEqual(installedAgents({ env: { PATH: '' }, configured: 'nope', now: 0 }), [DEFAULT_AGENT]);
  assert.deepEqual(Object.keys(AGENTS), AGENT_NAMES);
});

test('claude argv: the session it is given, new or resumed, then the fence flags', () => {
  assert.match(newSession('claude'), /^[0-9a-f-]{36}$/);
  const a = agentArgv('claude', { prompt: 'build it', session: 's-1', model: 'm', settings: '/f.json' });
  assert.deepEqual(a, ['-p', 'build it', '--session-id', 's-1', '--model', 'm', ...claudeFlags('/f.json')]);
  assert.deepEqual(a.slice(a.indexOf('--settings'), a.indexOf('--settings') + 2), ['--settings', '/f.json']);
  const r = agentArgv('claude', { prompt: 'more', session: 's-1', resume: true, settings: '/f.json' });
  assert.deepEqual(r.slice(0, 4), ['-p', 'more', '--resume', 's-1']);
  assert.throws(() => agentArgv('claude', { prompt: 'x', settings: '/f.json' }), /needs a session id/);
  assert.throws(() => agentArgv('gemini', { prompt: 'x' }), /unknown agent/);
});

test('codex argv: exec with its own session, resume with the recorded one, the prompt after --', () => {
  assert.equal(newSession('codex'), null);
  const fence = ['-c', 'default_permissions="yolo_fence"'];
  const a = agentArgv('codex', { prompt: '-p looks like a flag', model: 'm', fence });
  assert.deepEqual(a, ['exec', ...CODEX_FLAGS, '-m', 'm', ...fence, '--', '-p looks like a flag']);
  const r = agentArgv('codex', { prompt: 'more', session: 't-1', resume: true, fence });
  assert.deepEqual(r, ['exec', 'resume', ...CODEX_FLAGS, ...fence, '--', 't-1', 'more']);
  assert.throws(() => agentArgv('codex', { prompt: 'x', resume: true }), /needs a session/);
  for (const f of ['--ignore-user-config', '--ignore-rules', 'web_search="disabled"']) assert.ok(CODEX_FLAGS.includes(f), f);
});

test('effort: --effort for claude, model_reasoning_effort for codex with max as xhigh, a bad one refused', () => {
  const a = agentArgv('claude', { prompt: 'x', session: 's-1', model: 'm', effort: 'high', settings: '/f.json' });
  assert.deepEqual(a.slice(0, 8), ['-p', 'x', '--session-id', 's-1', '--model', 'm', '--effort', 'high']);
  assert.ok(!agentArgv('claude', { prompt: 'x', session: 's-1', settings: '/f.json' }).includes('--effort'));
  const fence = ['-c', 'default_permissions="yolo_fence"'];
  assert.deepEqual(agentArgv('codex', { prompt: 'x', effort: 'low', fence }), ['exec', ...CODEX_FLAGS, '-c', 'model_reasoning_effort="low"', ...fence, '--', 'x']);
  const m = agentArgv('codex', { prompt: 'x', session: 't-1', resume: true, effort: 'max', fence });
  assert.deepEqual(m.slice(m.indexOf('model_reasoning_effort="xhigh"') - 1, m.indexOf('model_reasoning_effort="xhigh"') + 1), ['-c', 'model_reasoning_effort="xhigh"']);
  assert.throws(() => agentArgv('claude', { prompt: 'x', session: 's', effort: 'huge' }), /effort must be one of/);
  assert.deepEqual(EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('lostSession: the words on stderr and no turn on stdout', () => {
  const words = 'No conversation found with session ID: 1fd69181-eb81-4a6c-bfb2-5411b6f9053f';
  assert.equal(lostSession(words, ''), true);
  assert.equal(lostSession(words, J({ type: 'result', subtype: 'error_during_execution', num_turns: 0, session_id: 'x' })), true);
  assert.equal(lostSession('', words), false, 'stdout alone is the event stream, which may quote anything');
  assert.equal(lostSession(`boom`, J({ type: 'assistant', message: { content: [{ type: 'text', text: words }] } })), false);
  assert.equal(lostSession(words, J({ type: 'assistant', message: { content: [] } })), false, 'a turn was taken');
  assert.equal(lostSession(words, J({ type: 'result', num_turns: 3 })), false);
  assert.equal(lostSession(words, 'not json'), false);
});

test('sessionOf: the last claude session_id, the codex thread, else the fallback', () => {
  assert.equal(sessionOf([J({ type: 'system', session_id: 'a' }), J({ type: 'result', session_id: 'b' })].join('\n'), 'x'), 'b');
  assert.equal(sessionOf([J({ type: 'thread.started', thread_id: 't-1' }), J({ type: 'turn.completed' })].join('\n'), null), 't-1');
  assert.equal(sessionOf('not json\n', 'x'), 'x');
  assert.equal(sessionOf('', null), null);
});

test('the codex fence: the settings file as one table, the worktree git dir writable', (t) => {
  const home = tmp(t);
  const repo = path.join(home, 'yolo');
  const wt = path.join(repo, '.claude', 'worktrees', 'w');
  const gitDir = path.join(repo, '.git', 'worktrees', 'w');
  fs.mkdirSync(wt, { recursive: true });
  fs.mkdirSync(gitDir, { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${gitDir}\n`);
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'other'), { recursive: true });
  const overlay = path.join(home, 'fence.json');
  fs.writeFileSync(overlay, J({ denyRead: ['~/Secrets'], denyWrite: ['~/Notes', '~/.gitconfig'], deny: ['Read(~/x/**)'] }));
  const args = codexFenceArgs({ cwd: wt, gitDir, home, repoRoot: repo, overlay, env: { CODEX_HOME: '/x/codex' } });
  assert.ok(args.length % 2 === 0 && args.every((x, i) => i % 2 === 1 || x === '-c'));
  const values = args.filter((_, i) => i % 2 === 1);
  assert.ok(values.includes(`default_permissions="${CODEX_PROFILE}"`));
  assert.ok(values.includes('approval_policy="never"'));
  assert.ok(values.includes(`permissions.${CODEX_PROFILE}.extends=":workspace"`));
  assert.ok(values.includes(`permissions.${CODEX_PROFILE}.network.domains={"localhost"="allow","127.0.0.1"="allow"}`));
  assert.ok(values.includes(`permissions.${CODEX_PROFILE}.network.allow_local_binding=true`));
  const table = values.find((v) => v.startsWith(`permissions.${CODEX_PROFILE}.filesystem=`));
  const has = (p, access) => table.includes(`${J(p)}=${J(access)}`);
  for (const p of [...CREDENTIAL_PATHS, ...CODEX_SECRETS, '~/Secrets']) assert.ok(has(p, 'deny'), p);
  for (const leaf of ['host', 'apps', 'Shell']) assert.ok(has(path.join(repo, leaf), 'deny'), leaf);
  for (const leaf of [path.join('.git', 'config'), path.join('.git', 'hooks')]) assert.ok(has(path.join(repo, leaf), 'read'), leaf);
  assert.ok(!table.includes(`${J(home)}=`));
  assert.ok(has(path.join(home, 'fence.json'), 'deny'));
  assert.ok(has(wt, 'write'));
  assert.ok(!has('/x/codex', 'read'));
  for (const f of ['config.toml', 'sessions', 'history.jsonl', 'auth.json']) assert.ok(has(`/x/codex/${f}`, 'deny'), f);
  for (const p of ['~/.gitconfig', '~/.config/git']) assert.ok(table.includes(J(p)), p);
  assert.ok(has('~/.gitconfig', 'read') && has('~/.config/git', 'read'));
  assert.ok(!table.includes(J('~/.claude')));
  assert.ok(has('~/.claude/settings.json', 'deny'), 'a write deny outside the allow list is a read deny');
  assert.ok(has('~/Notes', 'deny'), 'a write deny in home off the allow list');
  assert.ok(!table.includes(`${J('~/.npm')}=`), 'the shared npm cache is not the run\'s');
  assert.ok(has('/x/codex/auth.json', 'deny'), 'the sign-in follows CODEX_HOME');
  assert.ok(has(path.join(wt, '.codex'), 'read'), 'a run leaves no codex config for the next');
  assert.ok(has(path.join(repo, '.git'), 'write'));
  assert.ok(has(gitDir, 'write'));
  for (const f of ['commondir', 'gitdir']) assert.ok(has(path.join(gitDir, f), 'read'), `its own ${f} is not the run's to change`);
  assert.ok(has(path.join(wt, '.git'), 'read'));
  assert.ok(has(path.join(repo, '.git', 'worktrees', 'other'), 'read'), 'another worktree is not the run\'s');
  const sb = JSON.parse(fenceText({ repoRoot: repo, home, overlay, env: { CODEX_HOME: '/x/codex' } })).sandbox.filesystem;
  for (const p of sb.denyWrite) assert.ok(has(p, 'read') || has(p, 'deny'), p);
  for (const p of sb.denyRead.filter((q) => q !== HOME_READ)) assert.ok(has(p, 'deny'), p);

  assert.throws(() => codexFenceArgs({ cwd: wt, gitDir: path.join(home, 'elsewhere'), home, repoRoot: repo, overlay }), /git directory must be under/);
  assert.throws(() => codexFenceArgs({ cwd: wt, gitDir: path.join(repo, '.git'), home, repoRoot: repo, overlay }), /git directory must be under/);
  assert.throws(() => codexFenceArgs({ cwd: path.join(repo, 'host'), home, repoRoot: repo, overlay }), /cannot use/);
  assert.throws(() => codexFenceArgs({ cwd: 'relative', home, repoRoot: repo, overlay }), /absolute cwd/);
});

test('claude runs load none of the owner\'s settings and get the short list of tools', () => {
  const f = claudeFlags('/f.json');
  assert.equal(f[f.indexOf('--setting-sources') + 1], '');
  assert.equal(f[f.indexOf('--tools') + 1], CLAUDE_TOOLS.join(','));
  assert.deepEqual(CLAUDE_TOOLS, ['Bash', 'Read', 'Edit', 'Write', 'TaskStop']);
});

test('a Claude Code without the keys the fence rests on is named too old', () => {
  const init = (v) => J({ type: 'system', subtype: 'init', ...(v === undefined ? {} : { claude_code_version: v }) });
  for (const v of [CLAUDE_MIN, '2.1.358', '2.2.0', '3.0.0']) assert.equal(claudeTooOld(init(v)), null, v);
  for (const v of ['2.1.313', '2.0.999', '1.9.400', 'x', undefined]) assert.match(claudeTooOld(init(v)), /Update it to 2\.1\.314 or later/, String(v));
  for (const l of ['', 'text', J({ type: 'result' }), 'null']) assert.equal(claudeTooOld(l), null);
});

test('codex events in the build log: messages, commands without the shell wrapper, edits, the end', () => {
  const root = '/r/.claude/worktrees/w';
  const log = [
    '--- 2026-12-09T10:00:00.000Z codex exec --json -- secret prompt',
    J({ type: 'thread.started', thread_id: 't-1' }),
    J({ type: 'turn.started' }),
    J({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: "/bin/zsh -lc 'npm test'", status: 'in_progress' } }),
    J({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: "/bin/zsh -lc 'npm test'", exit_code: 0, status: 'completed' } }),
    J({ type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: `${root}/apps/tip/index.html`, kind: 'add' }], status: 'completed' } }),
    J({ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: '  Built the tip splitter.  ' } }),
    J({ type: 'item.completed', item: { id: 'i4', type: 'reasoning', text: 'thinking' } }),
    J({ type: 'turn.completed', usage: { input_tokens: 1 } }),
  ].join('\n') + '\n';
  assert.deepEqual(summarize(log, { root }).lines, [
    { kind: 'note', text: 'Run started' },
    { kind: 'tool', text: 'Bash npm test' },
    { kind: 'tool', text: 'Edit apps/tip/index.html' },
    { kind: 'text', text: 'Built the tip splitter.' },
    { kind: 'result', text: 'Done' },
  ]);
  assert.deepEqual(summarize(J({ type: 'turn.failed', error: { message: 'usage limit reached' } }) + '\n').lines, [{ kind: 'result', text: 'Failed: usage limit reached' }]);
  assert.deepEqual(summarize(J({ type: 'error', message: 'stream closed' }) + '\n').lines, [{ kind: 'result', text: 'Failed: stream closed' }]);

  const started = (command) => J({ type: 'item.started', item: { type: 'command_execution', command } });
  assert.equal(milestone(started("/bin/zsh -lc 'git add -A && git commit -m x'")), 'committing');
  assert.equal(milestone(started('/bin/zsh -lc "node host/build.mjs ready tip-1a2b"')), 'testing');
  assert.equal(milestone(started("/bin/zsh -lc 'npm test'")), null);
  assert.equal(milestone(J({ type: 'item.completed', item: { type: 'command_execution', command: "/bin/zsh -lc 'git commit -m x'" } })), null, 'stamped once, at the start');
  assert.equal(milestone(J({ type: 'item.completed', item: { type: 'agent_message', text: 'I ran git commit' } })), null);
  assert.equal(milestone(J({ type: 'turn.completed' })), 'testing');
});

test('setup: the agent step from what is installed and what the config names', () => {
  const both = { claude: '2.1.0 (Claude Code)', codex: 'codex-cli 0.174.0' };
  const none = { claude: null, codex: null };
  assert.deepEqual(agentStep(both, 'codex'), { ok: true, agent: 'codex', installed: ['claude', 'codex'], note: 'codex: codex-cli 0.174.0' });
  const missing = agentStep({ ...both, codex: null }, 'codex');
  assert.equal(missing.ok, false);
  assert.match(missing.note, /^codex not on PATH: .*`codex` once to sign in$/);
  assert.equal(agentStep({ ...none, codex: both.codex }).agent, 'codex');
  const open = agentStep(both);
  assert.equal(open.ok, true);
  assert.equal(open.agent, null);
  assert.match(open.note, /pass --agent$/);
  const nothing = agentStep(none);
  assert.equal(nothing.ok, false);
  assert.match(nothing.note, /^no coding agent on PATH: install claude \(.*\) or codex \(/);
  assert.equal(setupArgs(['--yes', '--agent', 'codex']).values['--agent'], 'codex');
});

test('the npx entry: --agent, then the checkout, then the only one installed, else it asks', (t) => {
  assert.equal(parseArgs(['--agent', 'codex']).agent, 'codex');
  assert.deepEqual(parseArgs(['~/y', '--agent=claude', '-y']), { dir: '~/y', yes: true, help: false, agent: 'claude' });
  assert.equal(parseArgs([]).agent, null);
  assert.throws(() => parseArgs(['--agent', 'gemini']), /--agent must be one of claude, codex/);
  assert.throws(() => parseArgs(['--agent']), /--agent must be one of/);

  assert.equal(chooseAgent({ flag: 'codex', configured: 'claude', installed: ['claude'] }), 'codex');
  assert.equal(chooseAgent({ configured: 'codex', installed: ['claude'] }), 'codex');
  assert.equal(chooseAgent({ installed: ['codex'] }), 'codex');
  assert.equal(chooseAgent({ installed: ['claude', 'codex'] }), null);
  assert.equal(chooseAgent({ installed: [] }), null);

  const d = tmp(t);
  assert.equal(checkoutAgent(d), null);
  fs.writeFileSync(path.join(d, 'yolo.config.json'), J(conf));
  assert.equal(checkoutAgent(d), 'claude', 'a config from before the key');
  fs.writeFileSync(path.join(d, 'yolo.config.json'), J({ ...conf, agent: 'codex' }));
  assert.equal(checkoutAgent(d), 'codex');

  assert.equal(nextLine('claude', '/y'), 'cd /y && claude "/setup"');
  assert.equal(nextLine('codex', '/y'), 'cd /y && node bin/yolo.mjs --agent codex');
});
