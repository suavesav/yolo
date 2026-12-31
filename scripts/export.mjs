#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appTest, resolveRepo } from '../host/build.mjs';
import { appsRepo } from '../host/repos.mjs';
import { canonicalIP, isTailnetIP } from '../host/identity.mjs';
import { olderVersion } from '../host/launcher/model.js';
import { RELEASES_FILE, installedVersion, parseReleases, releaseOf } from '../host/version.mjs';
import { parseEntry, breakingOf } from './changelog.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const PRIVATE_PREFIXES = ['changelog/', 'Shell/UITests/', 'scripts/shell-ui.mjs', 'scripts/shell-ui.test.mjs', 'private/'];
export const PRIVATE_KEEP = ['changelog/README.md'];
export const KEEP_FILE = 'apps/.gitkeep';
export const UPDATING_FILE = 'UPDATING.md';
const UPDATING_HEAD = `# Updating

Changes that can break an app or a setup made on an earlier export, newest
first. Each section is one export of this repo, named by the sha in its
commit subject. \`npm run update\` prints the sections between your export
and the new one.
`;
const EXPORT_SUBJECT = /^Export from yolo at ([0-9a-f]{7,40})$/;
const SECTION = /^## Export ([0-9a-f]{7})(?:, .*)?$/;

export function parseUpdating(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = SECTION.exec(line);
    if (m) out.push({ sha: m[1], heading: line, body: [] });
    else if (out.length) out.at(-1).body.push(line);
  }
  return out.map((s) => ({ sha: s.sha, heading: s.heading, body: s.body.join('\n').trim() }));
}

const noteBlock = (text) => {
  const [first, ...rest] = String(text).trim().split('\n');
  const body = rest.join('\n').trim();
  return `### ${first.replace(/^#+\s*/, '').trim()}${body ? `\n\n${body}` : ''}`;
};

export function updatingText({ existing = '', sha, date, notes = [] }) {
  if (!notes.length) return existing || UPDATING_HEAD;
  const sections = parseUpdating(existing).filter((s) => s.sha !== sha);
  sections.unshift({ sha, heading: `## Export ${sha}, ${date}`, body: notes.map((n) => noteBlock(n.text)).join('\n\n') });
  return `${UPDATING_HEAD}${sections.map((s) => `\n${s.heading}\n\n${s.body}\n`).join('')}`;
}

