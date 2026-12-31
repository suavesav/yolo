#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AGENTS, AGENT_NAMES, DEFAULT_AGENT } from '../host/agents.mjs';
import { installedRoot } from '../host/deploy.mjs';
import { REPO } from '../host/origin.mjs';

export { installedRoot, REPO };

const HERE = fileURLToPath(new URL('..', import.meta.url));
export const MIN_NODE = 22;
const LOCAL_BIN = path.join(os.homedir(), '.local', 'bin');

export function parseArgs(argv) {
  const out = { dir: null, yes: false, help: false, agent: null };
  const agent = (v) => {
    if (!AGENT_NAMES.includes(v)) throw new Error(`--agent must be one of ${AGENT_NAMES.join(', ')}`);
    out.agent = v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes' || a === '-y') out.yes = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--agent') agent(argv[++i]);
    else if (a.startsWith('--agent=')) agent(a.slice('--agent='.length));
    else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else if (out.dir === null) out.dir = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  return out;
}

export function configuredAgent(dir) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(path.join(dir, 'yolo.config.json'), 'utf8')); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  return AGENT_NAMES.includes(raw.agent) ? raw.agent : DEFAULT_AGENT;
}

export function chooseAgent({ flag = null, configured = null, installed = [] } = {}) {
  if (flag) return flag;
  if (configured) return configured;
  return installed.length === 1 ? installed[0] : null;
}

export function nextLine(agent, dir) {
  return agent === 'claude' ? `cd ${dir} && claude "/setup"` : `cd ${dir} && node bin/yolo.mjs --agent ${agent}`;
}

export function refusal({ platform = process.platform, node = process.versions.node } = {}) {
  if (platform !== 'darwin') return 'yolo needs a Mac: the host and Xcode run on macOS';
  if (Number.parseInt(node, 10) < MIN_NODE) return `Node ${MIN_NODE} or newer is needed; this is ${node}`;
  return null;
}

export function inspect(dir) {
  let entries;
  try { entries = fs.readdirSync(dir); } catch (e) {
    if (e.code === 'ENOENT') return 'absent';
    return 'other';
  }
  if (!entries.length) return 'empty';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (pkg.name === 'yolo' && fs.existsSync(path.join(dir, 'host', 'setup.mjs'))) return 'checkout';
  } catch {}
  return 'other';
}

export function handsOver({ here = HERE, dir, env = process.env } = {}) {
  if (env.YOLO_HANDED_OVER) return false;
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  return real(here) !== real(dir) && fs.existsSync(path.join(dir, 'bin', 'yolo.mjs'));
}

export function target({ dir = null, here = HERE, home = os.homedir(), installed = installedRoot(home) } = {}) {
  if (dir) return path.resolve(dir.replace(/^~(?=$|\/)/, home));
  let main = false;
  try { main = fs.statSync(path.join(here, '.git')).isDirectory(); } catch {}
  if (main && inspect(here) === 'checkout') return path.resolve(here);
  if (installed && inspect(installed) === 'checkout') return installed;
  return path.join(home, 'yolo');
}

const has = (cmd, args = ['--version'], env = process.env) => spawnSync(cmd, args, { stdio: 'ignore', env }).status === 0;

async function confirm(question, yes) {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim()); } finally { rl.close(); }
}

async function askAgent(installed, yes) {
  const fallback = installed[0] ?? DEFAULT_AGENT;
  if (yes || !process.stdin.isTTY) return fallback;
  console.log('Which coding agent builds your apps?');
  AGENT_NAMES.forEach((n, i) => console.log(`  ${i + 1}. ${AGENTS[n].name} (${AGENTS[n].bin})${installed.includes(n) ? ', installed' : ''}`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const a = (await rl.question(`[${AGENT_NAMES.indexOf(fallback) + 1}] `)).trim().toLowerCase();
      if (!a) return fallback;
      const pick = AGENT_NAMES[Number(a) - 1] ?? (AGENT_NAMES.includes(a) ? a : null);
      if (pick) return pick;
    }
  } finally { rl.close(); }
}

