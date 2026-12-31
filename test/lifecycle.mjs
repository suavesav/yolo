import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { drop, openBuilds, stopRun, transition } from '../host/build.mjs';

const dirs = [];
process.on('exit', () => {
  for (const dir of dirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
});

export function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function closeBuild(repo, { id, state }) {
  try {
    if (state === 'building') stopRun(repo, id, 'test over');
    await drop({ cwd: repo, id, by: 'laptop' });
  } catch {
    const left = openBuilds(repo).find((b) => b.id === id);
    if (left) transition(repo, left, { state: 'dropped' });
  }
}

export async function closeBuilds(repo, keep = []) {
  for (let pass = 0; pass < 20; pass++) {
    const left = openBuilds(repo).filter((b) => !keep.includes(b.id));
    if (!left.length) return;
    for (const b of left) await closeBuild(repo, b);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('builds keep opening after the test ended');
}

export function closeServers(servers) {
  for (const s of servers.splice(0)) { s.close(); s.closeAllConnections(); }
}
