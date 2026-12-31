#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOST_LABEL, REINSTALL_LABEL, OLD_LABELS, deviceFromPlist, plistString } from './deploy.mjs';
import { CONFIG_NAME, ConfigError, readConfig, serverHost, validateConfig, writeConfig } from '../scripts/config.mjs';
import { AGENTS as CLIS, AGENT_NAMES } from './agents.mjs';
import { readNoFollow } from './nofollow.mjs';
import { appsLine, settleApps } from './move-apps.mjs';
import { appsRepo } from './repos.mjs';
import { installedVersion } from './version.mjs';
import { PAIR_TTL, listDevices, removeDevice, startPairing } from './devices.mjs';
import { ensureMacKey, installedKey, macKeyPath, macPublicKey } from './mac-key.mjs';
import { askConsent, consentPath, consented, readConsent } from './consent.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const AGENTS = path.join(os.homedir(), 'Library', 'LaunchAgents');
const LOGS = path.join(os.homedir(), 'Library', 'Logs');
export { OLD_LABELS };
export const PORT = 4790;
const APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const PATH_ENV = `/usr/bin:/bin:/usr/sbin:/sbin:${path.dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:${path.join(os.homedir(), '.local', 'bin')}`;

const VALUE_FLAGS = ['--server', '--team', '--bundle-id', '--agent', '--solo', '--notify', '--device', '--unpair'];
const FLAGS = ['--yes', '--write', '--probe', '--json', '--check', '--refresh', '--host', '--uninstall', '--devices', '--help'];
export const USAGE = `npm run setup -- [flags]
  no flags                    set up, or repair, this install
  --yes                       take the defaults without asking
  --server, --team, --bundle-id, --device, --agent, --solo, --notify <value>
                              set one value
  --check                     show the state of the install
  --probe [--json]            list the setup steps and the next one due
  --pair [name]               print a pairing code for a phone
  --devices                   list the paired phones
  --unpair <name|id>          remove a paired phone
  --refresh [--host]          reload the launchd jobs
  --uninstall                 remove the launchd jobs`;

export function parseArgs(argv) {
  const out = { flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pair') {
      out.flags.add(a);
      const v = argv[i + 1];
      if (v !== undefined && !v.startsWith('--')) { out.values[a] = v; i++; }
    } else if (VALUE_FLAGS.includes(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      out.values[a] = v;
      i++;
    } else if (FLAGS.includes(a)) out.flags.add(a);
    else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else throw new Error(`unexpected argument ${a}`);
  }
  for (const [part, whole] of [['--json', '--probe'], ['--host', '--refresh']]) if (out.flags.has(part) && !out.flags.has(whole)) throw new Error(`${part} goes with ${whole}`);
  if (out.flags.has('--write')) out.flags.add('--yes');
  return out;
}

export function dnsNameOf(status) {
  if (!status || status.BackendState !== 'Running') return null;
  const name = String(status.Self?.DNSName ?? '').replace(/\.$/, '');
  return name || null;
}

export function teamsFromSubjects(text) {
  const teams = [];
  for (const m of String(text).matchAll(/\bOU\s*=\s*([A-Z0-9]{10})\b/g)) if (!teams.includes(m[1])) teams.push(m[1]);
  return teams;
}

export function splitPem(text) {
  return String(text).split(/(?=-----BEGIN CERTIFICATE-----)/).filter((c) => c.includes('-----BEGIN CERTIFICATE-----'));
}

export function defaultBundleId(username) {
  const label = String(username ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '');
  return `yolo.${label || 'app'}`;
}

export function phonesOf(json) {
  const devices = json?.result?.devices ?? [];
  return devices
    .filter((d) => d.hardwareProperties?.platform === 'iOS'
      && d.hardwareProperties?.reality !== 'simulated'
      && d.connectionProperties?.pairingState === 'paired')
    .map((d) => ({
      udid: d.hardwareProperties?.udid ?? d.identifier,
      name: d.deviceProperties?.name ?? '?',
      state: d.connectionProperties?.tunnelState ?? '?',
    }));
}

