import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GIT_SAFE, gitEnv } from './build.mjs';
import { olderVersion } from './launcher/model.js';

export const FIRST_RELEASE = '0.8';
export const RELEASES_FILE = 'docs/RELEASES.md';
const NUMBER = /^(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})$/;
const HEADING = /^## v(\d+\.\d+(?:\.\d+)?)$/;
const SHELL_COMMITS = 20;
const BATCH_LINE = /^(?:[0-9a-f]{40,64} blob \d+|\S+ missing)$/m;

export function releaseOf(packageText) {
  let v;
  try { v = JSON.parse(packageText).version; } catch { return null; }
  if (typeof v !== 'string' || !NUMBER.test(v)) return null;
  const short = v.replace(/\.0$/, '');
  return olderVersion(short, FIRST_RELEASE) ? null : short;
}

export function installedVersion(root) {
  try { return releaseOf(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return null; }
}

export function parseReleases(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = HEADING.exec(line);
    if (m) out.push({ version: m[1], body: [] });
    else if (out.length) out.at(-1).body.push(line);
  }
  return out.map((r) => ({ version: r.version, body: r.body.join('\n').trim() }));
}

export function releasesBetween(text, from, to) {
  if (!to) return [];
  return parseReleases(text).filter((r) => !olderVersion(to, r.version) && (!from || olderVersion(from, r.version)));
}

export function shellRelease(repoDir, ref = 'refs/heads/main') {
  const git = (args, input) => execFileSync('git', [...GIT_SAFE, ...args], { cwd: repoDir, env: gitEnv(), encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 });
  try {
    const commits = git(['log', `--max-count=${SHELL_COMMITS}`, '--format=%H', ref, '--', 'Shell', ':(exclude)Shell/UITests']).split('\n').filter(Boolean);
    if (!commits.length) return null;
    const packages = git(['cat-file', '--batch'], commits.map((sha) => `${sha}:package.json\n`).join('')).split(BATCH_LINE);
    let newest = null;
    for (const text of packages) {
      const v = releaseOf(text);
      if (v && (!newest || olderVersion(newest, v))) newest = v;
    }
    return newest;
  } catch { return null; }
}

export function versionReader(repoDir) {
  let at = null;
  let shell = null;
  return () => {
    if (!repoDir) return { version: null, shellNeeds: null };
    let head = null;
    try { head = execFileSync('git', [...GIT_SAFE, 'rev-parse', '--verify', '-q', 'refs/heads/main'], { cwd: repoDir, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
    if (head !== at) { at = head; shell = head ? shellRelease(repoDir, head) : null; }
    return { version: installedVersion(repoDir), shellNeeds: shell };
  };
}
