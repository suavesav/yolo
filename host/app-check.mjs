#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkApp as scanApp } from './app-lint.mjs';
import { commentsIn } from './comments.mjs';
import { parseEntry } from '../scripts/changelog.mjs';
import { appsRepo } from './repos.mjs';
import { SYNC_LIMITS } from './sync-limits.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const APPS_DIR = process.env.YOLO_APPS_DIR || path.join(ROOT, 'apps');

export function appNames(appsDir, { dots = false } = {}) {
  let entries;
  try { entries = fs.readdirSync(appsDir, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && (dots || !e.name.startsWith('.'))).map((e) => e.name).sort();
}

export function scopedApps(appsDir, scope = process.env.YOLO_TEST_APPS) {
  const all = appNames(appsDir);
  if (scope === undefined || scope === null) return all;
  const want = String(scope).split(/\s+/).filter(Boolean);
  if (!want.length) throw new Error('YOLO_TEST_APPS is set and names no app');
  const missing = want.filter((a) => !all.includes(a));
  if (missing.length) throw new Error(`YOLO_TEST_APPS names ${missing.join(', ')}, which ${missing.length > 1 ? 'are' : 'is'} not under ${appsDir}`);
  return [...new Set(want)].sort();
}

const tidy = (css) => css
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, 'url()')
  .replace(/\s*([{}:;,])\s*/g, '$1');

const LIGHT_RE = /:root\{color-scheme:light dark;([^}]*)\}/;
const DARK_RE = /@media \(prefers-color-scheme:dark\)\{:root\{([^}]*)\}\}/;
const names = (block) => [...block.matchAll(/--([\w-]+):/g)].map((m) => m[1]);

export function designTokens(design = fs.readFileSync(path.join(ROOT, 'docs', 'DESIGN.md'), 'utf8')) {
  const block = /```css\n([\s\S]*?)```/.exec(design)[1];
  const themed = names(DARK_RE.exec(tidy(block))[1]);
  return { block, themed, shared: names(LIGHT_RE.exec(tidy(block))[1]).filter((n) => !themed.includes(n)) };
}