export function plist(label, programArguments, { env = {}, body = '', root = ROOT, logs = LOGS } = {}) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const strings = programArguments.map((a) => `    <string>${esc(a)}</string>`).join('\n');
  const envText = Object.entries(env).map(([k, v]) => `    <key>${esc(k)}</key><string>${esc(v)}</string>`).join('\n');
  const log = esc(path.join(logs, `${label}.log`));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${esc(label)}</string>
  <key>ProgramArguments</key>
  <array>
${strings}
  </array>
  <key>WorkingDirectory</key><string>${esc(path.resolve(root))}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envText}
  </dict>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
${body}
</dict>
</plist>
`;
}

export function hostPlist(root = ROOT) {
  return plist(HOST_LABEL, ['/usr/bin/env', 'node', path.join(root, 'host', 'serve.mjs')], {
    root,
    env: { PATH: PATH_ENV, YOLO_LAUNCHD: '1' },
    body: `  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>AbandonProcessGroup</key><true/>`,
  });
}

export const REINSTALL_EVERY_S = 1800;
export function reinstallPlist(device, root = ROOT) {
  return plist(REINSTALL_LABEL, ['/bin/bash', path.join(root, 'host', 'reinstall.sh')], {
    root,
    env: { PATH: PATH_ENV, DEVICE: device },
    body: `  <key>StartInterval</key><integer>${REINSTALL_EVERY_S}</integer>`,
  });
}

export function plistCurrent(label, text, root = ROOT) {
  const want = label === HOST_LABEL ? hostPlist(root) : reinstallPlist(deviceFromPlist(text) ?? '', root);
  const noPath = (s) => s.replace(/<key>PATH<\/key><string>[^<]*<\/string>/, '');
  const noSlash = (s) => s.replace(/(<key>WorkingDirectory<\/key><string>[^<]*?)\/+(<\/string>)/, '$1$2');
  return noSlash(noPath(text)) === noSlash(noPath(want));
}

export function plistRoot(text) {
  const at = plistString(text, 'WorkingDirectory');
  return at === null ? null : at.replace(/\/+$/, '');
}

export const SYNC_FILE = 'shell-synced';

export const STEPS = ['tailscale', 'xcode', 'signing', 'agent', 'iphone', 'setup', 'install', 'sync', 'pair'];
export function nextStep(r) {
  if (r.main === false) return 'worktree';
  if (r.agents?.host?.elsewhere || r.agents?.reinstall?.elsewhere) return 'elsewhere';
  for (const s of STEPS.slice(0, 5)) if (!r.probes?.[s]?.ok) return s;
  if (!r.config?.ok || !r.agents?.host?.loaded || !r.agents?.reinstall?.loaded) return 'setup';
  if (r.installed?.days == null || r.installed.days < 0 || r.key?.installed === false) return 'install';
  if (!r.synced) return 'sync';
  if (!(r.devices?.count > 0)) return 'pair';
  return null;
}

export function keyState(root, dopts = {}, read = macPublicKey) {
  let key;
  try { key = read(dopts); } catch (e) {
    if (['EACCES', 'EPERM'].includes(e.code)) return { ok: false, installed: null, note: `the Mac's key is unreadable: ${e.code}` };
    return { ok: false, installed: false, note: `${e.message}; put a backup of it back, or delete it, then run npm run install-phone` };
  }
  if (!key) return { ok: false, installed: false, note: 'no Mac key yet; the host, setup and npm run install-phone each make it' };
  const on = installedKey(root);
  if (on === key) return { ok: true, installed: true, note: 'the installed app checks for this Mac' };
  return { ok: true, installed: false, note: `${on ? 'the installed app checks for another key' : 'the installed app does not check for this Mac yet'}, run npm run install-phone` };
}

export function deviceCount(opts = {}, list = listDevices) {
  try { return { count: list(opts).length }; } catch (e) { return { count: null, note: `paired devices unreadable: ${e.code || 'not a devices list'}` }; }
}

function run(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: 15000, ...opts });
  } catch { return null; }
}

function tailscaleBin() {
  for (const bin of ['tailscale', APP_CLI]) {
    if (run(bin, ['--version']) !== null) return bin;
  }
  return null;
}

