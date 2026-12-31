import fs from 'node:fs';
import path from 'node:path';
import { GRANT_AREAS, FREE_AREAS, grantsOf, isHostName, strictManifest } from './launcher/model.js';

const EXTS = new Set(['.html', '.htm', '.svg', '.js', '.mjs', '.css']);
export const SKIP_TOP = ['test', 'changelog'];
const FILE_CAP = 2 * 1024 * 1024;
export const RULES = ['remote-load', 'eval', 'remote-fetch', 'html-sink', 'store-name', 'service-worker', 'undeclared-bridge', 'bad-grant', 'inline-script', 'inline-handler', 'not-scanned'];
const NO_ALLOW = ['undeclared-bridge', 'bad-grant', 'inline-script', 'inline-handler', 'not-scanned'];

function manifestOf(appDir) {
  try { return strictManifest(fs.readFileSync(path.join(appDir, 'manifest.json'), 'utf8')); } catch { return null; }
}

function hostsOf(appDir) {
  return new Set(grantsOf(manifestOf(appDir)).hosts);
}

function bridgesOf(appDir) {
  if (!fs.existsSync(path.join(appDir, 'manifest.json'))) return { areas: new Set(), bad: [] };
  const m = manifestOf(appDir);
  if (!m) return { areas: new Set(), bad: ['manifest.json is not plain JSON (a duplicate "bridges" or "hosts", a \\u escape, or not UTF-8)'] };
  const bad = [];
  let areas = new Set();
  if (m.bridges !== undefined) {
    if (!Array.isArray(m.bridges)) bad.push(JSON.stringify(m.bridges));
    else {
      const ok = (a) => typeof a === 'string' && (GRANT_AREAS.includes(a) || FREE_AREAS.includes(a));
      areas = new Set(m.bridges.filter(ok));
      bad.push(...m.bridges.filter((a) => !ok(a)).map((a) => JSON.stringify(a)));
    }
  }
  if (m.hosts !== undefined) {
    if (!Array.isArray(m.hosts)) bad.push(`hosts: ${JSON.stringify(m.hosts)}`);
    else bad.push(...m.hosts.filter((h) => !isHostName(h)).map((h) => `hosts: ${JSON.stringify(h)}`));
  }
  return { areas, bad };
}

