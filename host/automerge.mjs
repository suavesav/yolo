import os from 'node:os';
import path from 'node:path';
import { readSetting, writeSetting } from './setting.mjs';

const FILE_CAP = 64 * 1024;
const APP_RE = /^[a-z0-9-]+$/;

export const automergePath = (home = os.homedir()) => process.env.YOLO_AUTOMERGE_FILE || path.join(home, '.config', 'yolo', 'automerge.json');

export function readAutoMerge({ home = os.homedir() } = {}) {
  try {
    const j = readSetting(automergePath(home), FILE_CAP);
    const { auto, apps } = j;
    if (typeof auto !== 'boolean' || !apps || typeof apps !== 'object' || Array.isArray(apps)) throw new Error('bad shape');
    const own = Object.entries(apps);
    if (!own.every(([dir, v]) => APP_RE.test(dir) && typeof v === 'boolean')) throw new Error('bad app');
    return { auto, apps: Object.fromEntries(own) };
  } catch {
    return { auto: false, apps: {} };
  }
}

export function writeAutoMerge(auto, { app = null, home = os.homedir() } = {}) {
  const bad = app === null ? typeof auto !== 'boolean' : !APP_RE.test(app) || (auto !== null && typeof auto !== 'boolean');
  if (bad) throw Object.assign(new Error('bad auto-merge value'), { code: 'value' });
  const cur = readAutoMerge({ home });
  if (app === null) cur.auto = auto;
  else if (auto === null) delete cur.apps[app];
  else cur.apps[app] = auto;
  writeSetting(automergePath(home), cur);
  return cur;
}

export function mayMerge({ auto, apps }, touched, stray = false) {
  if (stray) return auto && !Object.values(apps).includes(false);
  if (!touched.length) return auto;
  return touched.every((dir) => (Object.hasOwn(apps, dir) ? apps[dir] : auto));
}
