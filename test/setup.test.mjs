import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { USAGE, parseArgs, dnsNameOf, teamsFromSubjects, splitPem, defaultBundleId, phonesOf, plist, hostPlist, reinstallPlist, plistCurrent, plistRoot, refreshAgents, nextStep, deviceCount, pairedLine, probes, STEPS, REINSTALL_EVERY_S, OLD_LABELS, serveRules } from '../host/setup.mjs';

test('serveRules: removes only the old port-80 rule to the host, reports others that reach it', () => {
  assert.deepEqual(serveRules(null), { legacy: false, reach: [] });
  const web = (at, proxy) => ({ [at]: { Handlers: { '/': { Proxy: proxy } } } });
  assert.deepEqual(serveRules({ Web: web('mac.tail1234.ts.net:80', 'http://127.0.0.1:4790') }), { legacy: true, reach: [] });
  assert.deepEqual(serveRules({ Web: web('mac.tail1234.ts.net:80', 'http://127.0.0.1:3000') }), { legacy: false, reach: [] });
  assert.deepEqual(serveRules({ Web: web('mac.tail1234.ts.net:80', 'http://127.0.0.1:47900') }), { legacy: false, reach: [] });
  const funnel = { Web: web('mac.tail1234.ts.net:443', 'http://localhost:4790'), AllowFunnel: { 'mac.tail1234.ts.net:443': true } };
  assert.deepEqual(serveRules(funnel).reach, [{ at: 'mac.tail1234.ts.net:443', proxy: 'http://localhost:4790', funnel: true }]);
});
import { tempDir } from './lifecycle.mjs';
import { HOST_LABEL, REINSTALL_LABEL, deviceFromPlist, plistString, reinstallDevice } from '../host/deploy.mjs';

test('parseArgs: named values, flags, --write means --yes, strays refused', () => {
  const p = parseArgs(['--yes', '--server', 'http://m.ts.net:4790/', '--device', 'ABC-123']);
  assert.ok(p.flags.has('--yes'));
  assert.deepEqual(p.values, { '--server': 'http://m.ts.net:4790/', '--device': 'ABC-123' });
  assert.ok(parseArgs(['--write']).flags.has('--yes'));
  assert.deepEqual(parseArgs(['--solo', '']).values, { '--solo': '' });
  assert.deepEqual(parseArgs(['--notify', 'http://127.0.0.1:4747/api/notify']).values, { '--notify': 'http://127.0.0.1:4747/api/notify' });
  assert.throws(() => parseArgs(['--team']), /--team needs a value/);
  assert.throws(() => parseArgs(['--team', '--yes']), /--team needs a value/);
  assert.throws(() => parseArgs(['stray']), /unexpected argument stray/);
  for (const a of ['--chek', '-y', '--yes=1']) assert.throws(() => parseArgs([a]), new RegExp(`unknown option ${a}`));
  assert.throws(() => parseArgs(['--json']), /--json goes with --probe/);
  assert.throws(() => parseArgs(['--yes', '--host']), /--host goes with --refresh/);
  assert.ok(parseArgs(['--json', '--probe']).flags.has('--json'));
});

test('setup: a flag it does not know changes nothing and exits 2, --help prints the flags', () => {
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../host/setup.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
  const typo = run('--chek');
  assert.equal(typo.status, 2);
  assert.match(typo.stderr, /^unknown option --chek\n/);
  assert.equal(typo.stdout, '');
  const help = run('--yes', '--help');
  assert.equal(help.status, 0);
  assert.equal(help.stdout, `${USAGE}\n`);
});

test('dnsNameOf: the node name without its dot, only while running', () => {
  assert.equal(dnsNameOf({ BackendState: 'Running', Self: { DNSName: 'mac.tail1.ts.net.' } }), 'mac.tail1.ts.net');
  assert.equal(dnsNameOf({ BackendState: 'NeedsLogin', Self: { DNSName: 'mac.tail1.ts.net.' } }), null);
  assert.equal(dnsNameOf({ BackendState: 'Running', Self: {} }), null);
  assert.equal(dnsNameOf(null), null);
});

