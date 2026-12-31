import crypto from 'node:crypto';

export const APPROVAL_TTL = 5 * 60 * 1000;
export const APPROVAL_PREFIX = 'yolo merge v1\n';
export const FILES_SHOWN = 200;
const PENDING_MAX = 20;
const REQUEST_MAX = 300;
const POINT_BYTES = 65;

function shortened(request) {
  const chars = [...String(request ?? '').toWellFormed()];
  return chars.length > REQUEST_MAX ? `${chars.slice(0, REQUEST_MAX).join('')}...` : chars.join('');
}

export function publicKeyFrom(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]{87}=$/.test(text)) return null;
  const point = Buffer.from(text, 'base64');
  if (point.length !== POINT_BYTES || point[0] !== 4) return null;
  const x = point.subarray(1, 33).toString('base64url');
  const y = point.subarray(33).toString('base64url');
  try { return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' }); } catch { return null; }
}

export function signedBy(key, text, signature) {
  const publicKey = publicKeyFrom(key);
  if (!publicKey || typeof signature !== 'string' || signature.length > 200) return false;
  try { return crypto.verify('sha256', Buffer.from(text, 'utf8'), { key: publicKey, dsaEncoding: 'der' }, Buffer.from(signature, 'base64')); } catch { return false; }
}

export function createApprovals({ ttl = APPROVAL_TTL, now = Date.now } = {}) {
  const pending = new Map();
  const sweep = () => {
    for (const [nonce, p] of pending) if (p.expires <= now()) pending.delete(nonce);
    while (pending.size >= PENDING_MAX) pending.delete(pending.keys().next().value);
  };
  return {
    issue({ device, id, head, request, files }) {
      sweep();
      const nonce = crypto.randomBytes(16).toString('hex');
      const shown = files.slice(0, FILES_SHOWN);
      const text = APPROVAL_PREFIX + JSON.stringify({ id, head, request: shortened(request), files: shown, more: files.length - shown.length, nonce });
      pending.set(nonce, { text, device, id, head, files: files.map((f) => f.path), expires: now() + ttl });
      return { nonce, text };
    },
    redeem({ nonce, signature, device, key, id }) {
      const p = typeof nonce === 'string' ? pending.get(nonce) : undefined;
      if (!p || p.device !== device || p.id !== id) return null;
      pending.delete(nonce);
      if (p.expires <= now() || !signedBy(key, p.text, signature)) return null;
      return { head: p.head, files: p.files };
    },
  };
}
