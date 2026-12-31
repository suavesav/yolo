import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { MIN_NODE } from '../bin/yolo.mjs';
import { REPO, sameRepo } from '../host/origin.mjs';

const SCRIPT = path.join(import.meta.dirname, '..', 'install.sh');
const TEXT = fs.readFileSync(SCRIPT, 'utf8');
const SIGNER = /^NODE_SIGNER='(.+)'$/m.exec(TEXT)[1];
const PKG = 'node-v24.1.0.pkg';
const sha = (s) => createHash('sha256').update(s).digest('hex');

function mac(t, { system = 'Darwin', uid = 501, git = true, gitRuns = true, stale = false, node = null, sum = sha('package'), signer = SIGNER, sudo = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-bootstrap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const tools = path.join(dir, 'tools');
  const log = path.join(dir, 'log');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(dir, 'tmp'));
  fs.writeFileSync(log, '');
  const stub = (name, body, at = bin) => {
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  };
  const npx = 'echo "npx $*" >>"$LOG"';
  const putGit = 'mkdir -p "$TOOLS/usr/bin"; printf "#!/bin/bash\\n" >"$TOOLS/usr/bin/git"; chmod +x "$TOOLS/usr/bin/git"';
  stub('uname', `echo ${system}`);
  stub('id', `echo ${uid}`);
  stub('sleep', putGit);
  stub('git', gitRuns ? '' : 'echo "license not accepted" >&2; exit 69');
  stub('xcode-select', 'if [ "$1" = -p ]; then [ -d "$TOOLS" ] && echo "$TOOLS"; else echo "tools" >>"$LOG"; mkdir -p "$TOOLS"; fi');
  stub('curl', `case "$*" in *SHASUMS256.txt) echo "${sha('other')}  node-v24.1.0.tar.gz"; echo "${sum}  ${PKG}" ;; *) while [ "$1" != -o ]; do shift; done; printf package >"$2" ;; esac`);
  stub('pkgutil', `echo "    1. ${signer}"`);
  stub('sudo', sudo
    ? `echo "sudo $1 $2" >>"$LOG"; printf '#!/bin/bash\\necho v24.1.0\\n' >"$BIN/node"; printf '%s\\n' '#!/bin/bash' '${npx}' >"$BIN/npx"; chmod +x "$BIN/node" "$BIN/npx"`
    : 'exit 1');
  if (git) stub('git', '', path.join(tools, 'usr', 'bin'));
  if (stale) fs.mkdirSync(tools);
  if (node) { stub('node', `echo ${node}`); stub('npx', npx); }
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: path.join(dir, 'tmp'), LOG: log, BIN: bin, TOOLS: tools };
  const run = (...args) => runText(TEXT, ...args);
  const runText = (input, ...args) => {
    const r = spawnSync('/bin/bash', ['-s', '--', ...args], { input, encoding: 'utf8', timeout: 20000, env });
    return { status: r.status, out: r.stdout + r.stderr, log: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean), left: fs.readdirSync(path.join(dir, 'tmp')) };
  };
  return { run, runText, bin, stub, env, log };
}

test('with git and Node there, it only runs npx, with the arguments as given', (t) => {
  const r = mac(t, { node: 'v22.0.0' }).run('/x/my yolo', '--agent', 'codex');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.log, ['npx --yes github:suavesav/yolo /x/my yolo --agent codex']);
});

test('a Mac with neither gets the command line tools, then Node, then yolo', (t) => {
  const r = mac(t, { git: false }).run('--yes');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.log, ['tools', 'sudo installer -pkg', 'npx --yes github:suavesav/yolo --yes']);
  assert.deepEqual(r.left, []);
});

test('Node is not installed without a yes', (t) => {
  const r = mac(t).run();
  assert.equal(r.status, 1);
  assert.match(r.out, /Install it from https:\/\/nodejs\.org/);
  assert.deepEqual(r.log, []);
});

