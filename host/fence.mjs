import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { YOLO_READS } from './repos.mjs';

export const TEMPLATE = fileURLToPath(new URL('../deploy/agent-settings.json', import.meta.url));

export const CREDENTIAL_PATHS = ['~/.config/yolo', '~/.ssh', '~/.aws', '~/.npmrc', '~/.netrc', '~/.docker/config.json', '~/.kube'];

export const OVERLAY_NAME = 'fence.json';
export const overlayPath = (home = os.homedir()) => path.join(home, '.config', 'yolo', OVERLAY_NAME);

const RULE = /^(Read|Edit)\(.+\)$/;
export function readOverlay(file) {
  const fail = (what) => { throw new Error(`${file}: ${what}`); };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    let dangling = false;
    try { fs.lstatSync(file); dangling = true; } catch {}
    if (dangling) fail('is a link to a file that does not exist');
    return { deny: [], denyRead: [], denyWrite: [], allowRead: [] };
  }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { fail(e.message); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('must be a JSON object');
  const out = {};
  for (const key of ['deny', 'denyRead', 'denyWrite', 'allowRead']) {
    const list = raw[key] ?? [];
    if (!Array.isArray(list) || !list.every((x) => typeof x === 'string' && x)) fail(`${key} must be a list of strings`);
    out[key] = list;
  }
  for (const key of Object.keys(raw)) if (!(key in out)) fail(`unknown key ${key}; deny, denyRead, denyWrite and allowRead only`);
  for (const r of out.deny) if (!RULE.test(r)) fail(`deny rule must be Read(...) or Edit(...): ${r}`);
  for (const key of ['denyRead', 'denyWrite', 'allowRead']) {
    for (const p of out[key]) {
      if (!(p.startsWith('~/') || p.startsWith('/'))) fail(`${key} path must start with ~/ or /: ${p}`);
      if (/[*?[\]{}]/.test(p)) fail(`${key} path must be a path, not a pattern: ${p}`);
    }
  }
  return out;
}

export const LOCAL_NOTES = ['CLAUDE.local.md', 'AGENTS.override.md'];
export const REPO_CODE = [
  'host', 'Shell', 'scripts', 'apps', 'test', 'deploy', 'docs', 'changelog', 'build', 'bin', 'private',
  'package.json', 'install.sh', 'CLAUDE.md', 'AGENTS.md', 'README.md', '.gitignore', '.mcp.json',
  'yolo.config.json', 'yolo.config.example.json', 'LICENSE',
  'UPDATING.md',
  ...LOCAL_NOTES,
  '.claude/settings.json', '.claude/settings.local.json',
  '.claude/hooks', '.claude/skills', '.claude/commands', '.claude/agents', '.claude/plugins',
];
export const GIT_CODE = ['.git/config', '.git/hooks'];

export const GIT_FILES = ['refs/heads/main', 'main', 'refs/main', 'FETCH_HEAD', 'ORIG_HEAD', 'packed-refs', 'HEAD', 'index', 'shallow', 'commondir', 'config.worktree', 'builds.jsonl', 'agents-notice', 'shell-synced'];
export const GIT_DIRS = ['info', 'objects/info', 'refs/replace', 'refs/tags', 'refs/remotes', 'origin', 'refs/origin', 'refs/heads/origin', 'modules', 'builds', 'attach'];

function otherRepos(root, { yoloRoot, appsRoot }) {
  const others = [...new Set([yoloRoot, appsRoot].filter(Boolean).map((p) => path.resolve(p)))].filter((p) => p !== root);
  const writes = others.flatMap((dir) => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return [...new Set([...names, '.git'])].sort().map((n) => path.join(dir, n));
  });
  const yolo = yoloRoot && path.resolve(yoloRoot);
  const reads = others.includes(yolo) ? YOLO_READS.map((f) => path.join(yolo, f)).filter((f) => fs.existsSync(f)) : [];
  const hidden = others.flatMap((dir) => [path.join(dir, '.git'), path.join(dir, 'yolo.config.json')]);
  const rules = [...others.map((dir) => editRule(`/${dir}/**`)), ...others.flatMap((dir) => [readRule(`/${ruleName(dir)}/.git/**`), readRule(`/${ruleName(dir)}/yolo.config.json`)])];
  return { rules, writes, reads, hidden };
}

function worktreePaths(common, worktree) {
  if (!worktree) return { files: [], dirs: [] };
  let own = null;
  try { own = path.basename(/^gitdir: (.+)$/m.exec(fs.readFileSync(path.join(worktree, '.git'), 'utf8'))[1].trim()); } catch {}
  let names = [];
  try { names = fs.readdirSync(path.join(common, 'worktrees')); } catch {}
  const admin = (n) => path.join(common, 'worktrees', n);
  return {
    files: [path.join(worktree, '.git'), ...(own ? ['commondir', 'gitdir', 'config.worktree'].map((f) => path.join(admin(own), f)) : [])],
    dirs: names.filter((n) => n !== own).map(admin),
  };
}