export function lastExport(target, root = ROOT) {
  let subjects;
  try { subjects = execFileSync('git', ['log', '--format=%s'], { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).split('\n'); } catch { subjects = []; }
  const sha = subjects.map((s) => EXPORT_SUBJECT.exec(s)?.[1]).find(Boolean);
  if (!sha) throw new Error('the target has no "Export from yolo at <sha>" commit to collect breaking notes since; pass --since <sha>, or --no-notes');
  return resolveSince(sha, root, `the target's newest export names ${sha}`);
}

export function resolveSince(sha, root = ROOT, what = `--since ${sha}`) {
  try {
    const full = execFileSync('git', ['rev-parse', '--verify', '-q', `${sha}^{commit}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (full) return full;
  } catch {}
  throw new Error(`${what}, which this checkout cannot resolve to one commit; pass --since <sha>, or --no-notes`);
}

export function breakingSince(prev, root = ROOT) {
  if (!prev) return [];
  const raw = execFileSync('git', ['diff', '--name-status', '-M', '--diff-filter=AMR', '-z', prev, 'HEAD', '--', 'changelog/'], { cwd: root, encoding: 'utf8' }).split('\0');
  const changed = [];
  for (let i = 0; i < raw.length - 1;) {
    const status = raw[i++];
    const old = status.startsWith('R') ? raw[i++] : null;
    const name = raw[i++];
    changed.push({ old: status === 'A' ? null : old ?? name, name });
  }
  const out = [];
  for (const { old, name } of changed.filter((c) => c.name.endsWith('.md') && c.name !== 'changelog/README.md').sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const e = parseEntry(name.slice('changelog/'.length), fs.readFileSync(`${root}/${name}`, 'utf8'));
    if (!e.breaking) continue;
    if (old) {
      let had = null;
      try { had = breakingOf(old, execFileSync('git', ['show', `${prev}:${old}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch {}
      if (had) continue;
    }
    out.push({ name, text: e.breaking });
  }
  return out;
}

export function leakContext(root = ROOT, { home = os.homedir(), user = (() => { try { return os.userInfo().username; } catch { return ''; } })(), files = listTracked(root) } = {}) {
  let config = [];
  try {
    const c = JSON.parse(fs.readFileSync(path.join(root, 'yolo.config.json'), 'utf8'));
    for (const [k, v] of Object.entries(c)) {
      if (k === 'agent' || typeof v !== 'string') continue;
      config.push(v);
      let host = null;
      try { host = new URL(v).hostname; } catch {}
      if (host) {
        config.push(host);
        if (!/^(localhost|[\d.]+)$/.test(host)) config.push(...host.split('.').slice(0, -2));
      }
      if (k === 'bundleId' && v.includes('.')) config.push(v.slice(0, v.lastIndexOf('.')));
    }
    config = [...new Set(config.filter((v) => v.length >= 4 && v !== 'yolo'))];
  } catch {}
  return {
    home, user, config,
    privateNames: [...new Set(files.filter((f) => f.startsWith('private/')).map((f) => path.basename(f).replace(/(\.test)?\.[a-z]+$/, '')))].filter((n) => n.length >= 4),
    apps: ownApps(root, files),
  };
}

export function leaks(text, ctx, { sha = '' } = {}) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = (w) => new RegExp(`(?<![A-Za-z0-9-])${esc(w)}(?![A-Za-z0-9-])`, 'i');
  const appWord = (a) => new RegExp(`(?<![A-Za-z0-9-])${a.split('-').map(esc).join('[-_ ]?')}s?(?![A-Za-z0-9-])`, 'i');
  const users = [ctx.user].filter((u) => u && u.length >= 4).map(word);
  const privates = (ctx.privateNames || []).map(word);
  const apps = (ctx.apps || []).map(appWord);
  const out = [];
  String(text).split('\n').forEach((t, i) => {
    const add = (kind) => { if (!out.some((o) => o.kind === kind && o.line === i + 1)) out.push({ kind, line: i + 1 }); };
    if (/\/(?:Users|home)\/[A-Za-z0-9_-]+(?=\/|[\s"'`),;:]|\.(?:\s|$)|$)/.test(t) || (ctx.home && t.includes(ctx.home))) add('a home path');
    if (users.some((r) => r.test(t))) add('a user name');
    if (/\b[a-z0-9-]+\.ts\.net\b/i.test(t)) add('a tailnet host');
    if ((ctx.config || []).some((v) => word(v).test(t) || (v.length >= 8 && t.includes(v)))) add('a value from yolo.config.json');
    for (const m of t.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) if (!/^(?:127\.0\.0\.1|0\.0\.0\.0)$/.test(m[0])) add('an ip address');
    if (/\bcom\.[a-z0-9-]+\.[a-z0-9-]+/i.test(t)) add('a bundle id or launchd label');
    if (/\bprivate\/|\bchangelog\/\d{4}-/.test(t) || privates.some((r) => r.test(t))) add('a file only this repo has');
    if (apps.some((r) => r.test(t))) add('the name of an app in apps/');
    if (/\b(?:yolo|solo)-(?=[0-9a-z]*[0-9])[0-9a-z]{2,12}\b/i.test(t)) add('a session name');
    for (const m of t.matchAll(/\b[0-9a-f]{7,40}\b/g)) {
      if (/[0-9]/.test(m[0]) && /[a-f]/.test(m[0]) && !(sha && (m[0].startsWith(sha) || sha.startsWith(m[0])))) add('a commit sha');
    }
    for (const m of t.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)>"'`]+/gi)) {
      if (/^https:\/\/github\.com\/suavesav\/yolo(?:[/.#?]|$)/i.test(m[0])) continue;
      if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?:[:/]|$)/i.test(m[0])) continue;
      add("a url that is not the public repo's");
    }
    if (/\b(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{10}\b/.test(t)) add('a team id');
  });
  return out;
}

export function leakKinds(text, ctx, opts) {
  return [...new Set(leaks(text, ctx, opts).map((l) => l.kind))];
}

const isLocal = (host) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host);

export function privateValues(root = ROOT, { home = os.homedir(), user = (() => { try { return os.userInfo().username; } catch { return ''; } })(), interfaces = os.networkInterfaces() } = {}) {
  const out = [];
  const add = (kind, value, min = 4) => { if (typeof value === 'string' && value.length >= min && value !== 'yolo' && !out.some((o) => o.value === value)) out.push({ kind, value }); };
  add('a home path', home);
  add('a user name', user);
  try { add('a git email', execFileSync('git', ['config', 'user.email'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch {}
  for (const list of Object.values(interfaces)) for (const a of list || []) if (isTailnetIP(a.address)) add('a tailnet address', canonicalIP(a.address));
  let config = null;
  const places = [root];
  try { places.push(resolveRepo(root).repoDir); } catch {}
  for (const dir of places) {
    try { config ??= JSON.parse(fs.readFileSync(path.join(dir, 'yolo.config.json'), 'utf8')); } catch {}
  }
  for (const [k, v] of Object.entries(config || {})) {
    if (k === 'agent' || typeof v !== 'string') continue;
    let host = null;
    try { host = new URL(v).hostname; } catch {}
    if (host && isLocal(host)) continue;
    add('a value from yolo.config.json', v);
    if (k === 'bundleId' && v.includes('.')) add('a value from yolo.config.json', v.slice(0, v.lastIndexOf('.')));
    if (!host) continue;
    add('a value from yolo.config.json', host);
    if (!/^[\d.]+$/.test(host)) for (const label of host.split('.').slice(0, -2)) add('a value from yolo.config.json', label, 8);
  }
  return out;
}

export const uncheckedKinds = (values) => ['a home path', 'a user name', 'a git email', 'a tailnet address', 'a value from yolo.config.json'].filter((kind) => !values.some((v) => v.kind === kind));

const hasAddress = (line, addresses) => (line.match(/[0-9a-f:]*:[0-9a-f:.]+/gi) || []).some((t) => {
  const parts = t.replace(/\.+$/, '').split(':');
  return parts.some((_, i) => parts.some((__, j) => j - i >= 2 && addresses.has(canonicalIP(parts.slice(i, j + 1).join(':')))));
});

export function textLeaks(file, content, values) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tests = values.map(({ kind, value }) => ({ kind, re: new RegExp(`(?<![A-Za-z0-9])${esc(value)}(?![A-Za-z0-9])`, 'i') }));
  const addresses = new Set(values.filter((v) => v.kind === 'a tailnet address').map((v) => v.value));
  const out = [];
  content.split('\n').forEach((text, i) => {
    const line = `${i ? '' : `${file} `}${text}`;
    const found = new Set(tests.filter((t) => t.re.test(line)).map((t) => t.kind));
    if (hasAddress(line, addresses)) found.add('a tailnet address');
    for (const kind of found) out.push({ file, line: i + 1, kind });
  });
  return out;
}

export const fileLeaks = (root, files, values) => files.flatMap((f) => textLeaks(f, fs.readFileSync(path.join(root, f), 'utf8'), values));

export function committedUpdating(target) {
  try { return execFileSync('git', ['show', `HEAD:${UPDATING_FILE}`], { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); } catch { return ''; }
}

export function releaseToPublish(target, { root = ROOT } = {}) {
  const version = installedVersion(root);
  if (!version) throw new Error('package.json has no release version (x.y.z, from 0.8.0 on)');
  let text = '';
  try { text = fs.readFileSync(path.join(root, RELEASES_FILE), 'utf8'); } catch {}
  const top = parseReleases(text)[0];
  if (top?.version !== version) throw new Error(`package.json says v${version} and the first section of ${RELEASES_FILE} is ${top ? `v${top.version}` : 'missing'}; write "## v${version}" there`);
  if (!top.body) throw new Error(`${RELEASES_FILE} has no notes under v${version}`);
  let last = null;
  try { last = releaseOf(execFileSync('git', ['show', 'HEAD:package.json'], { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch {}
  if (last && !olderVersion(last, version)) throw new Error(`the target is already at v${last}; merge a build that sets a newer version in package.json and adds its section to ${RELEASES_FILE}, then export`);
  return { version, last, notes: top.body };
}

export function listTracked(root = ROOT) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
}

export function appsOf(files) {
  const apps = new Set();
  for (const f of files) {
    const m = /^apps\/([a-z0-9-]+)\//.exec(f);
    if (m) apps.add(m[1]);
  }
  return [...apps].sort();
}

export function ownApps(root, files) {
  let main;
  try { main = resolveRepo(root).repoDir; } catch { return appsOf(files); }
  const live = appsRepo(main);
  return live ? [...new Set([...appsOf(files), ...appsOf(listTracked(live))])].sort() : appsOf(files);
}

export function exportList(files, apps = appsOf(files)) {
  const out = [];
  for (const f of files) {
    if (f.startsWith('apps/')) continue;
    if (f.startsWith('test/') && apps.some((a) => appTest(a, apps, f))) continue;
    if (PRIVATE_PREFIXES.some((p) => f.startsWith(p)) && !PRIVATE_KEEP.includes(f)) continue;
    out.push(f);
  }
  out.push(KEEP_FILE);
  return out.sort();
}

export function dirtyTracked(root = ROOT) {
  return execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' }).trim();
}

export function checkTarget(target, { root = ROOT, home = os.homedir(), dryRun = false } = {}) {
  const src = path.resolve(root);
  if (src === target || target.startsWith(src + path.sep)) throw new Error('export into a separate checkout, not this one');
  if (src.startsWith(target + path.sep) || target === path.parse(target).root) throw new Error(`${target} contains this checkout; export into a clone of the public repo`);
  if (target === path.resolve(home)) throw new Error('not into the home directory; export into a clone of the public repo');
  if (dryRun) return;
  if (!(fs.existsSync(target) && fs.statSync(target).isDirectory())) throw new Error(`${target} is not a directory; clone the public repo there first`);
  if (!fs.existsSync(path.join(target, '.git'))) throw new Error(`${target} is not a git checkout; clone the public repo there first`);
}

export function checkPaths(target, keep) {
  const seen = new Map();
  for (const f of keep) {
    const parts = f.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const rel = parts.slice(0, i).join('/');
      if (seen.has(rel)) continue;
      const abs = path.join(target, rel);
      let st = null;
      try { st = fs.lstatSync(abs); } catch {}
      seen.set(rel, st);
      if (!st) continue;
      if (st.isSymbolicLink()) throw new Error(`${rel} in the target is a symlink; remove it first`);
      const wantDir = i < parts.length;
      if (wantDir && !st.isDirectory()) throw new Error(`${rel} in the target is a file where the export needs a folder`);
      if (!wantDir && st.isDirectory()) throw new Error(`${rel} in the target is a folder where the export writes a file`);
    }
  }
}

export function exportTo(dir, { root = ROOT, dryRun = false, files = listTracked(root), home = os.homedir(), updating = null, values = privateValues(root, { home }) } = {}) {
  const target = path.resolve(dir);
  checkTarget(target, { root, home, dryRun });
  const apps = ownApps(root, files);
  const keep = [...new Set([...exportList(files, apps), UPDATING_FILE])].sort();
  if (!dryRun) checkPaths(target, keep);
  const keepSet = new Set(keep);
  if (updating?.notes?.length) {
    const ctx = updating.ctx ?? leakContext(root, { home, files });
    const allowed = new Set((updating.allow || []).flatMap((a) => [a, path.basename(a)]));
    for (const n of updating.notes) {
      if (n.name && (allowed.has(n.name) || allowed.has(path.basename(n.name)))) continue;
      const found = leaks(noteBlock(n.text), ctx, { sha: updating.sha });
      if (found.length) throw new Error(`the Breaking section of ${n.name || 'an entry'} has ${found.map((l) => `${l.kind} (line ${l.line} of the note as printed above)`).join(', ')}; it is written to the public repo as it stands. Reword it, or pass --allow-note ${n.name ? path.basename(n.name) : '<entry>'} after reading it`);
    }
  }
  const existing = committedUpdating(target);
  const updatingNow = updating ? updatingText({ existing, ...updating }) : existing || updatingText({ sha: '', date: '' });
  const priv = [...fileLeaks(root, keep.filter((f) => f !== KEEP_FILE && f !== UPDATING_FILE), values), ...textLeaks(UPDATING_FILE, updatingNow, values)];
  if (priv.length) throw new Error(`these files would publish private values; put placeholders there:\n${priv.map((l) => `${l.file}:${l.line} has ${l.kind}`).join('\n')}`);
  let stale = [];
  if (fs.existsSync(path.join(target, '.git'))) {
    try {
      stale = execFileSync('git', ['ls-files', '-z'], { cwd: target, encoding: 'utf8' }).split('\0').filter((f) => f && !keepSet.has(f));
    } catch { stale = []; }
  }
  if (!dryRun) {
    for (const f of keep) {
      const to = path.join(target, f);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (f === KEEP_FILE) fs.writeFileSync(to, '');
      else if (f === UPDATING_FILE) fs.writeFileSync(to, updatingNow);
      else fs.copyFileSync(path.join(root, f), to);
    }
    for (const f of stale) fs.rmSync(path.join(target, f), { force: true });
  }
  return { written: keep, removed: stale, apps };
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const usage = (why) => { console.error(`usage: node scripts/export.mjs <dir> [--dry-run] [--since <sha> | --no-notes] [--allow-note <entry>]...${why ? `; ${why}` : ''}`); process.exit(2); };
  let dryRun = false;
  let noNotes = false;
  let since = null;
  const allow = [];
  const dirs = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--dry-run') dryRun = true;
    else if (a === '--no-notes') noNotes = true;
    else if (a === '--since' || a === '--allow-note') {
      const v = args[++i];
      if (!v || v.startsWith('--')) usage(`${a} needs a value`);
      if (a === '--since') since = v; else allow.push(v);
    } else if (a.startsWith('--')) usage(`unknown ${a}`);
    else dirs.push(a);
  }
  if (dirs.length !== 1 || (since && noNotes)) usage();
  const dir = dirs[0];
  try {
    const dirty = dirtyTracked();
    if (dirty && !dryRun) throw new Error(`commit or stash first; the export names a sha and these differ from it:\n${dirty}`);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim().slice(0, 7);
    const release = releaseToPublish(path.resolve(dir));
    const values = privateValues();
    const unchecked = uncheckedKinds(values);
    if (unchecked.length && !dryRun) throw new Error(`cannot check the files for ${unchecked.join(', ')}; the export needs yolo.config.json, a git email and Tailscale running`);
    if (unchecked.length) console.log(`not checked: ${unchecked.join(', ')}\n`);
    console.log(`v${release.version}${release.last ? `, after v${release.last}` : ', the first numbered release here'}\n\n${release.notes.split('\n').map((l, i) => `${String(i + 1).padStart(3)}  ${l}`).join('\n')}\n`);
    const found = allow.includes(path.basename(RELEASES_FILE)) ? [] : leaks(release.notes, leakContext(), { sha });
    if (found.length) throw new Error(`the notes of v${release.version} have ${found.map((l) => `${l.kind} (line ${l.line} as printed above)`).join(', ')}; reword them, or pass --allow-note ${path.basename(RELEASES_FILE)} after reading them`);
    const date = execFileSync('git', ['log', '-1', '--format=%cs', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const prev = noNotes ? null : since ? resolveSince(since) : lastExport(path.resolve(dir));
    const notes = breakingSince(prev);
    console.log(noNotes ? `${UPDATING_FILE}: --no-notes, left as it is` : `${UPDATING_FILE}: ${notes.length} breaking note${notes.length === 1 ? '' : 's'} since ${prev.slice(0, 7)}${notes.length ? ', to be written under this export as:' : ''}`);
    for (const n of notes) console.log(`\n--- from ${n.name}\n${noteBlock(n.text).split('\n').map((l, i) => `${String(i + 1).padStart(3)}  ${l}`).join('\n')}\n---`);
    const r = exportTo(dir, { dryRun, values, updating: noNotes ? null : { sha, date, notes, allow } });
    for (const f of r.written) console.log(f);
    for (const f of r.removed) console.log(`removed ${f}`);
    console.log(`${dryRun ? 'would write' : 'wrote'} ${r.written.length} files, ${r.removed.length} removed, ${r.apps.length} apps left out (${r.apps.join(', ')})`);
    if (!dryRun) {
      const to = `git -C ${path.resolve(dir)}`;
      const v = `v${release.version}`;
      console.log(`next:\n  ${to} add -A && ${to} commit -m "Export from yolo at ${sha}" -m "${v}" && ${to} tag -a ${v} -m "yolo ${v}"\n  ${to} push --atomic origin main ${v}\n  git -C ${ROOT.replace(/\/$/, '')} tag ${v} ${sha}`);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