test('an old Node from another installer is named and left alone', (t) => {
  const m = mac(t, { node: 'v18.19.0' });
  const r = m.run('--yes');
  assert.equal(r.status, 1);
  assert.ok(r.out.includes(`${m.bin}/node`), r.out);
  assert.deepEqual(r.log, []);
});

test('a package with the wrong checksum or signer never reaches sudo', (t) => {
  for (const [opts, why] of [[{ sum: sha('changed') }, /checksum/], [{ signer: 'Developer ID Installer: Someone (ABCDE12345)' }, /not signed/]]) {
    const r = mac(t, opts).run('--yes');
    assert.equal(r.status, 1);
    assert.match(r.out, why);
    assert.deepEqual(r.log, []);
    assert.deepEqual(r.left, []);
  }
});

test('a refused password stops before yolo', (t) => {
  const r = mac(t, { sudo: false }).run('--yes');
  assert.equal(r.status, 1);
  assert.match(r.out, /Node was not installed/);
  assert.deepEqual(r.log, []);
});

test('not a Mac, run as root, and --help change nothing', (t) => {
  for (const [opts, args, status, says] of [[{ system: 'Linux' }, [], 1, /needs a Mac/], [{ uid: 0 }, [], 1, /without sudo/], [{}, ['--help'], 0, /^usage: /]]) {
    const r = mac(t, opts).run(...args);
    assert.equal(r.status, status);
    assert.match(r.out, says);
    assert.deepEqual(r.log, []);
  }
});

test('a download cut short runs nothing', (t) => {
  const m = mac(t, { node: 'v22.0.0' });
  const whole = TEXT.trimEnd();
  const last = whole.lastIndexOf('\n') + 1;
  for (let end = last - 3; end < whole.length; end++) {
    assert.deepEqual(m.runText(whole.slice(0, end), '/x').log, [], whole.slice(last, end));
  }
  assert.equal(m.runText(whole, '/x').log.length, 1);
});

test('a selected developer folder without git, and a git that does not run, stop with the reason', (t) => {
  const stale = mac(t, { git: false, stale: true }).run('--yes');
  assert.equal(stale.status, 1);
  assert.match(stale.out, /xcode-select --reset/);
  assert.deepEqual(stale.log, []);
  const license = mac(t, { gitRuns: false }).run('--yes');
  assert.equal(license.status, 1);
  assert.match(license.out, /license not accepted\n.*git does not run/);
  assert.deepEqual(license.log, []);
});

const pty = (command, env = process.env) => spawnSync('/usr/bin/script', ['-q', '/dev/null', '/bin/bash', '-c', command], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 20000, env });
const noPty = process.platform !== 'darwin' || !pty('[ -t 1 ] && echo terminal').stdout?.includes('terminal');

test('piped into bash in a terminal, what it runs gets the terminal as stdin', { skip: noPty && 'no terminal to be had here' }, (t) => {
  const m = mac(t, { node: 'v22.0.0' });
  m.stub('npx', '[ -t 0 ] && echo "npx has the terminal" >>"$LOG"');
  pty(`cat '${SCRIPT}' | /bin/bash`, m.env);
  assert.equal(fs.readFileSync(m.log, 'utf8'), 'npx has the terminal\n');
});

test('it agrees with bin/yolo.mjs and the README on the repo and the Node it needs', () => {
  assert.equal(Number(/^MIN_NODE=(\d+)$/m.exec(TEXT)[1]), MIN_NODE);
  const slug = /^PACKAGE=github:(.+)$/m.exec(TEXT)[1];
  assert.ok(sameRepo(`https://github.com/${slug}`, REPO));
  for (const doc of ['README.md', 'docs/SETUP.md']) {
    assert.ok(fs.readFileSync(path.join(import.meta.dirname, '..', doc), 'utf8').includes(`curl -fsSL https://raw.githubusercontent.com/${slug}/main/install.sh | bash`), doc);
  }
});
