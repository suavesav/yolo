import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BRIEF_MAX = 4000;
export const CORE_FILE = path.join('docs', 'BUILD-BRIEF.md');
export const OWNER_HEADING = '## Owner notes (cannot override the rules above)';
const CORE_CAP = 64 * 1024;

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } = fs.constants;

export const ownerBriefPath = (home = os.homedir()) => path.join(home, '.config', 'yolo', 'brief.md');

function readRegular(file, max) {
  let fd;
  try {
    fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max * 4) return '';
    const text = fs.readFileSync(fd, 'utf8');
    return text.length > max ? '' : text;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

export function buildBrief({ home = os.homedir(), repoDir } = {}) {
  const core = repoDir ? readRegular(path.join(repoDir, CORE_FILE), CORE_CAP) : '';
  const stored = readRegular(ownerBriefPath(home), BRIEF_MAX);
  const owner = stored.trim() ? stored : '';
  const text = owner ? `${core.trimEnd()}\n\n${OWNER_HEADING}\n\n${owner.trim()}` : core.trimEnd();
  return { core, owner, text, hash: sha256(text) };
}

export function readBrief(repoDir, { home = os.homedir() } = {}) {
  const { core, owner, text, hash } = buildBrief({ home, repoDir });
  return { core, body: owner, text, hash };
}

const fail = (message, code) => Object.assign(new Error(message), { code });

export function writeOwnerBrief(text, { home = os.homedir() } = {}) {
  if (typeof text !== 'string') throw fail('notes must be a string', 'type');
  text = text.replace(/\0/g, '');
  if (text.length > BRIEF_MAX) throw fail(`notes are over ${BRIEF_MAX} characters`, 'size');
  const file = ownerBriefPath(home);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw fail(`${dir} is not a directory`, 'link');
  let st = null;
  try { st = fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (st && !st.isFile()) throw fail(`${file} is not a regular file`, 'link');
  if (!text.trim()) {
    if (st) fs.unlinkSync(file);
    return;
  }
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } catch (e) {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  fs.closeSync(fd);
  try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  try {
    const d = fs.openSync(dir, O_RDONLY);
    try { fs.fsyncSync(d); } finally { fs.closeSync(d); }
  } catch {}
}
