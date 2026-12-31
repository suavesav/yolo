import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, tail, milestone, createSummarizer } from '../host/buildlog.mjs';

const J = (o) => JSON.stringify(o);
const asst = (...content) => J({ type: 'assistant', message: { content } });
const tool = (name, input) => ({ type: 'tool_use', name, input });
const HEAD = '--- 2026-10-08T23:36:23.120Z /usr/bin/claude -p --output-format stream-json SECRET PROMPT';

test('header becomes a note and never leaks argv', () => {
  const { lines } = summarize(HEAD + '\n' + HEAD + '\n');
  assert.deepEqual(lines, [
    { kind: 'note', text: 'Run started' },
    { kind: 'note', text: 'Run resumed' },
  ]);
});

test('an unterminated last line that opens an object is left for the next read', () => {
  const full = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } });
  const half = '{"type":"assistant","message":{"content":[{"type":"te';
  assert.deepEqual(summarize(full + '\n' + half).lines, [{ kind: 'text', text: 'hi' }]);
  assert.deepEqual(summarize(full + '\n' + half + '\n').lines.map((l) => l.kind), ['text', 'raw']);
  assert.deepEqual(summarize(full + '\nplain stderr').lines.map((l) => l.kind), ['text', 'raw']);
  assert.deepEqual(summarize(full).lines, [{ kind: 'text', text: 'hi' }]);
});

test('system and user events and unknown types are skipped', () => {
  const log = [
    J({ type: 'system', subtype: 'init' }),
    J({ type: 'user', message: { content: [{ type: 'tool_result' }] } }),
    J({ type: 'rate_limit_event' }),
    J({ type: 'stream_event' }),
  ].join('\n');
  assert.deepEqual(summarize(log).lines, []);
});

test('text blocks: trimmed, empty skipped, truncated with ellipsis', () => {
  const long = 'x'.repeat(400);
  const { lines } = summarize(asst({ type: 'text', text: '  hello  ' }, { type: 'text', text: '   ' }, { type: 'text', text: long }));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { kind: 'text', text: 'hello' });
  assert.equal(lines[1].text, 'x'.repeat(300) + '…');
});

test('tool mappings', () => {
  const root = '/Users/me/yolo/.claude/worktrees/feat';
  const log = [
    asst(tool('Read', { file_path: root + '/host/a.mjs' })),
    asst(tool('Write', { file_path: '/Users/me/yolo/.claude/worktrees/other/x/y.js' })),
    asst(tool('Edit', { file_path: '/Users/me/yolo-worktrees/w1/Shell/B.swift' })),
    asst(tool('NotebookEdit', { notebook_path: root + '/n.ipynb' })),
    asst(tool('MultiEdit', { file_path: '/elsewhere/f.txt' })),
    asst(tool('Bash', { description: 'Run tests', command: 'npm test' })),
    asst(tool('Bash', { command: 'ls ' + 'z'.repeat(200) })),
    asst(tool('Glob', { pattern: '**/*.mjs' })),
    asst(tool('Grep', { pattern: 'foo' })),
    asst(tool('Agent', { description: 'Review diff' })),
    asst(tool('Task', {})),
    asst(tool('WebFetch', { url: 'x' })),
  ].join('\n');
  const lines = summarize(log, { root }).lines;
  assert.ok(lines.every((l) => l.kind === 'tool'));
  const t = lines.map((l) => l.text);
  assert.equal(t[0], 'Read host/a.mjs');
  assert.equal(t[1], 'Write x/y.js');
  assert.equal(t[2], 'Edit Shell/B.swift');
  assert.equal(t[3], 'NotebookEdit n.ipynb');
  assert.equal(t[4], 'MultiEdit /elsewhere/f.txt');
  assert.equal(t[5], 'Bash Run tests');
  assert.equal(t[6].length, 121);
  assert.ok(t[6].startsWith('Bash ls zzz') && t[6].endsWith('…'));
  assert.equal(t[7], 'Glob **/*.mjs');
  assert.equal(t[8], 'Grep foo');
  assert.equal(t[9], 'Agent Review diff');
  assert.equal(t[10], 'Agent');
  assert.equal(t[11], 'WebFetch');
});

test('results: success with durations, failure variants', () => {
  const r = (o) => summarize(J({ type: 'result', ...o })).lines[0];
  assert.deepEqual(r({ subtype: 'success', is_error: false, duration_ms: 125000 }), { kind: 'result', text: 'Done, 2 min' });
  assert.equal(r({ subtype: 'success', duration_ms: 42000 }).text, 'Done, 42 s');
  assert.equal(r({ subtype: 'success' }).text, 'Done');
  assert.equal(r({ subtype: 'error_max_turns', result: 'ran out' }).text, 'Failed: error_max_turns: ran out');
  assert.equal(r({ subtype: 'error_during_execution', errors: ['boom'] }).text, 'Failed: error_during_execution: boom');
  assert.equal(r({ subtype: 'success', is_error: true, result: 'r'.repeat(300) }).text, 'Failed: success: ' + 'r'.repeat(200));
  assert.equal(r({}).text, 'Failed: error');
});

test('legacy single result object', () => {
  const log = HEAD + '\n' + J({ type: 'result', subtype: 'success', is_error: false, duration_ms: 300000, result: 'ok' }) + '\n';
  assert.deepEqual(summarize(log).lines, [
    { kind: 'note', text: 'Run started' },
    { kind: 'result', text: 'Done, 5 min' },
  ]);
});