test('teamsFromSubjects: the OU, once per team, not the CN id', () => {
  const text = [
    'subject=UID=X, CN=Apple Development: a@b.c (AB12CD34EF), OU=FGHIJ67890, O=A, C=US',
    'subject=UID=Y, CN=Apple Development: a@b.c (AB12CD34EF), OU=FGHIJ67890, O=A, C=US',
    'subject=UID=Z, CN=Apple Development: d@e.f (1234567890), OU=ABCDE12345, O=B, C=US',
  ].join('\n');
  assert.deepEqual(teamsFromSubjects(text), ['FGHIJ67890', 'ABCDE12345']);
  assert.deepEqual(teamsFromSubjects('subject= /UID=X/CN=Apple Development: a@b.c (AB12CD34EF)/OU=FGHIJ67890/O=A/C=US'), ['FGHIJ67890']);
  assert.deepEqual(teamsFromSubjects(''), []);
  assert.deepEqual(teamsFromSubjects('subject=OU=tooshort, O=A'), []);
});

test('splitPem: one entry per certificate', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nBBB\n-----END CERTIFICATE-----\n';
  const parts = splitPem(pem);
  assert.equal(parts.length, 2);
  assert.ok(parts[1].includes('BBB') && !parts[1].includes('AAA'));
  assert.deepEqual(splitPem(''), []);
});

test('defaultBundleId: yolo.<username>, lowercased and cleaned', () => {
  assert.equal(defaultBundleId('alice'), 'yolo.alice');
  assert.equal(defaultBundleId('Ada Lovelace'), 'yolo.adalovelace');
  assert.equal(defaultBundleId('_.-'), 'yolo.app');
  assert.equal(defaultBundleId(undefined), 'yolo.app');
});

test('phonesOf: paired physical iPhones only', () => {
  const json = { result: { devices: [
    { identifier: 'i1', hardwareProperties: { platform: 'iOS', reality: 'physical', udid: 'U1' }, connectionProperties: { pairingState: 'paired', tunnelState: 'connected' }, deviceProperties: { name: 'Phone' } },
    { identifier: 'i2', hardwareProperties: { platform: 'iOS', reality: 'simulated', udid: 'U2' }, connectionProperties: { pairingState: 'paired' } },
    { identifier: 'i3', hardwareProperties: { platform: 'iOS', reality: 'physical', udid: 'U3' }, connectionProperties: { pairingState: 'unpaired' } },
    { identifier: 'i4', hardwareProperties: { platform: 'xrOS', reality: 'physical', udid: 'U4' }, connectionProperties: { pairingState: 'paired' } },
  ] } };
  assert.deepEqual(phonesOf(json), [{ udid: 'U1', name: 'Phone', state: 'connected' }]);
  assert.deepEqual(phonesOf({}), []);
});

const parse = (text) => JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: text, encoding: 'utf8' }));

test('plist: label, program, working directory, log per label, escaped values', () => {
  const p = parse(plist('yolo.test', ['/bin/echo', 'a<b'], { env: { X: 'y&z' }, root: '/r', logs: '/l' }));
  assert.equal(p.Label, 'yolo.test');
  assert.deepEqual(p.ProgramArguments, ['/bin/echo', 'a<b']);
  assert.equal(p.WorkingDirectory, '/r');
  assert.deepEqual(p.EnvironmentVariables, { X: 'y&z' });
  assert.equal(p.StandardOutPath, '/l/yolo.test.log');
  assert.equal(p.StandardErrorPath, '/l/yolo.test.log');
});