export const HOME_RULES = ['~/.claude/rules'];

export const BROWSER_PROFILES = [
  '~/Library/Application Support/Google/Chrome',
  '~/Library/Application Support/Chromium',
  '~/Library/Application Support/Arc',
  '~/Library/Application Support/BraveSoftware',
  '~/Library/Application Support/Microsoft Edge',
  '~/Library/Application Support/Vivaldi',
  '~/Library/Application Support/Firefox',
  '~/Library/Safari',
  '~/Library/Containers/com.apple.Safari',
  '~/Library/Application Support/Claude',
];

export const HOME_READ = '~/';
export const HOME_ALLOW = ['~/.gitconfig', '~/.config/git'];
export const ALLOWED_SECRETS = ['~/.claude/.credentials.json'];

const movedDir = (v) => (v && path.isAbsolute(v) ? path.resolve(v) : null);
export const claudeDir = (env = process.env) => movedDir(env.CLAUDE_CONFIG_DIR) || '~/.claude';
export const codexDir = (env = process.env) => movedDir(env.CODEX_HOME) || '~/.codex';
const join = (d, ...f) => (d.startsWith('~/') ? [d, ...f].join('/') : path.join(d, ...f));

export const projectSlug = (dir) => realOf(path.resolve(dir)).replace(/[^a-zA-Z0-9]/g, '-');

const SLUG_MAX = 200;
export function projectFolders(claude, dir, home = os.homedir()) {
  const slug = projectSlug(dir);
  if (slug.length <= SLUG_MAX) return [join(claude, 'projects', slug)];
  const head = slug.slice(0, SLUG_MAX);
  let names = [];
  try { names = fs.readdirSync(path.join(expandHome(claude, home), 'projects')); } catch {}
  return names.filter((n) => n.length > SLUG_MAX && n.startsWith(head)).sort().map((n) => join(claude, 'projects', n));
}

export function agentSecrets(env = process.env, home = os.homedir()) {
  const c = claudeDir(env);
  const x = codexDir(env);
  return [
    [join(c, 'ide'), true], [join(c, 'history.jsonl'), false], [join(c, '.credentials.json'), false],
    [movedDir(env.CLAUDE_CONFIG_DIR) ? join(c, '.claude.json') : '~/.claude.json', false],
    ...marketplaces(c, home).map((m) => [join(m, '.git', 'config'), false]),
    [join(x, 'config.toml'), false], [join(x, 'sessions'), true], [join(x, 'history.jsonl'), false], [join(x, 'auth.json'), false],
  ];
}

function marketplaces(c, home) {
  const dir = join(c, 'plugins', 'marketplaces');
  let names = [];
  try { names = fs.readdirSync(expandHome(dir, home), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch {}
  return names.map((n) => join(dir, n));
}

export const MARKETPLACE_GIT = (env = process.env) => {
  const d = join(claudeDir(env), 'plugins', 'marketplaces');
  return `Read(${d.startsWith('~/') ? '' : '/'}${ruleName(d)}/*/.git/config)`;
};

export function agentState(agent, { env = process.env, worktree, home = os.homedir() } = {}) {
  const there = (p) => fs.existsSync(expandHome(p, home));
  if (agent === 'claude') {
    const c = claudeDir(env);
    return [join(c, 'shell-snapshots'), ...(worktree ? projectFolders(c, worktree, home) : [])];
  }
  if (agent === 'codex') {
    const x = codexDir(env);
    return [join(x, 'shell_snapshots'), ...[join(x, 'packages'), join(x, 'skills'), join(x, 'tmp', 'arg0')].filter(there)];
  }
  return [];
}

const skillDirs = (agent, env) => (agent === 'codex' ? [join(codexDir(env), 'skills')] : []);

function linkTargets(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names.sort()) {
    const p = path.join(dir, n);
    try { if (fs.lstatSync(p).isSymbolicLink()) out.push(fs.realpathSync(p)); } catch {}
  }
  return out;
}

function packageOf(file, stop) {
  for (let d = path.dirname(file); d !== path.dirname(d) && d !== stop; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'codex-package.json'))) return d;
    if (d.split(path.sep).includes('node_modules') && fs.existsSync(path.join(d, 'package.json'))) return d;
  }
  return null;
}

