import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSetting, writeSetting } from './setting.mjs';

const WORDING = fileURLToPath(new URL('../Shell/Shell/consent.json', import.meta.url));
const FILE_CAP = 4096;

export const CONSENT_DUE = 'The risks are not accepted yet. Open Yolo on your phone, or run npm run setup on your Mac.';

export const consentPath = (home = os.homedir()) => path.join(home, '.config', 'yolo', 'consent.json');

export const consentWording = () => JSON.parse(fs.readFileSync(WORDING, 'utf8'));

export function readConsent({ home = os.homedir() } = {}) {
  try {
    const { version, by, at } = readSetting(consentPath(home), FILE_CAP);
    return version === consentWording().version ? { version, by, at } : null;
  } catch { return null; }
}

export const consented = (opts = {}) => readConsent(opts) !== null;

export function recordConsent({ version, by, home = os.homedir() }) {
  if (version !== consentWording().version) throw Object.assign(new Error('another version of the wording'), { code: 'version' });
  if (consented({ home })) return;
  writeSetting(consentPath(home), { version, by, at: new Date().toISOString() });
}

export function consentText({ title, items } = consentWording()) {
  return [title, ...items.map((i) => `${i.title}\n${i.text}`)].join('\n\n');
}

export async function askConsent({ ask, say = console.log, home = os.homedir() }) {
  const wording = consentWording();
  say(`${consentText(wording)}\n`);
  for (;;) {
    const answer = (await ask(`${wording.accept} (yes or no): `)).trim().toLowerCase();
    if (answer === 'no') return false;
    if (answer !== 'yes') continue;
    recordConsent({ version: wording.version, by: 'terminal', home });
    return true;
  }
}