function probeTailscale() {
  const bin = tailscaleBin();
  if (!bin) return { ok: false, note: 'not installed: https://tailscale.com/download, sign in, then run setup again' };
  let status = null;
  try { status = JSON.parse(run(bin, ['status', '--json']) ?? 'null'); } catch {}
  const dns = dnsNameOf(status);
  if (!dns) return { ok: false, bin, note: `not running (BackendState ${status?.BackendState ?? 'unknown'}): open Tailscale and sign in` };
  return { ok: true, bin, dns, note: dns };
}

function probeXcode() {
  const v = run('xcodebuild', ['-version']);
  if (!v) return { ok: false, note: 'xcodebuild not found: install Xcode from the App Store, open it once, then `sudo xcode-select -s /Applications/Xcode.app`' };
  return { ok: true, note: v.split('\n')[0] };
}

function probeTeams() {
  const pem = run('security', ['find-certificate', '-a', '-c', 'Apple Development', '-p']) ?? '';
  const subjects = splitPem(pem).map((c) => run('openssl', ['x509', '-noout', '-subject', '-checkend', '0'], { input: c }) ?? '').join('\n');
  const teams = teamsFromSubjects(subjects);
  if (!teams.length) {
    return { ok: false, teams, note: 'no Apple Development certificate: in Xcode, Settings > Accounts, add your Apple ID, then Manage Certificates > + > Apple Development' };
  }
  return { ok: true, teams, note: teams.length === 1 ? `team ${teams[0]}` : `teams ${teams.join(', ')}` };
}

export function agentStep(found, chosen = null) {
  const installed = AGENT_NAMES.filter((n) => found[n]);
  const how = (n) => `${CLIS[n].bin} (${CLIS[n].docs})`;
  if (chosen) {
    if (!found[chosen]) return { ok: false, agent: chosen, installed, note: `${CLIS[chosen].bin} not on PATH: ${CLIS[chosen].docs}, then \`${CLIS[chosen].bin}\` once to sign in` };
    return { ok: true, agent: chosen, installed, note: `${chosen}: ${found[chosen]}` };
  }
  if (!installed.length) return { ok: false, agent: null, installed, note: `no coding agent on PATH: install ${AGENT_NAMES.map(how).join(' or ')}, then run it once to sign in` };
  const which = installed.length === 1 ? installed[0] : null;
  return { ok: true, agent: which, installed, note: installed.map((n) => `${n}: ${found[n]}`).join(', ') + (which ? '' : '; setup asks which one builds, or pass --agent') };
}

function probeAgent(root) {
  const found = {};
  for (const n of AGENT_NAMES) {
    const v = run(CLIS[n].bin, ['--version'], { env: { ...process.env, PATH: PATH_ENV } });
    found[n] = v ? v.trim().split('\n')[0] : null;
  }
  let chosen = null;
  try { chosen = readConfig(root).agent; } catch (e) { if (!(e instanceof ConfigError) && !['ENOENT', 'EPERM', 'EACCES'].includes(e.code)) throw e; }
  return agentStep(found, chosen);
}

function probePhones() {
  const out = path.join(os.tmpdir(), `yolo-devices-${process.pid}.json`);
  try {
    if (run('xcrun', ['devicectl', 'list', 'devices', '--json-output', out], { timeout: 30000 }) === null) {
      return { ok: false, phones: [], note: 'devicectl failed: is Xcode installed and selected?' };
    }
    const phones = phonesOf(JSON.parse(fs.readFileSync(out, 'utf8')));
    if (!phones.length) return { ok: false, phones, note: 'no paired iPhone: connect it by USB, unlock it, tap Trust, enable Developer Mode (Settings > Privacy & Security)' };
    return { ok: true, phones, note: phones.map((p) => `${p.name} (${p.state})`).join(', ') };
  } catch (e) {
    return { ok: false, phones: [], note: `devicectl: ${e.message}` };
  } finally {
    fs.rmSync(out, { force: true });
  }
}

export function probes({ quiet = false, root = ROOT } = {}) {
  const p = {
    tailscale: probeTailscale(),
    xcode: probeXcode(),
    signing: probeTeams(),
    agent: probeAgent(root),
    iphone: probePhones(),
  };
  if (!quiet) for (const [name, r] of Object.entries(p)) console.log(`${name.padEnd(10)} ${r.ok ? 'ok' : '--'}  ${r.note}`);
  return p;
}