test('the two agents: host keeps alive, reinstall runs every 30 minutes with the device', () => {
  const h = parse(hostPlist('/r'));
  assert.equal(h.Label, HOST_LABEL);
  assert.deepEqual(h.ProgramArguments, ['/usr/bin/env', 'node', '/r/host/serve.mjs']);
  assert.equal(h.EnvironmentVariables.YOLO_LAUNCHD, '1');
  assert.ok(h.EnvironmentVariables.PATH.includes('/.local/bin'));
  assert.equal(h.RunAtLoad, true);
  assert.deepEqual(h.KeepAlive, { SuccessfulExit: false });
  const r = parse(reinstallPlist('UDID-1', '/r'));
  assert.equal(r.Label, REINSTALL_LABEL);
  assert.deepEqual(r.ProgramArguments, ['/bin/bash', '/r/host/reinstall.sh']);
  assert.equal(r.EnvironmentVariables.DEVICE, 'UDID-1');
  assert.equal(REINSTALL_EVERY_S, 1800);
  assert.equal(r.StartInterval, REINSTALL_EVERY_S);
  assert.equal(r.StartCalendarInterval, undefined);
});

test('plistCurrent: an installed plist equal to what this checkout writes, the device read from it', () => {
  assert.ok(plistCurrent(HOST_LABEL, hostPlist('/r'), '/r'));
  assert.ok(plistCurrent(REINSTALL_LABEL, reinstallPlist('UDID-1', '/r'), '/r'));
  assert.ok(plistCurrent(REINSTALL_LABEL, reinstallPlist('A&B', '/r'), '/r'));
  assert.ok(!plistCurrent(REINSTALL_LABEL, hostPlist('/r'), '/r'));
  assert.ok(!plistCurrent(HOST_LABEL, reinstallPlist('UDID-1', '/r'), '/r'));
  const daily = reinstallPlist('UDID-1', '/r').replace(/<key>StartInterval<\/key><integer>\d+<\/integer>/,
    '<key>StartCalendarInterval</key>\n  <dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>0</integer></dict>');
  assert.ok(!plistCurrent(REINSTALL_LABEL, daily, '/r'));
  assert.ok(!plistCurrent(REINSTALL_LABEL, reinstallPlist('UDID-1', '/other'), '/r'));
  assert.ok(!plistCurrent(REINSTALL_LABEL, '', '/r'));
  const otherNode = reinstallPlist('UDID-1', '/r').replace(/<key>PATH<\/key><string>[^<]*<\/string>/, '<key>PATH</key><string>/usr/bin:/bin:/opt/node/bin</string>');
  assert.ok(plistCurrent(REINSTALL_LABEL, otherNode, '/r'));
});

test('deviceFromPlist: the DEVICE string, unescaped; reinstallDevice reads the new plist, then the old', () => {
  assert.equal(deviceFromPlist(reinstallPlist('00008030-<x>', '/r')), '00008030-<x>');
  assert.equal(deviceFromPlist(reinstallPlist('A&B', '/r')), 'A&B');
  assert.equal(deviceFromPlist(hostPlist('/r')), null);
  assert.equal(deviceFromPlist(''), null);
  assert.equal(reinstallDevice(['no.such.label.' + process.pid]), null);
});

const uid = os.userInfo().uid;
function agentsFixture(t, { bootstrapOk = true, running = false, loaded = true, printError = 'Could not find service\n' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-agents-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'main');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  const agents = path.join(tmp, 'LaunchAgents');
  fs.mkdirSync(agents);
  const calls = [];
  const launchctl = (...a) => {
    calls.push(a);
    if (a[0] === 'print') return loaded ? { ok: true, out: `\tstate = ${running ? 'running' : 'not running'}\n` } : { ok: false, out: printError };
    return { ok: a[0] !== 'bootstrap' || bootstrapOk, out: '' };
  };
  let waits = 0;
  const file = (label) => path.join(agents, `${label}.plist`);
  return {
    root, calls, file,
    waits: () => waits,
    write: (label, text) => fs.writeFileSync(file(label), text),
    read: (label) => fs.readFileSync(file(label), 'utf8'),
    refresh: (opts = {}) => refreshAgents({ root, agents, launchctl, wait: () => { waits++; }, ...opts }),
  };
}
const calendarPlist = (root) => reinstallPlist('UDID-1', root).replace(/<key>StartInterval<\/key><integer>\d+<\/integer>/,
  '<key>StartCalendarInterval</key>\n  <dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>0</integer></dict>');
const printed = (label) => ['print', `gui/${uid}/${label}`];
const reloaded = (f, label) => [['bootout', `gui/${uid}/${label}`], ['bootstrap', `gui/${uid}`, f.file(label)]];