const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\((?!var\()|\b(?:hwb|lab|lch|oklab|oklch|color|color-mix)\(|\b(?:white|black|red|green|blue|yellow|orange|purple|pink|gray|grey|silver|gold|brown|navy|teal)\b/i;
const NOT_COLOR = /^(?:font|font-family|content|animation|animation-name|grid-area|grid-template-areas|will-change|transition|transition-property)$/;

export const governed = (css) => LIGHT_RE.test(tidy(css));

export function styleProblems(source, html, tokens = designTokens()) {
  const css = tidy(source);
  const out = [];
  const light = LIGHT_RE.exec(css);
  const dark = DARK_RE.exec(css);
  if (!light) return ['no light token block'];
  if (!dark) return ['no dark token block'];
  const l = names(light[1]);
  const d = names(dark[1]);
  for (const n of [...tokens.themed, ...tokens.shared]) if (!l.includes(n)) out.push(`light block lacks --${n}`);
  for (const n of tokens.themed) if (!d.includes(n)) out.push(`dark block lacks --${n}`);
  for (const n of d) if (!l.includes(n)) out.push(`--${n} is set in dark only`);
  if (!/@media[^{]*\(orientation:landscape\)/.test(css)) out.push('no landscape layout');
  if (!/@media[^{]*\(prefers-reduced-motion:reduce\)/.test(css)) out.push('no reduced-motion block');
  const rest = css.replace(light[0], '').replace(dark[0], '');
  const rules = [...rest.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  for (const el of ['html', 'body']) {
    if (!rules.some(([, sel, body]) => sel.split(',').includes(el) && /background(?:-color)?:var\(--bg\)/.test(body))) out.push(`${el} does not set background:var(--bg)`);
  }
  for (const m of rest.matchAll(/([\w-]+):([^;{}]+)(?=[;}])/g)) {
    if (NOT_COLOR.test(m[1])) continue;
    if (LITERAL.test(m[2].replace(/var\(--[\w-]+/g, 'var('))) out.push(`color outside the token blocks: ${m[1]}:${m[2].slice(0, 50)}`);
  }
  if (!/<meta name="color-scheme" content="light dark">/.test(html)) out.push('no color-scheme meta for light dark');
  if (!/<meta name="viewport" content="[^"]*viewport-fit=cover/.test(html)) out.push('viewport meta lacks viewport-fit=cover');
  return out;
}

function walk(dir, out = []) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, out);
    else if (/\.(m?js|html|css)$/.test(d.name)) out.push(p);
  }
  return out;
}

const canRead = (file) => { try { fs.accessSync(file, fs.constants.R_OK); return true; } catch { return false; } };

const SPEC_RE = /(['"`])(\.{1,2}\/[^'"`\n]*)\1/g;
const HOPS_RE = /(?:(['"])\.\.\1\s*,\s*)*(['"])\.\.\2/g;

export function escapes(appDir, file, text) {
  const out = [];
  const from = path.dirname(file);
  for (const m of text.matchAll(SPEC_RE)) {
    const to = path.resolve(from, m[2].split('${')[0]);
    if (to !== appDir && !to.startsWith(appDir + path.sep)) out.push(m[2]);
  }
  const depth = path.relative(appDir, from).split(path.sep).filter(Boolean).length;
  for (const m of text.matchAll(HOPS_RE)) {
    const hops = m[0].split(',').length;
    if (hops > depth) out.push(m[0]);
  }
  return out;
}

const MB = 1024 * 1024;

function measure(appDir, limits) {
  const big = [];
  let files = 0;
  let total = 0;
  const visit = (dir, top) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.name.startsWith('.') || (top && ['test', 'changelog'].includes(d.name))) continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { visit(p, false); continue; }
      if (!d.isFile()) continue;
      const { size } = fs.lstatSync(p);
      files++;
      total += size;
      if (size > limits.fileBytes) big.push(`${path.relative(appDir, p)} is over ${limits.fileBytes / MB} MB, so the phone would not sync`);
    }
  };
  visit(appDir, true);
  return { files, total, big };
}

export function sizeProblems(appDir, limits = SYNC_LIMITS) {
  const { files, total, big: out } = measure(appDir, limits);
  if (files > limits.files / 2) out.push(`${files} files, more than ${limits.files / 2} for one app`);
  if (total > limits.totalBytes / 2) out.push(`more than ${limits.totalBytes / 2 / MB} MB in one app`);
  return out;
}

export function appProblems(appDir, { app = path.basename(appDir), tokens } = {}) {
  const out = [];
  for (const f of scanApp(appDir, app)) out.push({ check: 'scan', rule: f.rule, text: `${f.file}:${f.line} ${f.rule}: ${f.text}` });
  const locked = walk(appDir).filter((file) => !canRead(file)).map((file) => path.relative(appDir, file));
  for (const file of locked) if (!out.some((p) => p.text.startsWith(`${file}:1 not-scanned`))) out.push({ check: 'folder', text: `${file} could not be read` });
  if (locked.length || out.some((p) => p.rule === 'not-scanned' && /:1 not-scanned: could not be read \(/.test(p.text))) return out;
  const style = path.join(appDir, 'style.css');
  if (fs.existsSync(style)) {
    const css = fs.readFileSync(style, 'utf8');
    if (governed(css)) {
      let html = '';
      try { html = fs.readFileSync(path.join(appDir, 'index.html'), 'utf8'); } catch {}
      for (const p of styleProblems(css, html, tokens ?? designTokens())) out.push({ check: 'style', text: p });
    }
  }
  for (const file of walk(appDir)) {
    for (const spec of escapes(appDir, file, fs.readFileSync(file, 'utf8'))) out.push({ check: 'folder', text: `${path.relative(appDir, file)} reaches outside the app: ${spec}` });
  }
  for (const text of sizeProblems(appDir)) out.push({ check: 'size', text });
  for (const c of commentsIn(appDir)) out.push({ check: 'comments', text: `${c.file}:${c.line} comment: ${c.text}` });
  const log = path.join(appDir, 'changelog');
  if (fs.existsSync(log)) {
    for (const name of fs.readdirSync(log).filter((f) => f.endsWith('.md') && f !== 'README.md').sort()) {
      try { parseEntry(name, fs.readFileSync(path.join(log, name), 'utf8')); } catch (e) { out.push({ check: 'changelog', text: e.message }); }
    }
  }
  return out;
}

export function togetherProblem(appsDir, apps, limits = SYNC_LIMITS) {
  const sizes = apps.map((app) => ({ app, ...measure(path.join(appsDir, app), limits) }));
  const over = [['total', limits.totalBytes, `${limits.totalBytes / MB} MB`], ['files', limits.files, `${limits.files} files`]]
    .find(([what, most]) => sizes.reduce((n, s) => n + s[what], 0) > most);
  if (!over) return null;
  const [what, , most] = over;
  const { app } = sizes.reduce((a, b) => (b[what] > a[what] ? b : a));
  return { app, problem: { check: 'size', text: `the apps are over ${most} together, so the phone would sync none; this is the largest` } };
}

export const fixRequest = (app) => `Bring ${app} up to the current app rules`;

export function checkApps({ appsDir = APPS_DIR, apps = null, design, limits = SYNC_LIMITS } = {}) {
  const tokens = designTokens(design);
  const together = apps ? null : togetherProblem(appsDir, appNames(appsDir), limits);
  return (apps ?? appNames(appsDir))
    .map((app) => {
      const problems = appProblems(path.join(appsDir, app), { app, tokens });
      if (together?.app === app) problems.push(together.problem);
      return { app, problems, request: fixRequest(app) };
    })
    .filter((r) => r.problems.length);
}

export function summary(problems) {
  const scan = problems.filter((p) => p.check === 'scan');
  const rules = [...new Set(scan.map((p) => p.rule).filter(Boolean))].sort();
  const comments = problems.filter((p) => p.check === 'comments').length;
  const rest = problems.filter((p) => p.check !== 'scan' && p.check !== 'comments').map((p) => p.text);
  if (comments) rest.push(`${comments} comment${comments > 1 ? 's' : ''}`);
  return [...(scan.length ? [`${scan.length} scan finding${scan.length > 1 ? 's' : ''}${rules.length ? ` (${rules.join(', ')})` : ''}`] : []), ...rest].join(', ');
}

export function reportLines(found) {
  return found.map((r) => `${r.app}: ${summary(r.problems)}. To fix, ask for: ${r.request}`);
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const usage = (why) => { console.error(`${why}\nusage: app-check.mjs [app ...] [--json] [--apps <dir>] [--design <DESIGN.md>]`); process.exit(2); };
  const args = process.argv.slice(2);
  let json = false;
  let appsDir = process.env.YOLO_APPS_DIR || path.join(appsRepo(ROOT) ?? ROOT, 'apps');
  let design;
  const named = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') json = true;
    else if (a === '--apps' || a === '--design') {
      const v = args[++i];
      if (v === undefined || v.startsWith('--')) usage(`${a} needs a value`);
      if (a === '--apps') appsDir = path.resolve(v);
      else { try { design = fs.readFileSync(v, 'utf8'); } catch (e) { usage(`${v}: ${e.code || e.message}`); } }
    } else if (a.startsWith('-')) usage(`unknown option ${a}`);
    else named.push(a);
  }
  let found;
  try { found = checkApps({ appsDir, design, apps: named.length ? scopedApps(appsDir, named.join(' ')) : null }); } catch (e) { console.error(e.message); process.exit(2); }
  if (json) console.log(JSON.stringify(found, null, 2));
  else if (!found.length) console.log('every app passes');
  else {
    for (const r of found) {
      console.log(`${r.app}: ${r.problems.length} problem${r.problems.length > 1 ? 's' : ''}`);
      for (const p of r.problems) console.log(`  ${p.check}: ${p.text}`);
      console.log(`  To fix, ask for: ${r.request}`);
    }
  }
  process.exitCode = found.length ? 1 : 0;
}
