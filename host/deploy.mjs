import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openAppend } from './nofollow.mjs';

export const HOST_LABEL = 'yolo.host';
export const REINSTALL_LABEL = 'yolo.reinstall';
export const OLD_HOST_LABEL = 'com.savinay.yolo-host';
export const OLD_REINSTALL_LABEL = 'com.savinay.yolo-reinstall';
export const OLD_LABELS = [OLD_HOST_LABEL, OLD_REINSTALL_LABEL];

export function plistString(text, key) {
  const v = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(text)?.[1];
  if (!v) return null;
  const ent = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return v.replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => ent[k]);
}
export function installedRoot(home = os.homedir()) {
  let text;
  try { text = fs.readFileSync(path.join(home, 'Library', 'LaunchAgents', `${HOST_LABEL}.plist`), 'utf8'); } catch { return null; }
  const m = /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(text);
  if (!m) return null;
  return m[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/\/+$/, '') || null;
}
export function deviceFromPlist(text) {
  return plistString(text, 'DEVICE');
}
const INSTALL_TIMEOUT_S = 1800;
const NOTE_MAX = 2000;

export function deployFor(touched = []) {
  return { install: touched.includes('Shell'), restart: touched.includes('host') };
}

export function reinstallDevice(labels = [REINSTALL_LABEL, OLD_REINSTALL_LABEL]) {
  for (const label of labels) {
    const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
    try {
      const v = deviceFromPlist(fs.readFileSync(plist, 'utf8'));
      if (v) return v;
    } catch {}
  }
  return null;
}

export function installPhone({ repoDir, log, script = path.join(repoDir, 'host', 'install.sh'), timeout = INSTALL_TIMEOUT_S * 1000 }) {
  const env = { ...process.env };
  if (!env.DEVICE) { const d = reinstallDevice(); if (d) env.DEVICE = d; }
  return new Promise((resolve) => {
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(log), { recursive: true });
      fd = openAppend(log);
      fs.writeSync(fd, `\n--- ${new Date().toISOString()} ${script}\n`);
    } catch {}
    let out = '';
    let settled = false;
    let timer = null;
    const done = (ok, note) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (fd !== null) { try { fs.closeSync(fd); } catch {} fd = null; }
      resolve({ ok, note: ok ? null : note.slice(-NOTE_MAX) });
    };
    let child;
    try {
      child = spawn(script, [], { cwd: repoDir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return done(false, `spawn ${script}: ${e.message}`);
    }
    const take = (c) => { out += c; if (fd !== null) { try { fs.writeSync(fd, c); } catch {} } };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => done(false, `spawn ${script}: ${e.message}`));
    timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      done(false, `install ran past ${Math.round(timeout / 60000)} minutes\n${out.trim().split('\n').slice(-15).join('\n')}`);
    }, timeout);
    child.on('exit', (code, signal) => {
      if (code === 0) return done(true);
      done(false, `install exited ${code ?? signal}\n${out.trim().split('\n').slice(-15).join('\n')}`);
    });
  });
}

export function kickstartHost(labels = [HOST_LABEL, OLD_HOST_LABEL]) {
  const one = (label) => new Promise((resolve) => {
    execFile('launchctl', ['kickstart', '-k', `gui/${os.userInfo().uid}/${label}`], (e, stdout, stderr) => {
      resolve(e ? { ok: false, note: (stderr || e.message).trim() } : { ok: true, note: null });
    });
  });
  return labels.reduce((p, label) => p.then((r) => (r.ok ? r : one(label))), Promise.resolve({ ok: false, note: 'no label' }));
}
