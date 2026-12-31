import crypto from 'node:crypto';
import http from 'node:http';
import { startPairing, redeemPairing } from '../host/devices.mjs';

const PEER = '100.64.0.7';
const OWNER = 'me@example.com';

export function newKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const key = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString('base64');
  return { key, sign: (text) => crypto.sign('sha256', Buffer.from(text, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64') };
}

export function request(base, p, headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + p);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

export const peerOptions = (devicesDir, node = 'nPHONE') => ({
  devicesDir,
  remoteAddress: (req) => (req.headers['x-test-peer'] ? PEER : req.socket.remoteAddress),
  tailnet: { owner: async () => OWNER, login: async () => OWNER, node: async () => node },
});

export function pairedPhone(devicesDir, { signs = true, node = 'nPHONE' } = {}) {
  const mine = newKey();
  const { code } = startPairing({ dir: devicesDir });
  const device = redeemPairing({ code, node, key: signs ? mine.key : null, dir: devicesDir });
  const headers = { 'X-Test-Peer': '1', 'X-Yolo-Build': '1', Authorization: `Bearer ${device.token}` };
  const post = (base, p, body, extra = {}) => request(base, p, { ...headers, ...extra }, body);
  const approval = (base, id, extra = {}) => post(base, `/api/build/${id}/approval`, {}, { 'X-Yolo-Shell': '1', ...extra });
  return {
    device,
    headers,
    post,
    approval,
    sign: mine.sign,
    options: peerOptions(devicesDir, node),
    async unlock(base) {
      const asked = (await post(base, '/api/unlock', {}, { 'X-Yolo-Shell': '1' })).json();
      return { nonce: asked.nonce, signature: mine.sign(asked.text) };
    },
    async merge(base, id) {
      const asked = await approval(base, id);
      if (asked.status !== 200) return asked;
      const { needed, nonce, text } = asked.json();
      return post(base, `/api/build/${id}/merge`, needed ? { approval: { nonce, signature: mine.sign(text) } } : {});
    },
  };
}
