import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BuildError, start, ready, run, getBuild } from '../host/build.mjs';
import { tempDir } from './lifecycle.mjs';
import { accepted } from './accepted.mjs';
import { buildMjs, merge, git, write } from './build-fixture.mjs';

export { buildMjs, merge, git, write };

process.env.YOLO_REVIEW_FILE = path.join(tempDir('yolo-review-'), 'review.json');
fs.writeFileSync(process.env.YOLO_REVIEW_FILE, '{"level":"low"}\n');

export const REPO_ROOT = path.dirname(path.dirname(buildMjs));

export function makeRepo() {
  const root = fs.realpathSync(tempDir('yolo-run-'));
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo]);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  write(repo, 'package.json', JSON.stringify({ name: 't', type: 'module', scripts: { test: 'test ! -e FAIL' } }));
  write(repo, 'docs/BUILD-BRIEF.md', 'BRIEF\n');
  write(repo, 'apps/one/index.html', 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return { root, repo, home: accepted(path.join(root, 'home')), store: path.join(repo, 'gitdir', 'builds.jsonl') };
}

export function fakeClaude(root, { exit = 0, sleep = 0, hold = null, dirty = false, work = true, session = null, ready = null, rebase = false, ask = null, failing = false, init = null } = {}) {
  const said = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: typeof ask === 'string' ? ask : 'QUESTION: Which color?\nOPTION: Red\nOPTION: Blue' }] } });
  const file = path.join(root, `claude-${crypto.randomUUID().slice(0, 8)}`);
  const sid = session ? `\\"${session}\\"` : '\\"$SID\\"';
  fs.writeFileSync(file, `#!/bin/sh
${rebase ? `printf '%s\\0' "$@" > "${root}/rebase-args"` : ''}
SID=
SET=
while [ $# -gt 0 ]; do [ "$1" = --session-id ] && SID=$2; [ "$1" = --resume ] && SID=$2; [ "$1" = --settings ] && SET=$2; shift; done
[ -n "$npm_config_cache" ] && mkdir -p "$npm_config_cache" && echo "$npm_config_cache" > "$npm_config_cache/seen"
${init ? `echo '${JSON.stringify({ type: 'system', subtype: 'init', claude_code_version: init })}'` : ''}
[ -n "$SET" ] && cp "$SET" "${root}/settings-seen.json"
${sleep ? `sleep ${sleep}` : ''}
${hold ? `while [ -d "${root}" ] && [ ! -f "${hold}" ]; do sleep 0.1; done` : ''}
${rebase ? `git -c user.email=t@t -c user.name=t rebase main || { git checkout --theirs apps/one/index.html; git add -A; GIT_EDITOR=true git -c user.email=t@t -c user.name=t rebase --continue; }` : ''}
${ask ? `printf '%s\\n' '${said}'` : ''}
${work ? `${failing ? ': > FAIL; ' : ''}mkdir -p apps/fake; echo "$SID" > apps/fake/index.html; git add -A; ${dirty ? '' : 'git -c user.email=t@t -c user.name=t commit -q -m fake'}` : ''}
${work && !dirty ? `echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"git commit -qam fake"}}]}}'` : ''}
${ready ? `${process.execPath} ${buildMjs} ready ${ready} >/dev/null` : ''}
${exit ? `echo boom >&2; exit ${exit}` : ''}
echo "{\\"type\\":\\"result\\",\\"session_id\\":${sid}}"
`, { mode: 0o755 });
  return file;
}

export const holdFile = (root) => path.join(root, `hold-${crypto.randomUUID().slice(0, 8)}`);
export const release = (hold) => fs.writeFileSync(hold, '');
export const WAIT = 120000;
export async function until(what, fn, ms = WAIT) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() >= end) assert.fail(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const logOf = (repo, id) => fs.readFileSync(path.join(repo, 'gitdir', 'builds', `${id}.log`), 'utf8');
export const records = (store, id) => fs.readFileSync(store, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.id === id);
export const sig = (r) => JSON.stringify({ ...r, phases: null, at: null, pid: null, agentPid: null });
export const states = (store, id) => {
  const recs = records(store, id);
  return recs.filter((r, i) => !i || sig(r) !== sig(recs[i - 1])).map((r) => r.state);
};

export async function rejects(p, re) {
  await assert.rejects(p, (e) => { assert.ok(e instanceof BuildError, e && e.stack); if (re) assert.match(e.message, re); return true; });
}

export async function conflicted(repo, home, root, { session = true } = {}) {
  const rec = await start({ cwd: repo, request: 'clash', app: 'one' });
  if (session) await (await run({ cwd: repo, id: rec.id, claude: fakeClaude(root), home })).done;
  write(rec.worktree, 'apps/one/index.html', 'branch\n');
  git(rec.worktree, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'branch edit');
  await ready({ cwd: repo, id: rec.id });
  write(repo, 'apps/one/index.html', 'main\n');
  git(repo, 'commit', '-qam', 'main edit');
  await assert.rejects(merge({ cwd: repo, id: rec.id }), /conflicts/);
  return getBuild(repo, rec.id);
}

export const runnerPid = (repo, id) => until(`build ${id} got a runner pid`, () => getBuild(repo, id).pid);

export function forgetfulClaude(root) {
  const file = path.join(root, `claude-${crypto.randomUUID().slice(0, 8)}`);
  fs.writeFileSync(file, `#!/bin/sh
SID=
RES=
SET=
while [ $# -gt 0 ]; do [ "$1" = --session-id ] && SID=$2; [ "$1" = --resume ] && RES=$2; [ "$1" = --settings ] && SET=$2; shift; done
if [ -n "$RES" ]; then echo "No conversation found with session ID: $RES" >&2; echo '{"type":"result","subtype":"error_during_execution","num_turns":0,"session_id":"x"}'; exit 1; fi
[ -f "$SET" ] || { echo "no fence file" >&2; exit 3; }
mkdir -p apps/fake; echo "$SID" > apps/fake/index.html; git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake
echo "{\\"type\\":\\"result\\",\\"session_id\\":\\"$SID\\"}"
`, { mode: 0o755 });
  return file;
}

export function fakeCodex(root, { thread = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000' } = {}) {
  const tag = crypto.randomUUID().slice(0, 8);
  const file = path.join(root, `codex-${tag}`);
  const argsFile = path.join(root, `codex-args-${tag}`);
  const tailFile = path.join(root, `codex-tail-${tag}`);
  const zeroFile = path.join(root, `codex-zero-${tag}`);
  fs.writeFileSync(tailFile, [
    { type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: "/bin/zsh -lc 'git commit -qm fake'", status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'done' } },
    { type: 'turn.completed', usage: {} },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(file, `#!/bin/sh
printf '%s\\n' "$@" > "${argsFile}"
printf '%s' "$0" > "${zeroFile}"
echo '{"type":"thread.started","thread_id":"${thread}"}'
mkdir -p apps/fake; date +%s%N >> apps/fake/index.html; git add -A; git -c user.email=t@t -c user.name=t commit -q -m fake
cat "${tailFile}"
`, { mode: 0o755 });
  return { file, thread, args: () => fs.readFileSync(argsFile, 'utf8').trimEnd().split('\n'), zero: () => fs.readFileSync(zeroFile, 'utf8') };
}
