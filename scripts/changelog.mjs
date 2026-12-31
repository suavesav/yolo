#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appsRepo } from '../host/repos.mjs';

const NAME_RE = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
export const MAX_SLUG = 60;
const HEADING_RE = /^# (\d{4}-\d{2}-\d{2})(?: to (\d{4}-\d{2}-\d{2}))? — (.+)$/;

export function parseEntry(name, text) {
  const nameMatch = NAME_RE.exec(name);
  if (!nameMatch) throw new Error(`bad changelog filename (want YYYY-MM-DD-slug.md): ${name}`);
  const fileDate = nameMatch[1];
  if (nameMatch[2].length > MAX_SLUG) throw new Error(`slug longer than ${MAX_SLUG} in ${name}`);

  const lines = text.split('\n');
  const headingMatch = HEADING_RE.exec(lines[0] ?? '');
  if (!headingMatch) throw new Error(`bad changelog heading in ${name}: ${JSON.stringify(lines[0] ?? '')}`);
  const [, date, end = null, title] = headingMatch;
  if (date !== fileDate) throw new Error(`heading date ${date} does not match filename date ${fileDate} in ${name}`);
  if ((lines[1] ?? '').trim() !== '') throw new Error(`line 2 is not blank in ${name}`);

  let fenced = false;
  for (let i = 1; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fenced = !fenced;
    else if (!fenced && lines[i].startsWith('# ')) throw new Error(`second top-level heading in ${name} at line ${i + 1}`);
  }

  const body = lines.slice(2).join('\n');
  if (!body.trim()) throw new Error(`empty body in ${name}`);

  return { name, date, end, title, body, text, breaking: breakingOf(name, text) };
}

export const BREAKING = '## Breaking';

export function breakingOf(name, text) {
  const lines = String(text).split('\n');
  let fenced = false;
  let at = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fenced = !fenced; continue; }
    if (fenced) continue;
    if (/^##\s*breaking\b/i.test(lines[i])) {
      if (lines[i].trimEnd() !== BREAKING) throw new Error(`the heading is spelled "${BREAKING}" and nothing else, in ${name}: ${JSON.stringify(lines[i])}`);
      if (at >= 0) throw new Error(`second "${BREAKING}" heading in ${name} at line ${i + 1}`);
      at = i;
    } else if (at >= 0 && end === lines.length && lines[i].startsWith('## ')) end = i;
  }
  if (at < 0) return null;
  const body = lines.slice(at + 1, end).join('\n').trim();
  if (!body) throw new Error(`empty "${BREAKING}" section in ${name}`);
  return body;
}

export function listEntries(dir) {
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md');
  names.sort().reverse();
  return names.map((name) => parseEntry(name, fs.readFileSync(path.join(dir, name), 'utf8')));
}

export function listAll(root, appsDir = path.join(appsRepo(root) ?? root, 'apps')) {
  const all = listEntries(path.join(root, 'changelog')).map((e) => ({ ...e, app: null, name: `changelog/${e.name}`, file: e.name }));
  let apps = [];
  try { apps = fs.readdirSync(appsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  for (const app of apps) {
    const dir = path.join(appsDir, app, 'changelog');
    if (!fs.existsSync(dir)) continue;
    for (const e of listEntries(dir)) all.push({ ...e, app, name: `apps/${app}/changelog/${e.name}`, file: e.name });
  }
  return all.sort((a, b) => (a.file < b.file ? 1 : a.file > b.file ? -1 : a.name.localeCompare(b.name)));
}

export function selectEntries(entries, { since, last } = {}) {
  let result = entries;
  if (since) result = result.filter((e) => e.date >= since);
  if (last) result = result.slice(0, last);
  return result;
}

export function formatList(entries) {
  return entries
    .map((e) => `${e.end ? `${e.date} to ${e.end}` : e.date}  ${e.title}  (${e.name})`)
    .join('\n');
}

export function formatFull(entries) {
  return entries.map((e) => e.text.replace(/\n+$/, '')).join('\n\n') + '\n';
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function main() {
  const args = process.argv.slice(2);
  let full = false;
  let since = null;
  let last = null;
  let dir = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--full') full = true;
    else if (a === '--since' || a === '--last' || a === '--dir') {
      if (args[i + 1] === undefined) return fail(`${a} needs a value`);
      if (a === '--since') since = args[++i];
      else if (a === '--last') last = args[++i];
      else dir = args[++i];
    } else return fail(`unknown flag: ${a}`);
  }

  if (since != null && !/^\d{4}-\d{2}-\d{2}$/.test(since)) return fail(`bad --since value: ${since}`);
  if (last != null) {
    if (!/^[1-9]\d*$/.test(last)) return fail(`bad --last value: ${last}`);
    last = Number(last);
  }

  let entries;
  try {
    entries = dir ? listEntries(dir) : listAll(fileURLToPath(new URL('..', import.meta.url)));
  } catch (err) {
    return fail(err.message);
  }

  entries = selectEntries(entries, { since, last });
  process.stdout.write((full ? formatFull(entries).replace(/\n$/, '') : formatList(entries)) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