function filesOf(appDir) {
  const out = [];
  const walk = (rel) => {
    let entries;
    try { entries = fs.readdirSync(path.join(appDir, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (rel || !SKIP_TOP.includes(e.name.toLowerCase())) walk(r); } else if (e.isFile() && EXTS.has(path.extname(e.name).toLowerCase())) out.push(r);
    }
  };
  walk('');
  return out.sort();
}

const ABS = /^(?:(?:https?|wss?):)?\/\//i;

function hostOf(url) {
  if (url.includes('${')) {
    const head = url.slice(0, url.indexOf('${'));
    if (!/^(?:(?:https?|wss?):)?\/\/[^/]+\//i.test(head)) return null;
    url = head;
  }
  try { return new URL(url.startsWith('//') ? `https:${url}` : url).hostname.toLowerCase(); } catch { return null; }
}

function isApi(url) {
  if (ABS.test(url)) return false;
  try { return /^\/api(?:\/|$)/.test(new URL(url, 'http://h/a/app/').pathname); } catch { return false; }
}

function plainLiteral(rest) {
  const m = /^\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\$]|\\.|\$(?!\{))*`)\s*\)?\s*[;,]?\s*(?:\/\/.*)?$/.exec(rest);
  return !!m;
}

const LOADS = [
  /\b(?:src|srcset|poster|data|background)\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>]+)/gi,
  /<link\b[^>]*\bhref\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>]+)/gi,
  /<(?:image|use|feImage)\b[^>]*\bhref\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>]+)/gi,
  /@import\s+(?:url\(\s*)?["']?\s*((?:https?:)?\/\/[^"')\s;]+)/gi,
  /url\(\s*["']?\s*((?:https?:)?\/\/[^"')\s]+)/gi,
  /\bimport\s*(?:[\w$*{}\s,]+\sfrom\s*)?\(?\s*["'`]((?:https?:)?\/\/[^"'`\s]+)/g,
  /\.src\s*=\s*["'`]((?:https?:)?\/\/[^"'`\s]+)/g,
  /setAttribute\(\s*["'](?:src|srcset|data|poster)["']\s*,\s*["'`]((?:https?:)?\/\/[^"'`\s]+)/g,
  /\bimportScripts\(\s*["'`]((?:https?:)?\/\/[^"'`\s]+)/g,
];

const CALLS = [
  /\bfetch\(\s*["'`]([^"'`]*)/g,
  /\.open\(\s*["'][A-Za-z]+["']\s*,\s*["'`]([^"'`]*)/g,
  /\bnew\s+(?:WebSocket|EventSource)\(\s*["'`]([^"'`]*)/g,
  /\bsendBeacon\(\s*["'`]([^"'`]*)/g,
  /<form\b[^>]*\baction\s*=\s*["']?([^"'\s>]*)/gi,
];

const EVALS = [
  /(?:^|[^.\w$])eval\s*\(/,
  /\b(?:window|globalThis|self|top|parent|frames)\s*\.\s*eval\b/,
  /\[\s*["'`]eval["'`]\s*\]/,
  /\(\s*0\s*,\s*eval\s*\)/,
  /(?:^|[^.\w$])Function\s*\(/,
  /\bset(?:Timeout|Interval)\s*\(\s*["'`]/,
];

const literals = (line) => [...line.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]);

function scanLine(line, { app, hosts, consts, areas, markup }) {
  const hits = [];
  const add = (rule) => { if (!hits.includes(rule)) hits.push(rule); };

  if (markup) {
    if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(line) || /^\s*on[a-z]+\s*=\s*["']/i.test(line)) add('inline-handler');
  }
  if (/javascript\s*:/i.test(line) && /(href|src|action|location)\b[^;]*javascript\s*:/i.test(line)) add('inline-handler');
  if (/setAttribute\(\s*["'`]on[a-z]+["'`]/i.test(line)) add('inline-handler');

  for (const re of LOADS) {
    for (const m of line.matchAll(re)) {
      const h = hostOf(m[1]);
      if (!h || !hosts.has(h)) add('remote-load');
    }
  }

  if (EVALS.some((re) => re.test(line))) add('eval');

  for (const re of CALLS) {
    for (const m of line.matchAll(re)) {
      const url = m[1];
      if (isApi(url)) add('remote-fetch');
      else if (ABS.test(url)) {
        const h = hostOf(url);
        if (!h || !hosts.has(h)) add('remote-fetch');
      }
    }
  }

  for (const lit of literals(line)) {
    if (!/\/api(?:[/?#]|$)/.test(lit)) continue;
    const h = ABS.test(lit) ? hostOf(lit) : null;
    if (!h || !hosts.has(h)) add('remote-fetch');
  }

  for (const m of line.matchAll(/\.(?:innerHTML|outerHTML)\s*\+?=(?!=)(.*)$/g)) if (!plainLiteral(m[1])) add('html-sink');
  for (const m of line.matchAll(/\binsertAdjacentHTML\(\s*["'][\w-]*["']\s*,(.*)$/g)) if (!plainLiteral(m[1])) add('html-sink');
  for (const m of line.matchAll(/\bdocument\.write(?:ln)?\((.*)$/g)) if (!plainLiteral(m[1])) add('html-sink');

  for (const m of line.matchAll(/\bnative\(\s*["']store\.(\w+)["']\s*(?:,\s*\{([^}]*)\}?)?/g)) {
    const [, method, params = ''] = m;
    const key = method === 'list' ? 'prefix' : 'name';
    const v = new RegExp(`\\b${key}\\s*:\\s*(?:(["'\`])((?:(?!\\1).)*)\\1|([A-Za-z_$][\\w$]*))`).exec(params);
    const lit = v?.[2] ?? (v?.[3] && consts.has(v[3]) ? consts.get(v[3]) : null);
    if (lit !== null) {
      const cut = lit.includes('${') ? lit.slice(0, lit.indexOf('${')) : lit;
      if ((cut === lit || cut.includes('/')) && cut.split('/')[0] !== app) add('store-name');
    } else if (method === 'list' && !v) add('store-name');
  }

  if (/serviceWorker\s*\.\s*register\s*\(/.test(line)) add('service-worker');

  for (const m of line.matchAll(/\bnative\(\s*["'`]([A-Za-z]+)\./g)) if (GRANT_AREAS.includes(m[1]) && !areas.has(m[1])) add('undeclared-bridge');

  return hits.filter((rule) => NO_ALLOW.includes(rule) || !new RegExp(`app-lint:\\s*allow\\s+${rule}\\s+[A-Za-z0-9]`).test(line));
}

const JS_TYPES = /^(|module|(text|application)\/(x-)?(java|ecma)script)$/i;
function inlineScripts(text) {
  const lines = [];
  for (const m of text.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = m[1];
    if (/(?:^|\s)src\s*=/i.test(attrs)) continue;
    const type = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (type && !JS_TYPES.test((type[1] ?? type[2] ?? type[3]).trim())) continue;
    lines.push(text.slice(0, m.index).split('\n').length);
  }
  return lines;
}

export function checkApp(appDir, app = path.basename(appDir)) {
  const hosts = hostsOf(appDir);
  const { areas, bad } = bridgesOf(appDir);
  const findings = bad.map((b) => ({ app, file: 'manifest.json', line: 1, rule: 'bad-grant', text: b.slice(0, 200) }));
  for (const file of filesOf(appDir)) {
    const abs = path.join(appDir, file);
    const skipped = (why) => findings.push({ app, file, line: 1, rule: 'not-scanned', text: why });
    let text;
    try {
      if (fs.statSync(abs).size > FILE_CAP) { skipped('over 2 MB, too big to scan'); continue; }
      text = fs.readFileSync(abs, 'utf8');
    } catch (e) { skipped(`could not be read (${e.code || e.message})`); continue; }
    const markup = /\.(html?|svg)$/i.test(file);
    const consts = new Map();
    for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(["'`])([^"'`\n]*)\2/g)) consts.set(m[1], m[3]);
    if (markup) for (const line of inlineScripts(text)) findings.push({ app, file, line, rule: 'inline-script', text: text.split('\n')[line - 1].trim().slice(0, 200) });
    text.split('\n').forEach((line, i) => {
      for (const rule of scanLine(line, { app, hosts, consts, areas, markup })) findings.push({ app, file, line: i + 1, rule, text: line.trim().slice(0, 200) });
    });
  }
  return findings;
}

export function checkApps(appsDir) {
  let entries;
  try { entries = fs.readdirSync(appsDir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
    .flatMap((name) => checkApp(path.join(appsDir, name), name));
}
