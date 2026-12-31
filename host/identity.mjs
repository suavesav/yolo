import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const TOKEN_PATH = path.join(os.homedir(), '.config', 'yolo', 'host-token');
const APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const STATUS_TTL = 60 * 1000;
const STATUS_TIMEOUT = 5000;

export function isTailnetIP(ip) {
  const c = canonicalIP(ip);
  if (!c) return false;
  if (net.isIPv4(c)) {
    const [a, b] = c.split('.').map(Number);
    return a === 100 && b >= 64 && b <= 127;
  }
  return c.startsWith('fd7a:115c:a1e0:');
}

export function canonicalIP(ip) {
  if (typeof ip !== 'string') return null;
  let s = ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (net.isIPv4(s)) return s;
  if (!net.isIPv6(s)) return null;
  try { return new URL(`http://[${s}]/`).hostname.slice(1, -1); } catch { return null; }
}

export function tailnetAddresses(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const list of Object.values(interfaces)) {
    for (const i of list || []) if (isTailnetIP(i.address)) out.push(canonicalIP(i.address));
  }
  return out;
}

export function tailscaleBin(env = process.env) {
  for (const dir of (env.PATH || '').split(':')) {
    if (!dir) continue;
    const p = path.join(dir, 'tailscale');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  try { fs.accessSync(APP_CLI, fs.constants.X_OK); return APP_CLI; } catch {}
  return null;
}

const TAGGED = 'tagged-devices';
export function parseStatus(status) {
  const users = status?.User || {};
  const login = (id) => {
    const u = users[String(id)];
    const l = u && typeof u.LoginName === 'string' ? u.LoginName : null;
    return l === TAGGED ? null : l;
  };
  const self = new Set();
  for (const ip of status?.Self?.TailscaleIPs || []) { const c = canonicalIP(ip); if (c) self.add(c); }
  const peers = new Map();
  const nodes = new Map();
  for (const p of Object.values(status?.Peer || {})) {
    const l = login(p?.UserID);
    const id = p?.ID === undefined || p?.ID === null ? '' : String(p.ID);
    for (const ip of p?.TailscaleIPs || []) {
      const c = canonicalIP(ip);
      if (!c) continue;
      peers.set(c, l);
      if (id) nodes.set(c, id);
    }
  }
  const tagged = Array.isArray(status?.Self?.Tags) && status.Self.Tags.length > 0;
  return { owner: !tagged && status?.Self?.UserID !== undefined ? login(status.Self.UserID) : null, self, peers, nodes };
}

export function runStatus(bin = tailscaleBin()) {
  if (!bin) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(bin, ['status', '--json'], { timeout: STATUS_TIMEOUT, maxBuffer: 16 * 1024 * 1024 }, (e, stdout) => {
      if (e) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
}

export function tailnetDirectory({ fetch = runStatus, ttl = STATUS_TTL, now = Date.now } = {}) {
  let parsed = null;
  let at = null;
  let inflight = null;
  const refresh = () => {
    if (!inflight) {
      inflight = Promise.resolve().then(fetch).then((s) => { if (s) parsed = parseStatus(s); }).catch(() => {}).finally(() => { at = now(); inflight = null; });
    }
    return inflight;
  };
  const stale = () => at === null || now() - at > ttl;
  const peer = async (ip) => {
    const c = canonicalIP(ip);
    if (!c || !isTailnetIP(c)) return null;
    if (stale() || (parsed && !parsed.peers.has(c) && !parsed.self.has(c))) await refresh();
    if (!parsed || parsed.self.has(c)) return null;
    return c;
  };
  return {
    async owner() { if (stale()) await refresh(); return parsed?.owner ?? null; },
    async login(ip) {
      const c = await peer(ip);
      return c ? parsed.peers.get(c) ?? null : null;
    },
    async node(ip) {
      const c = await peer(ip);
      return c ? parsed.nodes.get(c) ?? null : null;
    },
  };
}

export function ensureToken(file = TOKEN_PATH) {
  const have = readToken(file);
  if (have) {
    narrow(path.dirname(file), 0o700);
    narrow(file, 0o600);
    return have;
  }
  return replaceToken(file);
}

export function replaceToken(file = TOKEN_PATH) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(file), 0o700);
  const token = crypto.randomBytes(32).toString('hex');
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  return token;
}

export function narrow(p, mode) {
  if ((fs.statSync(p).mode & 0o777 & ~mode) !== 0) fs.chmodSync(p, mode);
}

export function readToken(file = TOKEN_PATH) {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    return t || null;
  } catch { return null; }
}

export function bearerMatches(header, token) {
  if (!token || typeof header !== 'string') return false;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