export function agentInstall(bin, env = process.env, home = os.homedir()) {
  const hit = agentPath(bin, env);
  if (!hit) return null;
  const real = fs.realpathSync(hit);
  return packageOf(real, path.resolve(home)) || real;
}

export function agentPath(bin, env = process.env) {
  if (!bin) return null;
  const dirs = String(env.PATH || '').split(':').filter((d) => path.isAbsolute(d));
  const hits = String(bin).includes('/') ? [path.resolve(bin)] : dirs.map((d) => path.join(d, bin));
  for (const f of hits) {
    try { if (fs.statSync(fs.realpathSync(f)).isFile()) return f; } catch {}
  }
  return null;
}

export function linkHops(file) {
  const hops = [];
  let rest = path.resolve(file).split('/').filter(Boolean);
  let cur = '/';
  for (let n = 0; rest.length && n < 64; n++) {
    const next = path.join(cur, rest.shift());
    let st;
    try { st = fs.lstatSync(next); } catch { break; }
    if (!st.isSymbolicLink()) { cur = next; continue; }
    hops.push(next);
    let to;
    try { to = fs.readlinkSync(next); } catch { break; }
    rest = [...path.resolve(cur, to).split('/').filter(Boolean), ...rest];
    cur = '/';
  }
  return hops;
}

export const SHIMS = [
  { name: 'volta', marker: '/.volta/bin', entries: (r) => [`${r}/.volta/bin`, `${r}/.volta/tools`] },
  { name: 'asdf', marker: '/.asdf/shims', entries: (r) => [`${r}/.asdf/shims`, `${r}/.asdf/installs`, `${r}/.asdf/plugins`, `${r}/.tool-versions`] },
  { name: 'mise', marker: '/mise/shims', entries: (r) => [`${r}/mise`] },
  { name: 'fnm', marker: '/fnm_multishells', entries: (r) => [`${r}/fnm_multishells`] },
];

export function toolInstalls(env = process.env, home = os.homedir()) {
  const installs = [];
  const managers = [];
  const hops = [];
  for (const bin of ['node', 'npm', 'npx']) {
    const hit = onPath(bin, env);
    if (!hit) continue;
    const shim = SHIMS.find((s) => hit.includes(`${s.marker}/`));
    if (shim && !managers.some((m) => m.name === shim.name)) {
      const entries = shim.entries(hit.slice(0, hit.indexOf(shim.marker))).filter((p) => fs.existsSync(p));
      managers.push({ name: shim.name, shim: hit, entries });
    }
    const real = realOf(hit);
    installs.push(bin === 'node' ? nodeInstall(real) : packageOf(real, path.resolve(home)) || real);
    hops.push(...linkHops(hit));
  }
  return { installs: [...new Set(installs)], managers, hops: [...new Set(hops)] };
}

function onPath(bin, env) {
  for (const d of String(env.PATH || '').split(':').filter((x) => path.isAbsolute(x))) {
    const f = path.join(d, bin);
    try { if (fs.statSync(f).isFile()) { fs.accessSync(f, fs.constants.X_OK); return f; } } catch {}
  }
  return null;
}

export function nodeInstall(execPath = process.execPath) {
  let real = execPath;
  try { real = fs.realpathSync(execPath); } catch {}
  const prefix = path.dirname(path.dirname(real));
  try { if (fs.statSync(path.join(prefix, 'lib', 'node_modules')).isDirectory()) return prefix; } catch {}
  return real;
}

const gitCache = new Map();
const GIT_KEYS = '^(include(if\\..*)?\\.path|core\\.(excludesfile|attributesfile))$';
export function gitConfigFiles(home, env = process.env, warn = (m) => console.warn(m)) {
  const roots = ['.gitconfig', '.config/git/config'].map((f) => path.join(home, f));
  const stamp = roots.map((f) => { try { const st = fs.statSync(f); return `${st.mtimeMs}:${st.size}`; } catch { return '-'; } }).join(',');
  const key = `${home}\0${env.PATH || ''}\0${stamp}`;
  const hit = gitCache.get(key);
  if (hit && Date.now() - hit.at < 5000) return [...hit.files];
  const files = readGitConfigFiles(home, env, roots, warn);
  if (gitCache.size > 32) gitCache.clear();
  gitCache.set(key, { at: Date.now(), files });
  return [...files];
}