export async function useCheckout({
  dir, yes = false, here = HERE, env = process.env, argv = process.argv.slice(2),
  load = () => import('../host/update.mjs'), ask = confirm, spawn = spawnSync, say = console.log,
} = {}) {
  if (!env.YOLO_HANDED_OVER) {
    let stuck = false;
    try {
      const { update } = await load();
      const r = await update({ dir, say, confirm: ({ next, apps }) => ask(apps ? `${apps.length} app${apps.length > 1 ? 's' : ''} will need changes after this update, listed above. Go on?` : `Update this checkout to ${next}?`, yes) });
      stuck = r?.state === 'refused' || Boolean(r?.why);
    } catch (e) { say(`not updated: ${e.message}`); stuck = true; }
    if (stuck && !await ask('This yolo was not updated; the reason is above. Go on with the version that is installed?', yes)) {
      say('stopped: run this again when that is settled, or with --yes to go on with the installed version');
      return 1;
    }
    process.exitCode = 0;
  }
  if (!handsOver({ here, dir, env })) return null;
  const r = spawn(process.execPath, [path.join(dir, 'bin', 'yolo.mjs'), ...argv], { stdio: 'inherit', env: { ...env, YOLO_HANDED_OVER: '1' } });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`usage: npx github:suavesav/yolo [dir] [--agent ${AGENT_NAMES.join('|')}] [--yes]\n  dir      where the checkout goes (default ~/yolo)\n  --agent  the coding agent that builds the apps; asked when more than one fits\n  --yes    take the defaults: update an existing checkout and install the agent's CLI when it is missing, without asking`);
    return;
  }
  const no = refusal();
  if (no) throw new Error(no);

  const dir = target({ dir: args.dir });
  const state = inspect(dir);
  if (state === 'other') throw new Error(`${dir} exists and is not a yolo checkout; pass another folder`);
  if (state === 'checkout') {
    console.log(`using the checkout at ${dir}`);
    const handed = await useCheckout({ dir, yes: args.yes });
    if (handed !== null) { process.exitCode = handed; return; }
  } else {
    if (!has('xcode-select', ['-p'])) throw new Error('git needs the Xcode command line tools: run `xcode-select --install`, then this again');
    console.log(`cloning ${REPO} into ${dir}`);
    execFileSync('git', ['clone', REPO, dir], { stdio: 'inherit' });
    const { settleApps } = await import('../host/move-apps.mjs');
    await settleApps({ yoloDir: dir });
  }

  const env = { ...process.env, PATH: `${process.env.PATH || '/usr/bin:/bin'}:${LOCAL_BIN}` };
  delete env.YOLO_HANDED_OVER;
  const installed = AGENT_NAMES.filter((n) => has(AGENTS[n].bin, ['--version'], env));
  const agent = chooseAgent({ flag: args.agent, configured: configuredAgent(dir), installed }) ?? await askAgent(installed, args.yes);
  const { bin, install } = AGENTS[agent];
  const next = nextLine(agent, dir);
  if (!installed.includes(agent)) {
    console.log(`the ${bin} CLI is not installed. Its installer:\n  ${install}`);
    if (!await confirm('Run it now?', args.yes)) {
      console.log(`Install it, run \`${bin}\` once to sign in, then:\n  ${next}`);
      process.exitCode = 1;
      return;
    }
    try { execFileSync('/bin/bash', ['-o', 'pipefail', '-c', install], { stdio: 'inherit' }); } catch { throw new Error(`the ${bin} installer failed; see its output above`); }
    if (!has(bin, ['--version'], env)) throw new Error(`${bin} is still not on PATH; open a new terminal and run this again`);
  }

  if (!process.stdin.isTTY) {
    console.log(`not a terminal; in one, run:\n  ${next}`);
    process.exitCode = 1;
    return;
  }
  console.log(`opening ${bin} in ${dir} with the setup skill`);
  const r = spawnSync(bin, AGENTS[agent].setup, { cwd: dir, stdio: 'inherit', env });
  if (r.error) throw r.error;
  process.exitCode = r.status ?? 1;
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