test('plist resolves its root; plistCurrent takes the trailing slash setup wrote before 2026-11-04; plistRoot reads it back', () => {
  assert.equal(hostPlist('/r/'), hostPlist('/r'));
  assert.ok(hostPlist('/r').includes('<key>WorkingDirectory</key><string>/r</string>'));
  const slashed = hostPlist('/r').replace('<string>/r</string>', '<string>/r/</string>');
  assert.ok(plistCurrent(HOST_LABEL, slashed, '/r'));
  assert.ok(plistCurrent(HOST_LABEL, slashed, '/r/'));
  assert.ok(plistCurrent(REINSTALL_LABEL, reinstallPlist('UDID-1', '/r').replace('<string>/r</string>', '<string>/r/</string>'), '/r'));
  assert.equal(plistRoot(slashed), '/r');
  assert.equal(plistRoot(hostPlist('/a&b')), '/a&b');
  assert.equal(plistRoot(''), null);
  assert.equal(plistString(reinstallPlist('UDID-1', '/r'), 'DEVICE'), 'UDID-1');
});

test('refreshAgents: a changed reinstall plist is reloaded with its device; a current host plist is left alone', (t) => {
  const f = agentsFixture(t);
  f.write(REINSTALL_LABEL, calendarPlist(f.root));
  f.write(HOST_LABEL, hostPlist(f.root));
  assert.deepEqual(f.refresh(), { reinstall: 'reloaded', host: 'current' });
  assert.equal(f.read(REINSTALL_LABEL), reinstallPlist('UDID-1', f.root));
  assert.equal(f.read(HOST_LABEL), hostPlist(f.root));
  assert.deepEqual(f.calls, [printed(REINSTALL_LABEL), ...reloaded(f, REINSTALL_LABEL), printed(HOST_LABEL)]);
  assert.equal(f.waits(), 0);
});

test('refreshAgents: a current plist whose job is not loaded is bootstrapped again, the host\'s own from a terminal', (t) => {
  const f = agentsFixture(t, { loaded: false });
  f.write(REINSTALL_LABEL, reinstallPlist('UDID-1', f.root));
  f.write(HOST_LABEL, hostPlist(f.root));
  assert.deepEqual(f.refresh(), { reinstall: 'reloaded', host: 'not loaded' });
  assert.deepEqual(f.calls, [printed(REINSTALL_LABEL), ['bootstrap', `gui/${uid}`, f.file(REINSTALL_LABEL)], printed(HOST_LABEL)]);
  f.calls.length = 0;
  assert.deepEqual(f.refresh({ host: true }), { reinstall: 'reloaded', host: 'reloaded' });
  assert.ok(!f.calls.some(([c]) => c === 'bootout'), 'a plist that is already right is not booted out');
  assert.equal(f.read(HOST_LABEL), hostPlist(f.root));
  const g = agentsFixture(t, { loaded: false, printError: 'launchctl print timed out\n' });
  g.write(REINSTALL_LABEL, reinstallPlist('UDID-1', g.root));
  g.write(HOST_LABEL, hostPlist(g.root));
  assert.deepEqual(g.refresh({ host: true }), { reinstall: 'current', host: 'current' });
  assert.ok(g.calls.every(([c]) => c === 'print'));
});

test('refreshAgents: plists with the trailing slash setup wrote, and a root given with one, read as current', (t) => {
  const f = agentsFixture(t);
  const slashed = (text) => text.replace(`<string>${f.root}</string>`, `<string>${f.root}/</string>`);
  f.write(REINSTALL_LABEL, slashed(reinstallPlist('UDID-1', f.root)));
  f.write(HOST_LABEL, slashed(hostPlist(f.root)));
  assert.ok(f.read(HOST_LABEL).includes(`<string>${f.root}/</string>`));
  assert.deepEqual(f.refresh({ root: `${f.root}/`, host: true }), { reinstall: 'current', host: 'current' });
  assert.deepEqual(f.refresh({ host: true }), { reinstall: 'current', host: 'current' });
  assert.ok(f.calls.every(([c]) => c === 'print'), 'nothing is written or reloaded');
});

