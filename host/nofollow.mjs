import fs from 'node:fs';
import path from 'node:path';

const { O_RDONLY, O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = fs.constants;

const fail = (message, code) => Object.assign(new Error(message), { code });

export function openNoFollow(file, flags, mode = 0o644) {
  const dir = path.dirname(file);
  if (!fs.lstatSync(dir).isDirectory()) throw fail(`${dir} is not a directory`, 'ENOTDIR');
  const fd = fs.openSync(file, flags | O_NOFOLLOW | O_NONBLOCK, mode);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw fail(`${file} is not a regular file`, 'EFTYPE');
    if (st.nlink !== 1) throw fail(`${file} has ${st.nlink} links`, 'EMLINK');
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
  return fd;
}

export const openAppend = (file, mode = 0o644) => openNoFollow(file, O_WRONLY | O_APPEND | O_CREAT, mode);

export function appendNoFollow(file, text) {
  const fd = openAppend(file);
  try { fs.writeSync(fd, text); } finally { fs.closeSync(fd); }
}

export function writeNoFollow(file, text) {
  const fd = openNoFollow(file, O_WRONLY | O_CREAT);
  try {
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, text, 0);
  } finally { fs.closeSync(fd); }
}

export function readNoFollow(file) {
  const fd = openNoFollow(file, O_RDONLY);
  try { return fs.readFileSync(fd, 'utf8'); } finally { fs.closeSync(fd); }
}

export function readTailNoFollow(file, max) {
  const fd = openNoFollow(file, O_RDONLY);
  try {
    const size = fs.fstatSync(fd).size;
    const n = Math.min(size, max);
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}
