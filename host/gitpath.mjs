import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SHIM_DIR = '/usr/bin';
const NEED_SHIM = ['swiftc', 'clang'];
const known = new Map();

function runnable(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
}

function developerDir() {
  try { return execFileSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim(); } catch { return null; }
}

export function pathWithGit(PATH, { platform = process.platform, find = developerDir } = {}) {
  if (platform !== 'darwin' || !PATH) return PATH;
  const dirs = PATH.split(':');
  const at = dirs.indexOf(SHIM_DIR);
  if (at < 0 || dirs.slice(0, at).some((d) => path.isAbsolute(d) && runnable(path.join(d, 'git')))) return PATH;
  const dev = find();
  if (!dev || !path.isAbsolute(dev)) return PATH;
  const bin = path.join(dev, 'usr', 'bin');
  if (bin.includes(':') || !runnable(path.join(bin, 'git')) || NEED_SHIM.some((tool) => runnable(path.join(bin, tool)))) return PATH;
  return [...dirs.slice(0, at), bin, ...dirs.slice(at)].join(':');
}

export function gitPath(PATH = process.env.PATH) {
  if (!known.has(PATH)) known.set(PATH, pathWithGit(PATH));
  return known.get(PATH);
}