const uid = os.userInfo().uid;
const file = (label) => path.join(AGENTS, `${label}.plist`);

function launchctl(...a) {
  try {
    return { ok: true, out: execFileSync('launchctl', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }) };
  } catch (e) {
    return { ok: false, out: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

function bootstrap(plistPath) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = launchctl('bootstrap', `gui/${uid}`, plistPath);
    if (r.ok) return;
    execFileSync('sleep', ['1']);
    if (attempt === 2) {
      console.error(`launchctl bootstrap failed for ${plistPath}: ${r.out.trim()}`);
      process.exit(1);
    }
  }
}

export function refreshAgents({ root = ROOT, host = false, agents = AGENTS, launchctl: lc = launchctl, wait = () => execFileSync('sleep', ['1']) } = {}) {
  root = path.resolve(root);
  let main = false;
  try { main = fs.statSync(path.join(root, '.git')).isDirectory(); } catch {}
  if (!main) throw new Error(`${root} is not the main checkout`);
  const read = (label) => {
    try { return fs.readFileSync(path.join(agents, `${label}.plist`), 'utf8'); } catch (e) { return e.code === 'ENOENT' ? null : e; }
  };
  const load = (label) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (lc('bootstrap', `gui/${uid}`, path.join(agents, `${label}.plist`)).ok) return 'reloaded';
      wait();
    }
    return 'bootstrap failed';
  };
  const reload = (label, text) => {
    lc('bootout', `gui/${uid}/${label}`);
    fs.writeFileSync(path.join(agents, `${label}.plist`), text);
    return load(label);
  };
  const loaded = (label) => { const r = lc('print', `gui/${uid}/${label}`); return r.ok || !/Could not find service/.test(r.out); };
  const keep = (label, text) => {
    if (text === null) return 'missing';
    if (text instanceof Error) return 'unreadable';
    if (plistCurrent(label, text, root)) return loaded(label) ? 'current' : 'not loaded';
    const at = plistRoot(text);
    if (at !== null && at !== root) return 'elsewhere';
    return null;
  };
  const out = {};
  const r = read(REINSTALL_LABEL);
  out.reinstall = keep(REINSTALL_LABEL, r);
  if (out.reinstall === 'not loaded') out.reinstall = load(REINSTALL_LABEL);
  else if (out.reinstall === null) {
    const device = deviceFromPlist(r);
    if (!device) out.reinstall = 'no device';
    else if (/state = running/.test(lc('print', `gui/${uid}/${REINSTALL_LABEL}`).out)) out.reinstall = 'running';
    else out.reinstall = reload(REINSTALL_LABEL, reinstallPlist(device, root));
  }
  const h = read(HOST_LABEL);
  out.host = keep(HOST_LABEL, h);
  if (out.host === 'not loaded') { if (host) out.host = load(HOST_LABEL); }
  else if (out.host === null) out.host = host ? reload(HOST_LABEL, hostPlist(root)) : 'out of date';
  return out;
}

async function hostDeploy() {
  try {
    const r = await fetch(`http://127.0.0.1:${Number(process.env.PORT) || PORT}/api/deploy`, { signal: AbortSignal.timeout(2000) });
    return await r.json();
  } catch { return null; }
}

async function refresh(host) {
  refuseWorktree();
  if (host && (await hostDeploy())?.busy) {
    console.error('host busy; its own plist is left, run again when it is idle');
    host = false;
  }
  let r;
  try { r = refreshAgents({ host }); } catch (e) { console.log(JSON.stringify({ error: e.message })); process.exit(1); }
  console.log(JSON.stringify(r));
  if (Object.values(r).includes('bootstrap failed')) process.exit(1);
}

function refuseWorktree() {
  if (!fs.statSync(path.join(ROOT, '.git')).isDirectory()) {
    console.error('run setup from the main checkout, not a worktree');
    process.exit(1);
  }
}