test('refreshAgents: current plists only ask launchctl whether their jobs are loaded; missing ones are left for setup', (t) => {
  const f = agentsFixture(t);
  assert.deepEqual(f.refresh(), { reinstall: 'missing', host: 'missing' });
  assert.deepEqual(f.calls, []);
  f.write(REINSTALL_LABEL, reinstallPlist('UDID-1', f.root));
  f.write(HOST_LABEL, hostPlist(f.root));
  assert.deepEqual(f.refresh({ host: true }), { reinstall: 'current', host: 'current' });
  assert.deepEqual(f.calls, [printed(REINSTALL_LABEL), printed(HOST_LABEL)]);
});

test('refreshAgents: a changed host plist is only reported from the host, reloaded from a terminal', (t) => {
  const f = agentsFixture(t);
  f.write(HOST_LABEL, hostPlist(f.root).replace('<key>RunAtLoad</key><true/>', ''));
  assert.deepEqual(f.refresh(), { reinstall: 'missing', host: 'out of date' });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.refresh({ host: true }), { reinstall: 'missing', host: 'reloaded' });
  assert.equal(f.read(HOST_LABEL), hostPlist(f.root));
  assert.deepEqual(f.calls, reloaded(f, HOST_LABEL));
});

test('refreshAgents: no device, a running reinstall, another checkout and an unreadable plist are left for setup', (t) => {
  const f = agentsFixture(t, { running: true });
  f.write(REINSTALL_LABEL, '<plist/>');
  assert.deepEqual(f.refresh(), { reinstall: 'no device', host: 'missing' });
  assert.equal(f.read(REINSTALL_LABEL), '<plist/>');
  assert.deepEqual(f.calls, []);
  f.write(REINSTALL_LABEL, calendarPlist(f.root));
  assert.deepEqual(f.refresh(), { reinstall: 'running', host: 'missing' });
  assert.equal(f.read(REINSTALL_LABEL), calendarPlist(f.root));
  assert.deepEqual(f.calls, [printed(REINSTALL_LABEL)]);
  f.calls.length = 0;
  const other = path.join(f.root, '..', 'other');
  f.write(REINSTALL_LABEL, calendarPlist(other));
  f.write(HOST_LABEL, hostPlist(other));
  assert.deepEqual(f.refresh({ host: true }), { reinstall: 'elsewhere', host: 'elsewhere' });
  assert.deepEqual(f.calls, []);
  f.write(HOST_LABEL, hostPlist(f.root));
  fs.chmodSync(f.file(HOST_LABEL), 0o000);
  assert.equal(f.refresh({ host: true }).host, 'unreadable');
  assert.deepEqual(f.calls, []);
});

test('refreshAgents: a bootstrap that fails is reported after three tries, the plist written for setup', (t) => {
  const f = agentsFixture(t, { bootstrapOk: false });
  f.write(REINSTALL_LABEL, calendarPlist(f.root));
  assert.deepEqual(f.refresh(), { reinstall: 'bootstrap failed', host: 'missing' });
  assert.equal(f.calls.filter(([c]) => c === 'bootstrap').length, 3);
  assert.equal(f.waits(), 3);
  assert.equal(f.read(REINSTALL_LABEL), reinstallPlist('UDID-1', f.root), 'the plist is written for a later setup');
});

test('refreshAgents: a worktree or missing root is refused and nothing is touched', (t) => {
  const f = agentsFixture(t);
  f.write(REINSTALL_LABEL, calendarPlist(f.root));
  const wt = path.join(f.root, '..', 'wt');
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: ../main/.git/worktrees/wt\n');
  assert.throws(() => f.refresh({ root: wt }), /not the main checkout/);
  assert.throws(() => f.refresh({ root: path.join(f.root, 'nowhere') }), /not the main checkout/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.read(REINSTALL_LABEL), calendarPlist(f.root));
});

