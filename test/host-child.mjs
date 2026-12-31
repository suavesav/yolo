import fs from 'node:fs';
import http from 'node:http';
import { createServer } from '../host/serve.mjs';
import { peerOptions } from './phone.mjs';

const { devicesDir, page, ...opts } = JSON.parse(process.argv[2]);
const server = createServer({
  ...opts, ...peerOptions(devicesDir), autoMerge: false, soloUrl: '', restart: () => true, install: async () => ({ ok: true }),
  pageHook(html) {
    const does = fs.existsSync(page) ? fs.readFileSync(page, 'utf8') : '';
    if (does === 'throws') throw new Error('words from inside');
    return does === 'breaks' ? 7 : html;
  },
});
const impatient = http.createServer({ requestTimeout: 300, headersTimeout: 300, connectionsCheckingInterval: 50 }, server.listeners('request')[0]);
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const ports = [await listen(server), await listen(impatient)];
server.adopt();
for (const a of server.apps()) console.log(a.dir);
console.log(`ports ${ports.join(' ')}`);