function installAgents(device) {
  fs.mkdirSync(AGENTS, { recursive: true });
  fs.mkdirSync(LOGS, { recursive: true });
  for (const label of OLD_LABELS) {
    if (!fs.existsSync(file(label))) continue;
    launchctl('bootout', `gui/${uid}/${label}`);
    fs.rmSync(file(label), { force: true });
    console.log(`removed old agent ${label}`);
  }
  for (const [label, text] of [[REINSTALL_LABEL, reinstallPlist(device)], [HOST_LABEL, hostPlist()]]) {
    launchctl('bootout', `gui/${uid}/${label}`);
    fs.writeFileSync(file(label), text);
    bootstrap(file(label));
    console.log(`loaded ${file(label)}`);
  }
}

export function serveRules(status, port = PORT) {
  const out = { legacy: false, reach: [] };
  const target = new RegExp(`^(https?://)?(127\\.0\\.0\\.1|localhost|\\[::1\\])(:${port})(/|$)`);
  for (const [at, web] of Object.entries(status?.Web || {})) {
    for (const h of Object.values(web?.Handlers || {})) {
      if (typeof h?.Proxy !== 'string' || !target.test(h.Proxy)) continue;
      const funnel = Boolean(status?.AllowFunnel?.[at]);
      if (at.endsWith(':80') && !funnel) out.legacy = true;
      else out.reach.push({ at, proxy: h.Proxy, funnel });
    }
  }
  return out;
}

export function pairMessage({ name, code }, ttlMs = PAIR_TTL) {
  const min = Math.round(ttlMs / 60000);
  const row = "on Yolo's home screen, swipe in from the right edge, tap the Settings button at the top, then Pair this phone";
  const where = `On the phone, open Yolo and enter the code in the Pair prompt. If no prompt shows: ${row}.`;
  return `Pairing code for ${name}: ${code} (expires in ${min} minute${min === 1 ? '' : 's'}). ${where}`;
}

export function deviceLines(list) {
  if (!list.length) return ['no paired devices'];
  return list.map((d) => `${d.name}  id ${d.id}  node ${d.node ?? '-'}  added ${d.added}  ${d.signs ? 'merges yolo changes' : 'pair again to merge yolo changes'}${d.secure ? '' : '  not seen over https yet'}`);
}

function pair(name, opts = {}) {
  try { console.log(pairMessage(startPairing({ name, ...opts }))); } catch (e) { console.error(e.message); process.exit(1); }
}

function devices(opts = {}) {
  try { for (const l of deviceLines(listDevices(opts))) console.log(l); } catch (e) { console.error(e.message); process.exit(1); }
}

function unpair(key, opts = {}) {
  let d;
  try { d = removeDevice(key, opts); } catch (e) { console.error(e.message); process.exit(1); }
  if (!d) { console.error(`no paired device ${key}`); process.exit(1); }
  console.log(`removed ${d.name} (id ${d.id})`);
}

function uninstall() {
  for (const label of [HOST_LABEL, REINSTALL_LABEL, ...OLD_LABELS]) {
    if (!fs.existsSync(file(label))) continue;
    launchctl('bootout', `gui/${uid}/${label}`);
    fs.rmSync(file(label), { force: true });
    console.log(`removed ${label}`);
  }
  const apps = appsRepo(ROOT);
  if (apps) console.log(`your apps are kept in ${apps}`);
  if (fs.existsSync(macKeyPath())) console.log(`the Mac's key is kept in ${macKeyPath()}, so the installed app works again after another setup`);
}

export function pairedLine(d) {
  if (d?.count == null) return d?.note ?? 'paired devices unknown';
  return d.count === 0 ? 'no paired devices' : `${d.count} paired device${d.count === 1 ? '' : 's'}`;
}

export function consentState(opts = {}) {
  const c = readConsent(opts);
  if (c) return { accepted: true, note: `accepted ${c.by === 'phone' ? 'on the phone' : 'in the terminal'}, ${c.at}` };
  try {
    if (!fs.lstatSync(consentPath(opts.home)).isFile()) return { accepted: false, note: 'consent.json in ~/.config/yolo is a link or a folder; remove it, then accept again' };
    fs.accessSync(consentPath(opts.home), fs.constants.R_OK);
  } catch (e) {
    if (e.code !== 'ENOENT') return { accepted: null, note: `unreadable: ${e.code}` };
  }
  return { accepted: false, note: 'not accepted yet, builds do not start; open Yolo on the phone, or run npm run setup' };
}