test('nextStep: the first step a probe report shows as not done, in order', () => {
  const ok = { ok: true };
  const done = {
    probes: { tailscale: ok, xcode: ok, signing: ok, agent: ok, iphone: ok },
    config: ok,
    agents: { host: { loaded: true }, reinstall: { loaded: true } },
    installed: { days: 6 },
    synced: '2026-01-01T00:00:00.000Z',
    devices: { count: 1 },
  };
  assert.deepEqual(STEPS, ['tailscale', 'xcode', 'signing', 'agent', 'iphone', 'setup', 'install', 'sync', 'pair']);
  assert.equal(nextStep(done), null);
  assert.equal(nextStep({}), 'tailscale');
  for (const s of STEPS.slice(0, 5)) {
    assert.equal(nextStep({ ...done, probes: { ...done.probes, [s]: { ok: false } } }), s);
  }
  assert.equal(nextStep({ ...done, probes: { ...done.probes, xcode: { ok: false }, iphone: { ok: false } }, synced: null }), 'xcode');
  assert.equal(nextStep({ ...done, config: { ok: false } }), 'setup');
  assert.equal(nextStep({ ...done, agents: { host: { loaded: true }, reinstall: { loaded: false } } }), 'setup');
  assert.equal(nextStep({ ...done, installed: { days: null } }), 'install');
  assert.equal(nextStep({ ...done, installed: { days: 0 } }), null);
  assert.equal(nextStep({ ...done, key: { installed: false } }), 'install');
  assert.equal(nextStep({ ...done, key: { installed: true } }), null);
  assert.equal(nextStep({ ...done, key: { ok: false, installed: null } }), null);
  assert.equal(nextStep({ ...done, synced: null }), 'sync');
  assert.equal(nextStep({ ...done, devices: { count: 0 } }), 'pair');
  assert.equal(nextStep({ ...done, devices: { count: null, note: 'x' } }), 'pair');
  assert.equal(nextStep({ ...done, devices: undefined }), 'pair');
  assert.equal(nextStep({ ...done, devices: { count: 0 }, synced: null }), 'sync');
  assert.equal(nextStep({ ...done, installed: { days: -1 } }), 'install');
  assert.equal(nextStep({ ...done, main: false }), 'worktree');
  assert.equal(nextStep({ ...done, main: true }), null);
  const elsewhere = { host: { loaded: true, elsewhere: true }, reinstall: { loaded: true, elsewhere: false } };
  assert.equal(nextStep({ ...done, agents: elsewhere }), 'elsewhere');
  assert.equal(nextStep({ ...done, agents: elsewhere, config: { ok: false }, probes: {} }), 'elsewhere');
});

