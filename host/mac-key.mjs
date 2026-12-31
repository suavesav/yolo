#!/usr/bin/env node
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIR, withLock, writeSecret } from './devices.mjs';
import { readNoFollow } from './nofollow.mjs';

export const KEY_NAME = 'mac-key.pem';
export const INSTALLED_KEY = path.join('build', 'installed-key');
const OPENSSL = '/usr/bin/openssl';
const DAYS = 3650;
const POINT = 65;

export const macKeyPath = (dir = DIR) => path.join(dir, KEY_NAME);

function publicPoint(pem, file) {
  let key;
  try { key = crypto.createPrivateKey(pem); } catch { throw new Error(`${file} is not a private key`); }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1') throw new Error(`${file} is not a P-256 key`);
  return crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-POINT).toString('base64');
}

function read(dir) {
  const file = macKeyPath(dir);
  let pem;
  try { pem = readNoFollow(file); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  return { pem, publicKey: publicPoint(pem, file) };
}

export const macPublicKey = ({ dir = DIR } = {}) => read(dir)?.publicKey ?? null;

export function ensureMacKey({ dir = DIR } = {}) {
  return read(dir) ?? withLock(dir, () => {
    const have = read(dir);
    if (have) return have;
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    writeSecret(dir, macKeyPath(dir), privateKey.export({ type: 'pkcs8', format: 'pem' }));
    return read(dir);
  });
}

export function macCredentials({ dir = DIR } = {}) {
  const { pem, publicKey } = ensureMacKey({ dir });
  const cert = execFileSync(OPENSSL, ['req', '-x509', '-new', '-key', macKeyPath(dir), '-sha256', '-days', String(DAYS), '-subj', '/CN=yolo'], {
    encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
  });
  if (!new crypto.X509Certificate(cert).checkPrivateKey(crypto.createPrivateKey(pem))) throw new Error('the certificate does not match the Mac key');
  return { key: pem, cert, publicKey };
}

export function installedKey(root) {
  try { return fs.readFileSync(path.join(root, INSTALLED_KEY), 'utf8').trim() || null; } catch { return null; }
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  try { console.log(process.argv[2] === '--read' ? macPublicKey() ?? '' : ensureMacKey().publicKey); } catch (e) {
    console.error(`Mac key: ${e.message}`);
    process.exit(1);
  }
}