function check(dopts = {}) {
  refuseWorktree();
  const version = installedVersion(ROOT);
  if (version) console.log(`yolo v${version}`);
  try {
    const c = readConfig(ROOT);
    console.log(`${CONFIG_NAME}: server ${c.server}, team ${c.team}, bundle id ${c.bundleId}, agent ${c.agent}${c.solo ? `, solo ${c.solo}` : ''}${c.notify ? `, notify ${c.notify}` : ''}`);
  } catch (e) {
    console.log(e instanceof ConfigError ? e.message : String(e));
  }
  console.log(appsLine(ROOT));
  console.log(pairedLine(deviceCount(dopts)));
  console.log(`Mac key: ${keyState(ROOT, dopts).note}`);
  console.log(`risks: ${consentState().note}`);
  for (const label of [HOST_LABEL, REINSTALL_LABEL]) {
    const exists = fs.existsSync(file(label));
    const r = launchctl('print', `gui/${uid}/${label}`);
    const state = r.ok ? ((r.out.match(/state = ([\w ]+)/) ?? [])[1] ?? 'loaded') : 'not loaded';
    let plistState = 'missing';
    if (exists) {
      try {
        plistState = plistCurrent(label, fs.readFileSync(file(label), 'utf8')) ? 'present' : 'out of date, run npm run setup';
      } catch { plistState = 'unreadable'; }
    }
    console.log(`${label}: plist ${plistState}, ${state}`);
  }
  for (const label of OLD_LABELS) {
    if (fs.existsSync(file(label))) console.log(`${label}: old agent still present, run npm run setup`);
  }
  const profile = path.join(ROOT, 'build', 'installed.mobileprovision');
  if (fs.existsSync(profile)) {
    try {
      const days = execFileSync(path.join(ROOT, 'host', 'profile-days.sh'), [profile], { encoding: 'utf8' }).trim();
      console.log(`installed profile expires in ${days} days`);
    } catch {
      console.log('installed profile unreadable; the next check reinstalls');
    }
  } else {
    console.log('no installed build yet');
  }
}

