import crypto from 'node:crypto';
import { signedBy } from './approvals.mjs';

export const UNLOCK_TTL = 10 * 60 * 1000;
export const UNLOCK_PREFIX = 'yolo unlock v1\n';
export const UNLOCK_DUE = 'Not sent. This needs Face ID now. Reopen Yolo and try again.';
export const PHONE_ONLY = 'Change Yolo from your phone';
const ISSUED_MAX = 20;

export function createUnlocks({ ttl = UNLOCK_TTL, now = Date.now } = {}) {
  const issued = new Map();
  const sweep = () => {
    for (const [nonce, u] of issued) if (u.expires <= now()) issued.delete(nonce);
    while (issued.size >= ISSUED_MAX) issued.delete(issued.keys().next().value);
  };
  return {
    issue({ device }) {
      sweep();
      const nonce = crypto.randomBytes(16).toString('hex');
      const expires = now() + ttl;
      const text = UNLOCK_PREFIX + JSON.stringify({ messages: 1, until: new Date(expires).toISOString(), nonce });
      issued.set(nonce, { text, device, expires, taken: false });
      return { nonce, text, seconds: Math.floor(ttl / 1000) };
    },
    take({ nonce, signature, device, key }) {
      const u = typeof nonce === 'string' ? issued.get(nonce) : undefined;
      if (!u || u.taken || u.device !== device || u.expires <= now() || !signedBy(key, u.text, signature)) return null;
      u.taken = true;
      return { giveBack() { u.taken = false; } };
    },
  };
}
