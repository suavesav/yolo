import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(import.meta.dirname, '../host/reinstall.sh');

function tree(t, { profile = true, key = '', installedKey = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reinstall-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const d of ['host', 'build', 'bin']) fs.mkdirSync(path.join(root, d));
  fs.copyFileSync(SCRIPT, path.join(root, 'host/reinstall.sh'));
  const fake = (rel, body) => fs.writeFileSync(path.join(root, rel), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  fake('host/profile-days.sh', '[ -n "$DAYS" ] || exit 1\necho "$DAYS"');
  fake('host/install.sh', 'echo "run LAUNCH=${LAUNCH:-unset}" >>"$INSTALL_LOG"\nexit "${INSTALL_EXIT:-0}"');
  fake('bin/ioreg', [
    '[ -z "$IOREG_EXIT" ] || exit "$IOREG_EXIT"',
    'if [ "$LOCKED" = 1 ]; then echo \'"CGSSessionScreenIsLocked"=Yes\'; else echo \'"kCGSSessionOnConsoleKey"=Yes\'; fi',
    'head -c 200000 /dev/zero | tr "\\0" x',
    'echo',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'host/mac-key.mjs'), `if (process.argv[2] === '--read') console.log(${JSON.stringify(key)}); else process.exit(1);\n`);
  if (installedKey) fs.writeFileSync(path.join(root, 'build/installed-key'), `${installedKey}\n`);
  fake('bin/curl', 'printf "%s" "$DEPLOY"');
  if (profile) fs.writeFileSync(path.join(root, 'build/installed.mobileprovision'), '');
  const deferred = path.join(root, 'build/reinstall-deferred');
  const log = path.join(root, 'install.log');
  const installs = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0);
  const run = (env = {}) => {
    const r = spawnSync('bash', [path.join(root, 'host/reinstall.sh')], {
      env: { ...process.env, PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, DAYS: '', LOCKED: '', IOREG_EXIT: '', INSTALL_EXIT: '', DEVICE: '', DEPLOY: '', LAUNCH: '', ...env, INSTALL_LOG: log },
      encoding: 'utf8',
    });
    return { status: r.status, out: r.stdout };
  };
  return { run, deferred, installs, log };
}

const TS = '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d';

test('reinstall: a fresh profile (6 whole days left) exits silently without installing', (t) => {
  const x = tree(t);
  const r = x.run({ DAYS: '6' });
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.ok(!fs.existsSync(x.deferred));
  assert.equal(x.installs(), 0);
});

test('reinstall: a locked screen defers and logs once, then a healthy profile clears the deferral', (t) => {
  const x = tree(t);
  const env = { DAYS: '2', LOCKED: '1' };
  const first = x.run(env);
  assert.equal(first.status, 0);
  assert.match(first.out, new RegExp(`^${TS} screen locked; waiting\\n$`));
  assert.equal(fs.readFileSync(x.deferred, 'utf8'), 'screen locked\n');
  assert.equal(x.installs(), 0);

  const second = x.run(env);
  assert.equal(second.status, 0);
  assert.equal(second.out, '');
  assert.equal(fs.readFileSync(x.deferred, 'utf8'), 'screen locked\n');

  const healthy = x.run({ DAYS: '6', LOCKED: '1' });
  assert.equal(healthy.status, 0);
  assert.equal(healthy.out, '');
  assert.ok(!fs.existsSync(x.deferred));
  assert.equal(x.installs(), 0);
});

test('reinstall: an unlocked Mac with a day-old profile (5 days left) installs without a launch and clears the deferral', (t) => {
  const x = tree(t);
  fs.writeFileSync(x.deferred, 'screen locked\n');
  const r = x.run({ DAYS: '5', DEVICE: 'UDID-1' });
  assert.equal(r.status, 0);
  assert.match(r.out, new RegExp(`^${TS} reinstalling \\(DEVICE=UDID-1\\)\\n${TS} reinstalled\\n$`));
  assert.equal(fs.readFileSync(x.log, 'utf8'), 'run LAUNCH=0\n');
  assert.ok(!fs.existsSync(x.deferred));
});

test('reinstall: a host install in progress defers, logged once, and an idle host then installs', (t) => {
  const x = tree(t);
  const running = { DAYS: '5', DEPLOY: '{"install":{"state":"running","id":"strength-1234","at":"2026-11-03T00:00:00.000Z","note":null},"restart":"idle","busy":false}' };
  const first = x.run(running);
  assert.equal(first.status, 0);
  assert.match(first.out, new RegExp(`^${TS} host install running; waiting\\n$`));
  assert.equal(fs.readFileSync(x.deferred, 'utf8'), 'host install running\n');
  assert.equal(x.installs(), 0);

  const second = x.run(running);
  assert.equal(second.out, '');
  assert.equal(x.installs(), 0);

  const idle = x.run({ DAYS: '5', DEPLOY: '{"install":{"state":"ok","id":"strength-1234","at":"2026-11-03T00:00:00.000Z","note":null},"restart":"idle","busy":false}' });
  assert.equal(idle.status, 0);
  assert.match(idle.out, /reinstalled\n$/);
  assert.equal(x.installs(), 1);
  assert.ok(!fs.existsSync(x.deferred));
});

test('reinstall: a failed install exits 1 and logs the retry', (t) => {
  const x = tree(t);
  const r = x.run({ DAYS: '2', INSTALL_EXIT: '1' });
  assert.equal(r.status, 1);
  assert.match(r.out, new RegExp(`^${TS} reinstalling \\(DEVICE=unset\\)\\n${TS} reinstall failed; next try in 30 minutes\\n$`));
  assert.equal(x.installs(), 1);
});

test('reinstall: an ioreg that fails does not block the install', (t) => {
  const x = tree(t);
  const r = x.run({ DAYS: '2', LOCKED: '1', IOREG_EXIT: '3' });
  assert.equal(r.status, 0);
  assert.match(r.out, /reinstalled\n$/);
  assert.equal(x.installs(), 1);
  assert.ok(!fs.existsSync(x.deferred));
});

test('reinstall: a missing profile file installs', (t) => {
  const x = tree(t, { profile: false });
  const r = x.run({ DAYS: '6' });
  assert.equal(r.status, 0);
  assert.match(r.out, /reinstalled\n$/);
  assert.equal(x.installs(), 1);
});

test('reinstall: an unreadable profile (profile-days.sh fails) installs', (t) => {
  const x = tree(t);
  const r = x.run({ DAYS: '' });
  assert.equal(r.status, 0);
  assert.match(r.out, /reinstalled\n$/);
  assert.equal(x.installs(), 1);
});

test('reinstall: a phone whose app checks for no key, or another one, gets the app again before its profile runs out', (t) => {
  for (const installedKey of [null, 'KEY-OLD']) {
    const x = tree(t, { key: 'KEY-1', installedKey });
    const r = x.run({ DAYS: '6' });
    assert.equal(r.status, 0);
    assert.match(r.out, /reinstalled\n$/);
    assert.equal(x.installs(), 1);
  }
  const failed = tree(t, { key: 'KEY-1' });
  assert.equal(failed.run({ DAYS: '6', INSTALL_EXIT: '1' }).status, 1);
  assert.equal(failed.run({ DAYS: '6', INSTALL_EXIT: '1' }).status, 1, 'tried again at the next run');
  const current = tree(t, { key: 'KEY-1', installedKey: 'KEY-1' });
  assert.equal(current.run({ DAYS: '6' }).out, '');
  assert.equal(current.installs(), 0);
});