function readGitConfigFiles(home, env, roots, warn) {
  const out = new Set();
  const queue = roots.filter((f) => fs.existsSync(f));
  while (queue.length) {
    const file = queue.shift();
    if (out.has(file)) continue;
    out.add(file);
    let text = '';
    try {
      text = execFileSync('git', ['config', '--file', file, '--no-includes', '-z', '--get-regexp', GIT_KEYS], {
        env: { PATH: env.PATH || '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
      });
    } catch (e) {
      if (e.status !== 1) warn(`fence: git could not read ${file}`);
      continue;
    }
    for (const entry of text.split('\0').filter(Boolean)) {
      const nl = entry.indexOf('\n');
      const name = entry.slice(0, nl);
      const value = entry.slice(nl + 1);
      const include = name.endsWith('.path');
      let p = value === '~' || value.startsWith('~/') ? expandHome(value, home) : value;
      if (!path.isAbsolute(p)) {
        if (include && p) p = path.resolve(path.dirname(file), p);
        else { warn(`fence: cannot resolve ${name} = ${value} in ${file}`); continue; }
      }
      if (include) queue.push(p); else out.add(p);
    }
  }
  return [...out];
}

const realOf = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

function tooWide(p, home, denied, { state = false, named = false } = {}) {
  for (const q of new Set([path.resolve(p), realOf(p)])) {
    if (within(home, q)) return 'home or above it';
    const under = denied.find((d) => within(q, d));
    if (under) return `${under === q ? '' : 'inside '}${under}, which the fence denies`;
    const holds = denied.find((d) => d !== q && within(d, q));
    if (holds) return `a folder holding ${holds}`;
    if (!state && !named && path.dirname(q) === home) {
      let dir = false;
      try { dir = fs.statSync(q).isDirectory(); } catch {}
      if (dir) return 'a folder directly in home';
    }
  }
  return null;
}

export function readAllow({ home = os.homedir(), worktree, common, agent = 'claude', agentBin = agent, env = process.env, execPath = process.execPath, tmp = os.tmpdir(), denied = [], overlay = [], warn = (m) => console.warn(m), log = (m) => console.log(m) } = {}) {
  const h = path.resolve(home);
  const fixed = [...(worktree ? [path.resolve(worktree)] : []), ...(common ? [common] : []), ...HOME_ALLOW, path.resolve(tmp)];
  const base = agent === 'claude' ? claudeDir(env) : agent === 'codex' ? codexDir(env) : null;
  const baseAbs = base && path.resolve(expandHome(base, h));
  const keep = (opts = {}) => (p) => {
    const why = tooWide(expandHome(p, h), h, opts.state ? denied.filter((d) => !within(d, baseAbs)) : denied, opts);
    if (why) warn(`fence: not reading back ${p}: it is ${why}`);
    return !why;
  };
  const baseOk = base && !within(h, baseAbs) && !within(h, realOf(baseAbs));
  if (base && !baseOk) warn(`fence: not reading back ${base}: it is home or above it`);
  const state = baseOk ? agentState(agent, { env, worktree, home: h }).filter(keep({ state: true })) : [];
  const skills = skillDirs(agent, env).filter((d) => state.includes(d)).flatMap((d) => linkTargets(expandHome(d, h)));
  const tools = agent ? toolInstalls(env, h) : { installs: [], managers: [], hops: [] };
  const agentHit = agent ? agentPath(agentBin, env) : null;
  const hops = [...(agentHit ? linkHops(agentHit) : []), ...tools.hops].filter((p) => within(p, h) && p !== h);
  const managed = [];
  for (const m of tools.managers) {
    const kept = m.entries.filter(keep({ named: true }));
    if (kept.length) log(`fence: ${m.shim} is ${m.name}'s shim; reading back ${kept.join(', ')}`);
    managed.push(...kept);
  }
  const installs = [...(agent ? [agentInstall(agentBin, env, h), ...tools.installs].filter(Boolean) : []), nodeInstall(execPath)];
  const derived = [
    ...state,
    ...managed,
    ...[...skills, ...installs, ...gitConfigFiles(h, env, warn), ...hops].filter(keep()),
    ...overlay.filter(keep()),
  ];
  const hopSet = new Set(hops);
  const installSet = new Set(installs.map((p) => path.resolve(expandHome(p, h))));
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const list = [];
  for (const p of [...fixed, ...derived]) {
    const abs = path.resolve(expandHome(p, h));
    const real = realOf(abs);
    if (within(abs, h)) list.push(p);
    const ownTarget = !hopSet.has(p) || !isDir(real) || installSet.has(real);
    if (real !== abs && within(real, h) && ownTarget) list.push(real);
  }
  const seen = new Set();
  return list.filter((p) => { const k = path.resolve(expandHome(p, h)); return !seen.has(k) && seen.add(k); });
}

export const ruleName = (p) => p.split('/').map((s) => s
  .replace(/[[\]*?\\]/g, '\\$&')
  .replace(/^[#!]/, '\\$&')
  .replace(/ +$/, (m) => m.replace(/ /g, '\\ '))).join('/');

export function homeReadDenies(home, allowed) {
  const out = [];
  const inside = allowed.filter((a) => within(a, home) && a !== home);
  const fail = (p, e) => new Error(`the claude fence cannot list ${p}: ${e.code || e.message}`);
  const walk = (dir, up) => {
    let names;
    try { names = fs.readdirSync(dir).sort(); } catch (e) { throw fail(dir, e); }
    for (const n of names) {
      const p = path.join(dir, n);
      const real = realOf(p);
      const forms = [p, real];
      if (inside.some((a) => forms.some((f) => within(f, a)))) continue;
      if (!up.has(real) && inside.some((a) => forms.some((f) => within(a, f)))) { walk(p, new Set([...up, real])); continue; }
      let isDir = false;
      try { isDir = fs.lstatSync(p).isDirectory(); } catch {
        out.push(`Read(/${ruleName(p)})`, `Read(/${ruleName(p)}/**)`);
        continue;
      }
      out.push(isDir || up.has(real) ? `Read(/${ruleName(p)}/**)` : `Read(/${ruleName(p)})`);
    }
  };
  walk(home, new Set([realOf(home)]));
  return out;
}

export const GIT_RULES = ['Edit(//**/.git/config)', 'Edit(//**/.git/hooks/**)'];

function validateTemplate(conf) {
  const fail = (what) => { throw new Error(`deploy/agent-settings.json: ${what}`); };
  const sb = conf?.sandbox || {};
  if (sb.enabled !== true) fail('sandbox.enabled must be true');
  if (sb.failIfUnavailable !== true) fail('sandbox.failIfUnavailable must be true');
  if (sb.allowUnsandboxedCommands !== false) fail('sandbox.allowUnsandboxedCommands must be false');
  if (sb.excludedCommands?.length) fail('sandbox.excludedCommands must be absent');
  if (sb.network?.strictAllowlist !== true) fail('sandbox.network.strictAllowlist must be true');
  if (conf.permissions?.blockWritesOutsideWorkingDirectories !== true) fail('permissions.blockWritesOutsideWorkingDirectories must be true');
  if (!sb.filesystem?.denyRead?.includes(HOME_READ)) fail(`sandbox.filesystem.denyRead must include ${HOME_READ}`);
  if (!Array.isArray(sb.filesystem?.allowRead)) fail('sandbox.filesystem.allowRead must be a list');
  for (const p of [...CREDENTIAL_PATHS, ...ALLOWED_SECRETS]) {
    if (!sb.filesystem?.denyRead?.includes(p)) fail(`sandbox.filesystem.denyRead must include ${p}`);
    if (!conf.permissions?.deny?.some((r) => r === `Read(${p})` || r.startsWith(`Read(${p}/`))) {
      fail(`permissions.deny must include Read(${p}) or Read(${p}/...)`);
    }
  }
  if (sb.network && 'allowMachLookup' in sb.network) fail('allowMachLookup must be absent');
  if (conf.autoMemoryEnabled !== false) fail('autoMemoryEnabled must be false');
  if (conf.crossSessionInbound !== 'accept') fail('crossSessionInbound must be accept');
  for (const host of ['localhost', '127.0.0.1']) {
    if (!sb.network?.allowedDomains?.includes(host)) fail(`sandbox.network.allowedDomains must include ${host}`);
  }
}

const OWNER_KEYS = ['model', 'effortLevel', 'modelOverrides', 'apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'forceLoginMethod', 'forceLoginOrgUUID'];
const ROUTE_ENV = /^(HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS)$/i;
const LOGIN_ENV = /^(ANTHROPIC_|AWS_|GOOGLE_APPLICATION_CREDENTIALS$|CLAUDE_CODE_(USE_|SKIP_\w+_AUTH$|OAUTH_TOKEN$|CLIENT_(CERT|KEY|KEY_PASSPHRASE)$|API_KEY_HELPER_TTL_MS$)|CLOUD_ML_REGION$|VERTEX_REGION_)/;
export function ownerSettings({ env = process.env, home = os.homedir(), warn = (m) => console.warn(m) } = {}) {
  const file = expandHome(join(claudeDir(env), 'settings.json'), home);
  let conf;
  try { conf = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') warn(`fence: no settings read from ${file}: ${e.code || 'not JSON'}`);
    return {};
  }
  if (!conf || typeof conf !== 'object') return {};
  const kept = Object.fromEntries(OWNER_KEYS.filter((k) => conf[k] !== undefined && conf[k] !== null).map((k) => [k, conf[k]]));
  const vars = Object.entries(conf.env && typeof conf.env === 'object' ? conf.env : {}).filter(([k]) => LOGIN_ENV.test(k) || ROUTE_ENV.test(k));
  return vars.length ? { ...kept, env: Object.fromEntries(vars) } : kept;
}

const editRule = (p) => `Edit(${p})`;
const readRule = (p) => `Read(${p})`;
const isFile = (root, leaf) => {
  try { return fs.statSync(path.join(root, leaf)).isFile(); } catch { return path.extname(leaf) !== ''; }
};

export function fenceText({ template = TEMPLATE, repoRoot, home = os.homedir(), overlay = overlayPath(home), commonDir, worktree, yoloRoot, appsRoot, agent = 'claude', agentBin = agent, env = process.env, execPath = process.execPath, tmp = os.tmpdir(), warn } = {}) {
  if (!repoRoot || !path.isAbsolute(repoRoot)) throw new Error('fence needs an absolute repoRoot');
  if (worktree && !path.isAbsolute(worktree)) throw new Error('fence needs an absolute worktree');
  const conf = JSON.parse(fs.readFileSync(template, 'utf8'));
  validateTemplate(conf);
  const extra = readOverlay(overlay);
  const root = path.resolve(repoRoot);
  const common = path.resolve(commonDir || path.join(root, '.git'));
  const repoRule = (leaf) => editRule(`/${path.join(root, leaf)}${isFile(root, leaf) ? '' : '/**'}`);
  const others = otherRepos(root, { yoloRoot, appsRoot });
  const run = worktreePaths(common, worktree);
  const gitFiles = [...GIT_FILES.map((f) => path.join(common, f)), ...run.files];
  const gitDirs = [...GIT_DIRS.map((d) => path.join(common, d)), ...run.dirs];
  const h = path.resolve(home);
  const secrets = agentSecrets(env, h);
  const denied = [...conf.sandbox.filesystem.denyRead, ...BROWSER_PROFILES, ...secrets.map(([p]) => p), ...extra.denyRead]
    .map((p) => path.resolve(expandHome(p, h))).filter((p) => p !== h);
  const allowRead = readAllow({ home, worktree, common, agent, agentBin, env, execPath, tmp, denied, overlay: [...others.reads, ...extra.allowRead], ...(warn ? { warn, log: warn } : {}) });
  const secretRule = ([p, dir]) => readRule(`${p.startsWith('~/') ? '' : '/'}${ruleName(p)}${dir ? '/**' : ''}`);
  conf.permissions.deny.push(
    ...homeReadDenies(path.resolve(home), allowRead.map((p) => path.resolve(expandHome(p, home)))),
    ...secrets.map(secretRule),
    MARKETPLACE_GIT(env),
    ...REPO_CODE.map(repoRule),
    ...others.rules,
    ...HOME_RULES.map((p) => editRule(`${p}/**`)),
    ...BROWSER_PROFILES.map((p) => readRule(`${p}/**`)),
    ...GIT_RULES,
    ...gitFiles.map((f) => editRule(`/${f}`)),
    ...gitDirs.map((d) => editRule(`/${d}/**`)),
    ...extra.deny,
  );
  conf.sandbox.filesystem.denyWrite.push(
    ...REPO_CODE.map((leaf) => path.join(root, leaf)),
    ...GIT_CODE.map((leaf) => path.join(root, leaf)),
    ...others.writes,
    ...gitFiles,
    ...gitDirs,
    ...HOME_RULES,
    ...extra.denyWrite,
  );
  conf.sandbox.filesystem.denyRead.push(...others.hidden, ...BROWSER_PROFILES, ...secrets.map(([p]) => p), ...extra.denyRead);
  conf.sandbox.filesystem.allowRead.push(...allowRead);
  conf.sandbox.filesystem.allowWrite.push(common);
  if (agent === 'claude') {
    const own = ownerSettings({ env, home: h, ...(warn ? { warn } : {}) });
    const hidden = Object.keys(own.env || {}).filter((name) => !ROUTE_ENV.test(name));
    if (hidden.length) conf.sandbox.credentials = { envVars: hidden.map((name) => ({ name, mode: 'deny' })) };
    conf.permissions.deny.push(editRule(`${claudeDir(env).startsWith('~/') ? '' : '/'}${ruleName(join(claudeDir(env), 'projects'))}/**`));
    Object.assign(conf, own, { env: { ...own.env, ...conf.env } });
  }
  return `${JSON.stringify(conf, null, 2)}\n`;
}

const expandHome = (p, home) => (p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p);
const within = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
};

export function readableBy(fsConf, home) {
  const rules = [
    ...[...(fsConf.allowRead || []), ...(fsConf.allowWrite || [])].map((p) => [path.resolve(expandHome(p, home)), true]),
    ...fsConf.denyRead.map((p) => [path.resolve(expandHome(p, home)), false]),
  ];
  return (p) => {
    const here = path.resolve(expandHome(p, home));
    let best = null;
    for (const [at, ok] of rules) {
      if (!within(here, at)) continue;
      if (!best || at.length > best[0].length || (at.length === best[0].length && !ok)) best = [at, ok];
    }
    return best ? best[1] : true;
  };
}

export function checkCwd(cwd, { home = os.homedir(), template = TEMPLATE, repoRoot, yoloRoot, appsRoot, overlay = overlayPath(home), commonDir, worktree, agent, agentBin, env, execPath, warn } = {}) {
  const conf = JSON.parse(fenceText({ template, repoRoot, yoloRoot, appsRoot, home, overlay, commonDir, worktree, agent, agentBin, env, execPath, warn }));
  const here = path.resolve(cwd);
  const fsConf = conf.sandbox.filesystem;
  const denyRead = fsConf.denyRead.filter((p) => path.resolve(expandHome(p, home)) !== path.resolve(home));
  const hit = [...denyRead, ...fsConf.denyWrite].find((p) => within(here, expandHome(p, home)));
  if (hit) throw new Error(`a fenced run cannot use ${cwd}: it is inside ${hit}`);
  if (within(here, home) && here === path.resolve(home)) throw new Error('a fenced run cannot use the home directory as cwd');
}

export const HOST_PORT = () => Number(process.env.PORT) || 4790;

export const ESCAPES = [
  '(deny appleevent-send)',
  '(deny process-exec (literal "/usr/bin/open") (literal "/bin/launchctl") (literal "/usr/bin/osascript") (literal "/usr/bin/automator") (literal "/usr/bin/shortcuts"))',
  '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name-prefix "com.apple.lsd."))',
];

const sbpl = (p) =>`"${String(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
export function testProfile({ worktree, repoRoot, yoloRoot, appsRoot, home = os.homedir(), template = TEMPLATE, overlay = overlayPath(home), tmp = os.tmpdir(), commonDir, hostPort = HOST_PORT(), execPath = process.execPath } = {}) {
  if (!worktree || !path.isAbsolute(worktree)) throw new Error('test profile needs an absolute worktree');
  const conf = JSON.parse(fenceText({ template, repoRoot, yoloRoot, appsRoot, home, overlay, commonDir, worktree, agent: null, execPath, tmp }));
  const fsConf = conf.sandbox.filesystem;
  const abs = (p) => {
    let head = path.resolve(expandHome(p, home));
    const tail = [];
    for (;;) {
      try { return path.join(fs.realpathSync(head), ...tail); } catch {}
      if (path.dirname(head) === head) return path.join(head, ...tail);
      tail.unshift(path.basename(head));
      head = path.dirname(head);
    }
  };
  const subpaths = (list) => [...new Set(list.map(abs))].map((p) => `(subpath ${sbpl(p)})`).join(' ');
  const t = abs(tmp);
  const writable = [abs(worktree), path.basename(t) === 'T' ? path.dirname(t) : t, ...fsConf.allowWrite];
  const h = abs(home);
  const isHome = (p) => abs(p) === h;
  const readable = [...fsConf.allowRead, ...writable];
  const ways = new Set([h]);
  for (const p of readable.map(abs)) {
    if (!within(p, h)) continue;
    for (let d = path.dirname(p); within(d, h) && d !== h; d = path.dirname(d)) ways.add(d);
  }
  const literals = [...ways].map((p) => `(literal ${sbpl(p)})`).join(' ');
  return [
    '(version 1)',
    '(allow default)',
    '(deny network-outbound)',
    '(allow network-outbound (remote ip "localhost:*"))',
    `(deny network-outbound (remote ip "localhost:${Number(hostPort)}"))`,
    '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
    '(deny file-write*)',
    `(allow file-write* ${subpaths(writable)} (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))`,
    `(deny file-write* ${subpaths(fsConf.denyWrite)})`,
    `(deny file-read* (subpath ${sbpl(h)}))`,
    `(allow file-read-metadata ${literals})`,
    `(allow file-read* ${subpaths(readable)})`,
    `(deny file-read* ${subpaths(fsConf.denyRead.filter((p) => !isHome(p)))})`,
    ...ESCAPES,
    '',
  ].join('\n');
}

function writeAtomic(file, data, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

export function fencePath({ home = os.homedir(), template = TEMPLATE, repoRoot, yoloRoot, appsRoot, overlay = overlayPath(home), commonDir, worktree, id, agent, agentBin, env, execPath, warn } = {}) {
  if (id !== undefined && !/^[a-z0-9-]+$/.test(String(id))) throw new Error(`bad build id: ${id}`);
  const want = fenceText({ template, repoRoot, yoloRoot, appsRoot, home, overlay, commonDir, worktree, agent, agentBin, env, execPath, warn });
  const file = path.join(home, '.config', 'yolo', id ? `agent-settings-${id}.json` : 'agent-settings.json');
  let have = null;
  try { have = fs.readFileSync(file, 'utf8'); } catch {}
  if (have !== want) writeAtomic(file, want, 0o600);
  return file;
}

export const CODEX_PROFILE = 'yolo_fence';
export const CODEX_SECRETS = ['~/.codex/auth.json'];
export function codexSecrets(env = process.env) {
  const moved = env.CODEX_HOME && path.isAbsolute(env.CODEX_HOME) ? [path.join(env.CODEX_HOME, 'auth.json')] : [];
  return [...CODEX_SECRETS, ...moved];
}

const tomlString = (s) => JSON.stringify(String(s));
const tomlTable = (o) => `{${Object.entries(o).map(([k, v]) => `${tomlString(k)}=${tomlString(v)}`).join(',')}}`;

export function homeDenies(table, home) {
  const h = path.resolve(home);
  let real = h;
  try { real = fs.realpathSync(h); } catch {}
  const norm = (k) => {
    const p = path.resolve(expandHome(k, h));
    return real !== h && within(p, real) ? path.join(h, path.relative(real, p)) : p;
  };
  const listed = new Set(Object.keys(table).map(norm));
  const granted = Object.entries(table).filter(([, v]) => v === 'read' || v === 'write').map(([k]) => norm(k)).filter((p) => p !== h && within(p, h));
  const fail = (p, e) => new Error(`the codex fence cannot list ${p}: ${e.code || e.message}`);
  const walk = (dir) => {
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { throw fail(dir, e); }
    for (const name of names) {
      const p = path.join(dir, name);
      if (listed.has(p)) continue;
      if (granted.some((g) => g !== p && within(g, p))) {
        let st;
        try { st = fs.lstatSync(p); } catch (e) { throw fail(p, e); }
        if (st.isDirectory()) walk(p);
        continue;
      }
      table[p] = 'deny';
    }
  };
  walk(h);
  return table;
}

export function codexFenceArgs({ cwd, gitDir = null, commonDir = null, home = os.homedir(), template = TEMPLATE, repoRoot, yoloRoot, appsRoot, overlay = overlayPath(home), env = process.env, agentBin = 'codex', execPath, warn } = {}) {
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('a fenced run needs an absolute cwd');
  const fence = { home, template, repoRoot, yoloRoot, appsRoot, overlay, commonDir: commonDir || undefined, worktree: cwd, agent: 'codex', agentBin, env, execPath, warn };
  checkCwd(cwd, fence);
  const sb = JSON.parse(fenceText(fence)).sandbox;
  const readable = readableBy(sb.filesystem, home);
  const table = {};
  for (const p of sb.filesystem.allowRead) table[p] = 'read';
  table[path.resolve(cwd)] = 'write';
  if (gitDir) {
    const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const common = real(commonDir || path.join(repoRoot, '.git'));
    if (!path.isAbsolute(gitDir) || !within(real(gitDir), common) || real(gitDir) === common) throw new Error(`a fenced run's git directory must be under ${common}: ${gitDir}`);
    table[real(gitDir)] = 'write';
  }
  for (const p of sb.filesystem.allowWrite) table[p] = 'write';
  for (const p of sb.filesystem.denyWrite) table[p] = readable(p) ? 'read' : 'deny';
  table[path.join(path.resolve(cwd), '.codex')] = 'read';
  const isHome = (p) => path.resolve(expandHome(p, home)) === path.resolve(home);
  for (const p of [...sb.filesystem.denyRead.filter((q) => !isHome(q)), ...codexSecrets(env)]) table[p] = 'deny';
  homeDenies(table, home);
  const name = CODEX_PROFILE;
  const domains = Object.fromEntries((sb.network?.allowedDomains || []).map((d) => [d, 'allow']));
  const values = [
    'approval_policy="never"',
    'approvals_reviewer="user"',
    `default_permissions=${tomlString(name)}`,
    `permissions.${name}.extends=":workspace"`,
    'features.network_proxy=true',
    `permissions.${name}.network.enabled=true`,
    `permissions.${name}.network.allow_local_binding=${sb.network?.allowLocalBinding === true}`,
    `permissions.${name}.network.domains=${tomlTable(domains)}`,
    `permissions.${name}.filesystem=${tomlTable(table)}`,
  ];
  return values.flatMap((v) => ['-c', v]);
}