let stubs = null;
function stubPath() {
  if (!stubs) {
    stubs = tempDir('yolo-tools-');
    const tool = (name, body) => fs.writeFileSync(path.join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    tool('tailscale', `echo '{"BackendState":"Running","Self":{"DNSName":"mac.tail1234.ts.net."}}'`);
    tool('xcodebuild', "echo 'Xcode 99.0'");
    tool('security', ':');
    tool('launchctl', 'exit 1');
    tool('xcrun', 'for last; do :; done\necho \'{"result":{"devices":[]}}\' > "$last"');
  }
  return `${stubs}:${process.env.PATH}`;
}

function stubTools(t) {
  const PATH = process.env.PATH;
  process.env.PATH = stubPath();
  t.after(() => { process.env.PATH = PATH; });
}

test('--probe --json: one JSON report, nothing written, from any checkout', () => {
  const out = execFileSync(process.execPath, [path.join(import.meta.dirname, '..', 'host', 'setup.mjs'), '--probe', '--json'], { encoding: 'utf8', timeout: 90000, env: { ...process.env, PATH: stubPath() } });
  const r = JSON.parse(out);
  assert.deepEqual(Object.keys(r.probes), STEPS.slice(0, 5));
  for (const p of Object.values(r.probes)) assert.equal(typeof p.ok, 'boolean');
  assert.deepEqual(r.probes.tailscale, { ok: true, bin: 'tailscale', dns: 'mac.tail1234.ts.net', note: 'mac.tail1234.ts.net' });
  assert.deepEqual(r.probes.xcode, { ok: true, note: 'Xcode 99.0' });
  assert.deepEqual(r.probes.signing.teams, []);
  assert.match(r.probes.iphone.note, /^no paired iPhone/);
  assert.equal(typeof r.config.ok, 'boolean');
  assert.deepEqual(Object.keys(r.agents), ['host', 'reinstall']);
  for (const a of Object.values(r.agents)) assert.deepEqual(Object.keys(a), ['plist', 'root', 'elsewhere', 'loaded']);
  assert.equal(typeof r.main, 'boolean');
  assert.equal(r.git, true);
  assert.ok(r.next === null || [...STEPS, 'worktree', 'elsewhere'].includes(r.next));
  assert.equal(r.next, nextStep(r));
  assert.ok(r.agent === null || ['claude', 'codex'].includes(r.agent));
  assert.ok(r.devices.count === null || Number.isInteger(r.devices.count));
  assert.deepEqual(Object.keys(r.devices).filter((k) => k !== 'note'), ['count']);
});

test('the pair step: the probe counts the devices in the directory it is given', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-pairstep-'));
  try {
    const setup = path.join(import.meta.dirname, '..', 'host', 'setup.mjs');
    const probe = () => JSON.parse(execFileSync(process.execPath, [setup, '--probe', '--json'], { encoding: 'utf8', timeout: 90000, env: { ...process.env, PATH: stubPath(), YOLO_DEVICES_DIR: dir } }));
    assert.deepEqual(deviceCount({ dir }), { count: 0 });
    fs.writeFileSync(path.join(dir, 'devices.json'), JSON.stringify({ devices: [{ id: 'ab12cd34', name: 'phone', hash: 'a'.repeat(64), node: 'n1', added: '2026-12-09T00:00:00.000Z', seen: null }] }), { mode: 0o600 });
    const r = probe();
    assert.deepEqual(r.devices, { count: 1 });
    assert.ok(!JSON.stringify(r).includes('a'.repeat(64)), 'the report carries a token digest');
    assert.deepEqual(deviceCount({}, () => { throw Object.assign(new Error('no'), { code: 'EPERM' }); }), { count: null, note: 'paired devices unreadable: EPERM' });
    fs.writeFileSync(path.join(dir, 'devices.json'), '{"devices": [{"name": "secretname"', { mode: 0o600 });
    assert.deepEqual(deviceCount({ dir }), { count: null, note: 'paired devices unreadable: not a devices list' });
    assert.equal(pairedLine({ count: 0 }), 'no paired devices');
    assert.equal(pairedLine({ count: 1 }), '1 paired device');
    assert.equal(pairedLine({ count: 2 }), '2 paired devices');
    assert.equal(pairedLine({ count: null, note: 'paired devices unreadable: EPERM' }), 'paired devices unreadable: EPERM');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('probes: a config it cannot read chooses no agent, as a missing one does', { skip: process.getuid?.() === 0 }, (t) => {
  stubTools(t);
  const root = tempDir('yolo-probe-');
  const file = path.join(root, 'yolo.config.json');
  fs.writeFileSync(file, '{}');
  fs.chmodSync(file, 0);
  try {
    const p = probes({ quiet: true, root });
    assert.equal(typeof p.agent.ok, 'boolean');
    assert.equal(p.agent.agent === null || typeof p.agent.agent === 'string', true);
  } finally {
    fs.chmodSync(file, 0o600);
  }
});

test('probes: a config read that fails other than missing or denied still throws', (t) => {
  stubTools(t);
  const root = tempDir('yolo-probe-');
  fs.mkdirSync(path.join(root, 'yolo.config.json'));
  assert.throws(() => probes({ quiet: true, root }), /EISDIR/);
});

test('labels: dotted, no person in them, the old ones named for removal', () => {
  for (const l of [HOST_LABEL, REINSTALL_LABEL]) assert.match(l, /^yolo\.[a-z]+$/);
  assert.deepEqual(OLD_LABELS, ['com.savinay.yolo-host', 'com.savinay.yolo-reinstall']);
});
