import fs from 'node:fs';
import path from 'node:path';

export const REPO = 'https://github.com/suavesav/yolo.git';
export const EXPORT_SUBJECT = /^Export from yolo at ([0-9a-f]{7,40})$/;

export function repoKey(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  const strip = (p) => p.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const m = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:]*)(?::(\d+))?\/(.*)$/i.exec(s);
  if (m) {
    const [, scheme, host, port, rest] = m;
    const proto = scheme.toLowerCase();
    if (proto === 'file') return host ? '' : strip(realOf(`/${rest}`));
    const usual = { https: '443', ssh: '22' }[proto];
    if (!usual || !host || (port && port !== usual)) return '';
    return `${host}/${strip(rest)}`.toLowerCase();
  }
  const scp = /^(?:[^@/:]+@)?([^/:]+):(?!\/)(.+)$/.exec(s);
  if (scp && !/^[./]/.test(s)) return `${scp[1]}/${strip(scp[2])}`.toLowerCase();
  return strip(realOf(path.resolve(s)));
}

function realOf(p) {
  try { return fs.realpathSync(p); } catch { return p; }
}

export function sameRepo(a, b) {
  const x = repoKey(a);
  return x !== '' && x === repoKey(b);
}
