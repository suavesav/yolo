import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gitPath } from './gitpath.mjs';

export const ROOT_KEY = 'yolo.root';
export const YOLO_READS = ['docs', 'host', 'scripts', 'test', 'deploy', 'changelog/README.md', 'package.json'];

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export const appsPath = (yoloDir) => `${path.resolve(yoloDir)}-apps`;

const seen = new Map();
export function yoloOf(repoDir) {
  const file = path.join(repoDir, '.git', 'config');
  let st;
  try { st = fs.lstatSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
  const hit = seen.get(file);
  if (hit?.stamp === stamp) return hit.yoloDir;
  let yoloDir = null;
  try {
    const out = execFileSync('git', ['config', '--file', file, '--no-includes', '--get', ROOT_KEY], {
      env: { PATH: gitPath(process.env.PATH || '/usr/bin:/bin') }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (path.isAbsolute(out)) yoloDir = real(out);
  } catch (e) {
    if (e.status !== 1) throw e;
  }
  seen.set(file, { stamp, yoloDir });
  return yoloDir;
}

export function appsRepo(yoloDir) {
  const dir = appsPath(yoloDir);
  const home = yoloOf(dir);
  return home && home === real(yoloDir) ? real(dir) : null;
}

export function repoRole(repoDir) {
  const yoloDir = yoloOf(repoDir);
  if (yoloDir) return { kind: 'apps', yoloDir, appsRepoDir: repoDir };
  return { kind: 'yolo', yoloDir: repoDir, appsRepoDir: appsRepo(repoDir) };
}

const quote = (p) => `"${p}"`;
export function fromAppsRepo(text, yoloDir) {
  const at = (rel) => path.join(yoloDir, rel);
  return text
    .replace(/git show refs\/heads\/main:(docs\/(?:DESIGN|BRIDGES)\.md)/g, (_, f) => `cat ${quote(at(f))}`)
    .replace(/npm run test:build/g, () => `node ${quote(at('host/build.mjs'))} test`)
    .replace(/node --test test\/([a-z-]+\.test\.mjs)/g, (_, f) => `YOLO_APPS_DIR="$PWD/apps" node --test ${quote(at(`test/${f}`))}`)
    .replace(/(?<![\w/.-])(docs\/(?:DESIGN|BRIDGES)\.md|changelog\/README\.md)/g, (_, f) => at(f));
}

export const appsRepoRules = (yoloDir) => [
  '## This repo',
  '',
  `This repo holds only apps. yolo itself is installed at ${yoloDir}, and this build can read its docs, host code and tests there but not change them. A build that changes anything outside apps/<slug>/ is refused.`,
  'If the request needs a change to yolo itself (a new bridge, the launcher, the host), build what works without it. Say in your final message what yolo lacks, and that the owner can ask for it in Yolo\'s own log.',
].join('\n');
