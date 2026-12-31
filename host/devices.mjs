import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { publicKeyFrom } from './approvals.mjs';
import { narrow, replaceToken } from './identity.mjs';
import { readNoFollow } from './nofollow.mjs';

export const DIR = path.join(os.homedir(), '.config', 'yolo');
export const PAIR_TTL = 10 * 60 * 1000;
export const MAX_TRIES = 5;
export const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LOCK_NAME = '.devices.lock';
export const LOCK_STALE = 10 * 1000;
export const LOCK_WAIT = 1000;
const CODE_LEN = 8;
const NAME_RE = /^[A-Za-z0-9 ._-]{1,40}$/;

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;

export class PairError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const paths = (dir = DIR) => ({ dir, devices: path.join(dir, 'devices.json'), pairing: path.join(dir, 'pairing.json'), lock: path.join(dir, LOCK_NAME), token: path.join(dir, 'host-token') });
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest();

function digest(hex) {
  return typeof hex === 'string' && /^[0-9a-f]{64}$/.test(hex) ? Buffer.from(hex, 'hex') : null;
}

function readJson(file) {
  let text;
  try { text = readNoFollow(file); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (!text.trim()) return null;
  return JSON.parse(text);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`${dir} is not a directory`);
  narrow(dir, 0o700);
}

function syncDir(dir) {
  let fd;
  try {
    fd = fs.openSync(dir, O_RDONLY);
    fs.fsyncSync(fd);
  } catch (e) {
    if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EBADF'].includes(e.code)) throw e;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function writeSecret(dir, file, text) {
  ensureDir(dir);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } catch (e) {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  syncDir(dir);
}

const writeJson = (dir, file, value) => writeSecret(dir, file, `${JSON.stringify(value, null, 2)}\n`);

const remove = (file) => fs.rmSync(file, { force: true });

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function withLock(dir, fn, { wait = LOCK_WAIT, stale = LOCK_STALE } = {}) {
  ensureDir(dir);
  const lock = path.join(dir, LOCK_NAME);
  const end = Date.now() + wait;
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lock, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let st = null;
    try { st = fs.lstatSync(lock); } catch {}
    if (st && Date.now() - st.mtimeMs > stale) { remove(lock); continue; }
    if (Date.now() >= end) throw new Error('devices locked by another process');
    pause(10);
  }
  try {
    fs.writeSync(fd, `${process.pid}\n`);
    fs.closeSync(fd);
    fd = undefined;
    return fn();
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    remove(lock);
  }
}

function readDevices(file) {
  const v = readJson(file);
  if (v === null) return [];
  if (!Array.isArray(v?.devices)) throw new Error(`${file} has no devices list`);
  return v.devices.filter((d) => d && typeof d === 'object');
}

const shown = ({ hash, key, ...rest }) => ({ ...rest, signs: typeof key === 'string' });

export const normalizeCode = (code) => String(code ?? '').toUpperCase().replace(/[\s-]/g, '');

export function cleanName(name) {
  const n = (name === undefined || name === null ? '' : String(name)).trim() || 'phone';
  if (!NAME_RE.test(n)) throw new PairError('name', 'name: up to 40 letters, digits, spaces, dots, dashes or underscores');
  return n;
}