export function probeReport(dopts = {}) {
  const here = path.resolve(ROOT);
  const common = run('git', ['-C', ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'])?.trim() || null;
  const mainRoot = common ? path.dirname(common) : here;
  const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
  const report = { root: mainRoot, main: real(mainRoot) === real(here), git: common !== null, probes: probes({ quiet: true, root: mainRoot }) };
  try {
    const c = readConfig(mainRoot);
    report.config = { ok: true, server: c.server, team: c.team, bundleId: c.bundleId, agent: c.agent };
  } catch (e) {
    report.config = { ok: false, note: e instanceof ConfigError ? e.message : String(e) };
  }
  report.agent = report.config.agent ?? null;
  report.agents = {};
  for (const [name, label] of [['host', HOST_LABEL], ['reinstall', REINSTALL_LABEL]]) {
    const a = { plist: 'missing', root: null, elsewhere: false, loaded: launchctl('print', `gui/${uid}/${label}`).ok };
    try {
      const text = fs.readFileSync(file(label), 'utf8');
      a.plist = plistCurrent(label, text, mainRoot) ? 'current' : 'out of date';
      a.root = plistRoot(text);
      a.elsewhere = a.root !== null && real(a.root) !== real(mainRoot);
    } catch (e) { if (e.code !== 'ENOENT') a.plist = 'unreadable'; }
    report.agents[name] = a;
  }
  report.installed = { days: null };
  const profile = path.join(mainRoot, 'build', 'installed.mobileprovision');
  if (fs.existsSync(profile)) {
    const days = Number.parseInt(run(path.join(ROOT, 'host', 'profile-days.sh'), [profile]) ?? '', 10);
    if (Number.isFinite(days)) report.installed.days = days;
  }
  report.key = keyState(mainRoot, dopts);
  report.synced = null;
  if (common) { try { report.synced = readNoFollow(path.join(common, SYNC_FILE)).trim() || null; } catch {} }
  report.devices = deviceCount(dopts);
  report.consent = consentState();
  report.next = nextStep(report);
  return report;
}

function probe(json, dopts = {}) {
  const r = probeReport(dopts);
  if (json) { console.log(JSON.stringify(r, null, 2)); return; }
  for (const [name, p] of Object.entries(r.probes)) console.log(`${name.padEnd(10)} ${p.ok ? 'ok' : '--'}  ${p.note}`);
  console.log(`${'config'.padEnd(10)} ${r.config.ok ? `ok  ${r.config.server}, agent ${r.config.agent}` : `--  ${r.config.note}`}`);
  for (const [name, a] of Object.entries(r.agents)) console.log(`${name.padEnd(10)} ${a.loaded && !a.elsewhere ? 'ok' : '--'}  plist ${a.plist}, ${a.loaded ? 'loaded' : 'not loaded'}${a.elsewhere ? `, runs ${a.root}` : ''}`);
  const d = r.installed.days;
  console.log(`${'installed'.padEnd(10)} ${d === null ? '--  no installed build' : d < 0 ? '--  the installed profile has expired' : `ok  profile expires in ${d} days`}`);
  console.log(`${'Mac key'.padEnd(10)} ${r.key.ok && r.key.installed !== false ? 'ok' : '--'}  ${r.key.note}`);
  console.log(`${'synced'.padEnd(10)} ${r.synced ? `ok  ${r.synced}` : `--  ${r.git ? 'the phone has not reached this host' : 'not a git clone, so the host keeps no sync record'}`}`);
  console.log(`${'paired'.padEnd(10)} ${r.devices.count > 0 ? 'ok' : '--'}  ${pairedLine(r.devices)}`);
  console.log(`${'risks'.padEnd(10)} ${r.consent.accepted ? 'ok' : '--'}  ${r.consent.note}`);
  const stops = { worktree: `worktree: run this from the main checkout, ${r.root}`, elsewhere: 'elsewhere: the agents run another checkout; set up from there, or remove them there with npm run setup -- --uninstall' };
  console.log(`next: ${r.next === null ? 'nothing, setup is done' : stops[r.next] ?? r.next}`);
}

export const asksQuestions = (flags, stdin = process.stdin) => !flags.has('--yes') && Boolean(stdin.isTTY);

async function wizard({ flags, values }) {
  refuseWorktree();
  const interactive = asksQuestions(flags);
  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  rl?.on('SIGINT', () => { rl.close(); console.log('\nstopped; nothing set up'); process.exit(130); });
  if (interactive && !consented() && !await askConsent({ ask: (q) => rl.question(q) })) {
    rl.close();
    console.log('stopped; nothing set up');
    process.exit(1);
  }
  const p = probes();
  let current = null;
  try { current = readConfig(ROOT); } catch (e) { if (!(e instanceof ConfigError)) throw e; }
  if (current && p.tailscale.dns && serverHost(current.server) !== p.tailscale.dns) {
    console.log(`note: ${CONFIG_NAME} says ${serverHost(current.server)}, tailscale says ${p.tailscale.dns}; the config wins unless you change it here or pass --server`);
  }

  const ask = async (label, flag, fallback, check) => {
    const given = values[flag];
    if (given !== undefined) { check(given); return given; }
    if (!interactive) {
      if (fallback === null || fallback === undefined) throw new Error(`no ${label}; pass ${flag} <value>`);
      check(fallback);
      return fallback;
    }
    for (;;) {
      const answer = (await rl.question(`${label}${fallback != null ? ` [${fallback}]` : ''}: `)).trim();
      const v = answer || fallback;
      if (v === null || v === undefined || v === '') { console.log(`${label} is required`); continue; }
      try { check(v); return v; } catch (e) { console.log(e.message); }
    }
  };
  const field = (name) => (v) => validateConfig({ server: 'https://x.ts.net/', team: 'ABCDE12345', bundleId: 'yolo.x', [name]: v });

  try {
    const server = await ask('Server', '--server', current?.server ?? (p.tailscale.dns ? `https://${p.tailscale.dns}:${PORT}/` : null), (v) => { field('server')(v); serverHost(v); });
    const teamDefault = current?.team ?? (p.signing.teams.length === 1 ? p.signing.teams[0] : null);
    if (interactive && p.signing.teams.length > 1 && !current?.team) console.log(`teams found: ${p.signing.teams.join(', ')}`);
    const team = await ask('Apple team id', '--team', teamDefault, field('team'));
    const bundleId = await ask('Bundle id', '--bundle-id', current?.bundleId ?? defaultBundleId(os.userInfo().username), field('bundleId'));
    if (interactive && !current && p.agent.installed.length > 1) console.log(`coding agents found: ${p.agent.installed.join(', ')}`);
    const agent = await ask(`Coding agent (${AGENT_NAMES.join(' or ')})`, '--agent', current?.agent ?? p.agent.agent, field('agent'));
    if (!p.agent.installed.includes(agent)) console.log(`note: ${CLIS[agent].bin} is not on the host's PATH yet; builds fail until it is (${CLIS[agent].docs})`);
    const solo = values['--solo'] ?? current?.solo ?? '';
    field('solo')(solo);
    const notify = values['--notify'] ?? current?.notify ?? '';
    field('notify')(notify);
    const fromPlist = [REINSTALL_LABEL, ...OLD_LABELS].map((l) => { try { return deviceFromPlist(fs.readFileSync(file(l), 'utf8')); } catch { return null; } }).find(Boolean) ?? null;
    const phoneDefault = p.iphone.phones.length === 1 ? p.iphone.phones[0].udid : fromPlist;
    if (interactive && p.iphone.phones.length > 1) console.log(p.iphone.phones.map((x) => `  ${x.name}  ${x.udid}  ${x.state}`).join('\n'));
    const device = await ask('iPhone udid for the reinstall check', '--device', phoneDefault, (v) => { if (!/^[A-Za-z0-9-]{8,}$/.test(v)) throw new Error('a udid is letters, digits and hyphens'); });

    const conf = writeConfig({ server, team, bundleId, solo, notify, agent }, ROOT);
    console.log(`wrote ${CONFIG_NAME}`);
    ensureMacKey();
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'gen-xcodeproj.mjs')], { stdio: 'inherit' });
    if (p.tailscale.bin) {
      let status = null;
      try { status = JSON.parse(execFileSync(p.tailscale.bin, ['serve', 'status', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch {}
      const rules = serveRules(status);
      if (rules.legacy) run(p.tailscale.bin, ['serve', '--http=80', 'off']);
      for (const r of rules.reach) console.log(`warning: tailscale ${r.funnel ? 'funnel' : 'serve'} ${r.at} forwards to the host (${r.proxy}); callers through it arrive as loopback. Remove it with tailscale serve or funnel.`);
    }
    installAgents(device);
    await settleApps({ yoloDir: ROOT });
    console.log(`
Next: unlock the phone, keep it connected, and run
  npm run install-phone
Then open Yolo on the phone. It syncs from ${conf.server}
and that is the launcher; the Mac's host is already running under launchd.
Last, pair the phone: npm run setup -- --pair prints a code and where to
enter it. npm run setup -- --probe names the step that is due.`);
    if (!consented()) console.log('\nBuilds start once you accept the risks. The phone asks when you open Yolo.');
  } finally {
    rl?.close();
  }
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  let parsed;
  try { parsed = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); process.exit(2); }
  const { flags, values } = parsed;
  const dopts = process.env.YOLO_DEVICES_DIR ? { dir: process.env.YOLO_DEVICES_DIR } : {};
  if (flags.has('--help')) console.log(USAGE);
  else if (flags.has('--pair')) pair(values['--pair'], dopts);
  else if (flags.has('--devices')) devices(dopts);
  else if (values['--unpair'] !== undefined) unpair(values['--unpair'], dopts);
  else if (flags.has('--probe')) probe(flags.has('--json'), dopts);
  else if (flags.has('--check')) check(dopts);
  else if (flags.has('--uninstall')) uninstall();
  else if (flags.has('--refresh')) refresh(flags.has('--host')).catch((e) => { console.error(e.message); process.exit(1); });
  else wizard(parsed).catch((e) => { console.error(e instanceof ConfigError || e instanceof Error ? e.message : String(e)); process.exit(1); });
}
