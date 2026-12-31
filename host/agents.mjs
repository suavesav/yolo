import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AGENT_NAMES, DEFAULT_AGENT, ConfigError, configPath, readConfig } from '../scripts/config.mjs';

import { modelFamily, sameFamily } from './launcher/model.js';

export { AGENT_NAMES, DEFAULT_AGENT };

export const AGENTS = {
  claude: {
    name: 'Claude Code',
    bin: 'claude',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    docs: 'https://code.claude.com/docs/en/setup',
    setup: ['/setup'],
  },
  codex: {
    name: 'Codex',
    bin: 'codex',
    install: 'npm install -g @openai/codex',
    docs: 'https://developers.openai.com/codex/cli',
    setup: ['Set up yolo on this Mac and iPhone: read .claude/skills/setup/SKILL.md and follow it. You are Codex, so the agent to pass to setup is codex.'],
  },
};

export function agentInfo(agent) {
  const a = AGENTS[agent];
  if (!a) throw new Error(`unknown agent ${agent}; one of ${AGENT_NAMES.join(', ')}`);
  return a;
}

export function configuredAgent(root) {
  if (!fs.existsSync(configPath(root))) return DEFAULT_AGENT;
  try { return readConfig(root).agent; } catch (e) {
    if (e instanceof ConfigError) throw new Error(e.message);
    throw e;
  }
}

const INSTALLED_TTL = 60 * 1000;
const installed = new Map();
const runnable = (file) => {
  try { return fs.statSync(file).isFile() && (fs.accessSync(file, fs.constants.X_OK), true); } catch { return false; }
};
export function installedAgents({ env = process.env, configured = DEFAULT_AGENT, binOf = (a) => AGENTS[a].bin, ttl = INSTALLED_TTL, now = Date.now() } = {}) {
  const names = Object.keys(AGENTS);
  const first = names.includes(configured) ? configured : DEFAULT_AGENT;
  const bins = names.map((a) => String(binOf(a) || ''));
  const key = JSON.stringify([env.PATH || '', first, bins]);
  const hit = installed.get(key);
  if (hit && now - hit.at < ttl) return [...hit.list];
  const dirs = String(env.PATH || '').split(':').filter((d) => path.isAbsolute(d));
  const found = (bin) => (bin.includes('/') ? path.isAbsolute(bin) && runnable(bin) : !!bin && dirs.some((d) => runnable(path.join(d, bin))));
  const list = [first, ...names.filter((a, i) => a !== first && found(bins[i]))];
  if (installed.size > 32) installed.clear();
  installed.set(key, { at: now, list });
  return [...list];
}

const versionOf = (slug) => (/\d+(\.\d+)*/.exec(slug)?.[0] ?? '0').split('.').map(Number);
const newer = (a, b) => {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};
export function newestModels(catalog) {
  const listed = (Array.isArray(catalog?.models) ? catalog.models : [])
    .filter((m) => m && m.visibility === 'list' && typeof m.slug === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/i.test(m.slug))
    .sort((a, b) => (a.priority ?? 1e9) - (b.priority ?? 1e9));
  const best = new Map();
  for (const { slug } of listed) {
    const f = modelFamily(slug);
    if (!best.has(f) || newer(slug, best.get(f))) best.set(f, slug);
  }
  return [...best.values()];
}

export function readCodexModels({ bin = AGENTS.codex.bin, env = process.env, timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    execFile(bin, ['debug', 'models'], { cwd: env.HOME || '/', env, timeout, maxBuffer: 16 * 1024 * 1024 }, (e, out) => {
      if (e) return resolve([]);
      try { resolve(newestModels(JSON.parse(out))); } catch { resolve([]); }
    }).stdin?.end();
  });
}

const offered = {};
export function setModels(agent, models) {
  if (models.length) offered[agent] = [...models];
  else delete offered[agent];
}
let reading = null;
export function readModels(agent, read) {
  reading = read.then((models) => { if (models.length) setModels(agent, models); return models.length > 0; }, () => false);
  return reading;
}
export const modelsRead = async () => { await reading; };
export const offeredModels = () => ({ ...offered });
export const currentModel = (agent, model) => (model && offered[agent] ? sameFamily(model, offered[agent]) || model : model);

export function newSession(agent) {
  return agent === 'claude' ? crypto.randomUUID() : null;
}

export const CLAUDE_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'TaskStop'];
export const CLAUDE_MIN = '2.1.314';

export function claudeTooOld(line) {
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  if (j?.type !== 'system' || j.subtype !== 'init') return null;
  const have = /^(\d+)\.(\d+)\.(\d+)/.exec(String(j.claude_code_version || ''))?.slice(1).map(Number);
  const need = CLAUDE_MIN.split('.').map(Number);
  const at = have ? need.findIndex((n, i) => n !== have[i]) : 0;
  if (have && (at < 0 || have[at] > need[at])) return null;
  return `Claude Code ${have ? have.join('.') : 'of an unknown version'} cannot run builds safely. Update it to ${CLAUDE_MIN} or later: claude update`;
}

export function claudeFlags(settings) {
  return ['--permission-mode', 'bypassPermissions', '--settings', settings, '--setting-sources', '', '--tools', CLAUDE_TOOLS.join(','),
    '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'];
}

export const CODEX_FLAGS = ['--json', '--ignore-user-config', '--ignore-rules', '--disable', 'apps', '--disable', 'plugins',
  '--disable', 'computer_use', '--disable', 'browser_use', '-c', 'web_search="disabled"'];

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export function agentArgv(agent, { prompt, session = null, resume = false, model = null, effort = null, settings = null, fence = [], docs = true }) {
  agentInfo(agent);
  if (resume && !session) throw new Error('a resumed run needs a session');
  if (effort && !EFFORTS.includes(effort)) throw new Error(`effort must be one of ${EFFORTS.join(', ')}`);
  if (agent === 'claude') {
    if (!session) throw new Error('a claude run needs a session id');
    return ['-p', prompt, resume ? '--resume' : '--session-id', session, ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), ...claudeFlags(settings)];
  }
  const reasoning = effort ? ['-c', `model_reasoning_effort="${effort === 'max' ? 'xhigh' : effort}"`] : [];
  const nodocs = docs ? [] : ['-c', 'project_doc_max_bytes=0'];
  const head = ['exec', ...(resume ? ['resume'] : []), ...CODEX_FLAGS, ...(model ? ['-m', model] : []), ...reasoning, ...nodocs, ...fence, '--'];
  return resume ? [...head, session, prompt] : [...head, prompt];
}

export function lostSession(err, out = '') {
  if (!/No conversation found with session ID/.test(String(err || ''))) return false;
  for (const line of String(out || '').split('\n')) {
    if (!line.trim()) continue;
    let j;
    try { j = JSON.parse(line); } catch { return false; }
    if (!j || typeof j !== 'object' || j.type !== 'result' || (j.num_turns ?? 0) !== 0) return false;
  }
  return true;
}

export function sessionOf(out, fallback = null) {
  const lines = String(out || '').trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let j;
    try { j = JSON.parse(lines[i]); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    if (typeof j.session_id === 'string' && j.session_id) return j.session_id;
    if (j.type === 'thread.started' && typeof j.thread_id === 'string' && j.thread_id) return j.thread_id;
  }
  return fallback;
}