function makeCode() {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export function startPairing({ name, ttlMs = PAIR_TTL, now = Date.now(), dir, lock } = {}) {
  const p = paths(dir);
  const clean = cleanName(name);
  const code = makeCode();
  const expires = new Date(now + ttlMs).toISOString();
  withLock(p.dir, () => writeJson(p.dir, p.pairing, { hash: sha256(normalizeCode(code)).toString('hex'), name: clean, expires, tries: 0 }), lock);
  return { code, expires, name: clean };
}

function uniqueName(list, name) {
  const taken = new Set(list.map((d) => d.name));
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`)) return `${name} ${n}`;
}

function newId(list) {
  const taken = new Set(list.map((d) => d.id));
  for (;;) {
    const id = crypto.randomBytes(4).toString('hex');
    if (!taken.has(id)) return id;
  }
}

export function redeemPairing({ code, node, key = null, now = Date.now(), dir, lock } = {}) {
  if (typeof node !== 'string' || !node) throw new TypeError('redeemPairing needs the node id');
  if (key !== null && !publicKeyFrom(key)) throw new PairError('key', 'bad key');
  const p = paths(dir);
  return withLock(p.dir, () => {
    const pending = readJson(p.pairing);
    if (!pending) throw new PairError('none', 'no pairing code');
    if (!(Date.parse(pending.expires) > now)) {
      remove(p.pairing);
      throw new PairError('none', 'pairing code expired');
    }
    if (pending.spent === true) throw new PairError('spent', 'pairing code spent');
    const want = digest(pending.hash);
    if (!want) throw new PairError('none', 'no pairing code');
    if (!crypto.timingSafeEqual(sha256(normalizeCode(code)), want)) {
      const tries = (Number.isInteger(pending.tries) ? pending.tries : 0) + 1;
      if (tries >= MAX_TRIES) {
        writeJson(p.dir, p.pairing, { name: pending.name, expires: pending.expires, tries, spent: true });
        throw new PairError('spent', 'pairing code spent');
      }
      writeJson(p.dir, p.pairing, { ...pending, tries });
      throw new PairError('bad', 'wrong code');
    }
    remove(p.pairing);
    const list = readDevices(p.devices).filter((d) => d.node !== node);
    const token = crypto.randomBytes(32).toString('base64url');
    const device = {
      id: newId(list),
      name: uniqueName(list, cleanName(pending.name)),
      hash: sha256(token).toString('hex'),
      node,
      added: new Date(now).toISOString(),
      seen: null,
      ...(key === null ? {} : { key }),
    };
    writeJson(p.dir, p.devices, { devices: [...list, device] });
    return { id: device.id, name: device.name, token };
  }, lock);
}

export function listDevices({ dir } = {}) {
  return readDevices(paths(dir).devices).map(shown);
}

export function hasDevices({ dir } = {}) {
  return readDevices(paths(dir).devices).length > 0;
}

export function deviceForNode(node, { dir } = {}) {
  if (typeof node !== 'string' || !node) return null;
  const d = readDevices(paths(dir).devices).find((x) => x.node === node);
  return d ? shown(d) : null;
}

export function markSecure(node, { dir, lock } = {}) {
  const p = paths(dir);
  const due = (list) => list.find((d) => d.node === node && d.secure !== true);
  if (typeof node !== 'string' || !node || !due(readDevices(p.devices))) return false;
  return withLock(p.dir, () => {
    const list = readDevices(p.devices);
    const d = due(list);
    if (!d) return false;
    d.secure = true;
    writeJson(p.dir, p.devices, { devices: list });
    return true;
  }, lock);
}

export function plainHttpNeeded({ dir } = {}) {
  const list = readDevices(paths(dir).devices);
  return !list.length || list.some((d) => d.secure !== true);
}

export function deviceKey(id, { dir } = {}) {
  const key = readDevices(paths(dir).devices).find((d) => d.id === id)?.key;
  return typeof key === 'string' ? key : null;
}

export function removeDevice(nameOrId, { dir, lock } = {}) {
  const p = paths(dir);
  return withLock(p.dir, () => {
    const list = readDevices(p.devices);
    const key = String(nameOrId ?? '');
    let i = list.findIndex((d) => d.id === key);
    if (i < 0) i = list.findIndex((d) => d.name === key);
    if (i < 0) return null;
    const [gone] = list.splice(i, 1);
    writeJson(p.dir, p.devices, { devices: list });
    replaceToken(p.token);
    return shown(gone);
  }, lock);
}

export function deviceForBearer(header, { node = null, dir } = {}) {
  if (typeof header !== 'string') return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!m) return null;
  const h = sha256(m[1]);
  let found = null;
  for (const d of readDevices(paths(dir).devices)) {
    const b = digest(d.hash);
    if (b && crypto.timingSafeEqual(h, b) && !found) found = d;
  }
  if (!found) return null;
  if (!found.node || found.node !== node) return null;
  return shown(found);
}
