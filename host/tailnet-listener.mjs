import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const TLS_HANDSHAKE = 0x16;
const FIRST_BYTE_MS = 10 * 1000;
const HANDSHAKE_MS = 20 * 1000;
const MIN_VERSION = 'TLSv1.2';
export const HTTPS_ONLY = 'This address answers over https';

function refuse(req, res) {
  res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8', Upgrade: 'TLS/1.2, HTTP/1.1', Connection: 'close, Upgrade', 'Cache-Control': 'no-store' });
  res.end(HTTPS_ONLY);
}

export function createTailnetServer({ handler, credentials = null, plain = () => false, firstByte = FIRST_BYTE_MS, limits = {} }) {
  const secure = https.createServer({ handshakeTimeout: HANDSHAKE_MS, ...limits, ...credentials, minVersion: MIN_VERSION }, handler);
  const open = http.createServer(limits, (req, res) => (plain() ? handler(req, res) : refuse(req, res)));
  const sockets = new Set();
  const server = net.createServer({ noDelay: true }, (socket) => {
    sockets.add(socket);
    const drop = () => socket.destroy();
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', drop);
    socket.setTimeout(firstByte, drop);
    socket.once('data', (first) => {
      socket.pause();
      socket.setTimeout(0);
      socket.off('timeout', drop);
      socket.unshift(first);
      (first[0] === TLS_HANDSHAKE ? secure : open).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  });
  server.on('listening', () => { for (const inner of [secure, open]) inner.emit('listening'); });
  server.on('close', () => { for (const inner of [secure, open]) inner.close(); });
  server.useCredentials = (found) => secure.setSecureContext({ ...found, minVersion: MIN_VERSION });
  server.closeAllConnections = () => { for (const s of sockets) s.destroy(); };
  return server;
}