test('raw lines kept, blanks skipped, long ones truncated', () => {
  const log = ['warning: something', '', '   ', 'y'.repeat(250), '{not json'].join('\n') + '\n';
  const { lines } = summarize(log);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], { kind: 'raw', text: 'warning: something' });
  assert.equal(lines[1].text, 'y'.repeat(200) + '…');
  assert.equal(lines[2].kind, 'raw');
});

test('limit keeps the last N in order', () => {
  const log = Array.from({ length: 10 }, (_, i) => asst({ type: 'text', text: 'm' + i })).join('\n');
  const { lines } = summarize(log, { limit: 3 });
  assert.deepEqual(lines.map((l) => l.text), ['m7', 'm8', 'm9']);
  assert.equal(summarize(log).lines.length, 10);
});

test('the summarizer fed in chunks gives what summarize gives the whole log', () => {
  const log = [
    HEAD,
    asst({ type: 'text', text: 'hi' }, tool('Edit', { file_path: '/w/apps/x/index.html' })),
    'plain stderr',
    HEAD,
    J({ type: 'result', subtype: 'success', duration_ms: 2000 }),
  ].join('\n') + '\n' + '{"type":"assistant","message":{"content":[{"type":"te';
  const s = createSummarizer({ root: '/w' });
  const got = [];
  for (let i = 0; i < log.length; i += 7) got.push(...s.push(log.slice(i, i + 7)));
  got.push(...s.end());
  assert.deepEqual(got, summarize(log, { root: '/w' }).lines);
  assert.deepEqual(got.map((l) => l.text), ['Run started', 'hi', 'Edit apps/x/index.html', 'plain stderr', 'Run resumed', 'Done, 2 s']);
  const t = createSummarizer();
  assert.deepEqual(t.push('{"type":"assistant","message":{"content":[{"type":"te'), []);
  assert.deepEqual(t.push('xt","text":"whole"}]}}\n'), [{ kind: 'text', text: 'whole' }]);
  assert.deepEqual(t.end(), []);
  const u = createSummarizer({ resumed: true });
  assert.deepEqual(u.push(`${HEAD}\nwarn`), [{ kind: 'note', text: 'Run resumed' }]);
  assert.deepEqual(u.end(), [{ kind: 'raw', text: 'warn' }]);
});

test('tail cuts at a line boundary', () => {
  assert.equal(tail('abc\ndef\nghi\n', 100), 'abc\ndef\nghi\n');
  assert.equal(tail('abc\ndef\nghi\n', 4), 'ghi\n');
  assert.equal(tail('abc\ndef\nghi\n', 8), 'def\nghi\n');
  assert.equal(tail('abc\ndef\nghi\n', 6), 'ghi\n');
  assert.equal(tail('abcdefghij', 4), '');
});

test('large logs are tailed before parsing', () => {
  const line = asst({ type: 'text', text: 'k'.repeat(250) });
  const n = Math.ceil((600 * 1024) / line.length);
  const log = (line + '\n').repeat(n) + J({ type: 'result', subtype: 'success', duration_ms: 1000 }) + '\n';
  const { lines } = summarize(log, { limit: 5 });
  assert.equal(lines.length, 5);
  assert.equal(lines.at(-1).text, 'Done, 1 s');
  assert.ok(lines.slice(0, 4).every((l) => l.kind === 'text'));
});

test('a value that is not text never stops the log from being read', () => {
  const odd = { toString: 1, valueOf: 1 };
  const log = [
    asst(tool('Grep', { pattern: odd }), tool('Glob', { pattern: 7 }), tool('Bash', { command: odd }), tool('Bash', { description: odd, command: 'ls' }), tool('Agent', { description: odd }), tool('Read', { file_path: odd }), tool(odd, {}), tool('Grep', null)),
    J({ type: 'result', subtype: odd }),
    J({ type: 'item.completed', item: { type: 'command_execution', command: odd } }),
  ];
  assert.deepEqual(summarize(log.join('\n')).lines.map((l) => l.text), ['Grep', 'Glob', 'Bash', 'Bash ls', 'Agent', 'Read', 'tool', 'Grep', 'Failed: error', 'Bash']);
  assert.equal(milestone(asst(tool('Bash', { command: odd }))), null);
  assert.equal(milestone(J({ type: 'item.started', item: { type: 'command_execution', command: odd } })), null);
});

test('milestone marks the test run that ends a build, and a commit', () => {
  const bash = (command) => asst(tool('Bash', { command }));
  assert.equal(milestone(J({ type: 'result', subtype: 'success' })), 'testing');
  assert.equal(milestone(bash('node host/build.mjs ready tuner-1a2b')), 'testing');
  assert.equal(milestone(bash('git commit -qam "fix"')), 'committing');
  assert.equal(milestone(bash('git -C . commit -m x')), 'committing');
  assert.equal(milestone(bash('npm test')), null);
  assert.equal(milestone(bash('node --test test/tuner.test.mjs')), null);
  assert.equal(milestone(bash('git status')), null);
  assert.equal(milestone(bash('git commit -qam x && node host/build.mjs ready tuner-1a2b')), 'testing');
  assert.equal(milestone(asst(tool('Bash', { command: 'git commit -am x' }), tool('Read', { file_path: 'a' }))), 'committing');
  assert.equal(milestone(asst({ type: 'text', text: 'about to git commit' })), null, 'what the agent says is not what it did');
  assert.equal(milestone(HEAD), null);
  assert.equal(milestone(''), null);
  assert.equal(milestone('null'), null);
  assert.equal(milestone(J({ type: 'assistant', message: { content: 'x' } })), null);
});
