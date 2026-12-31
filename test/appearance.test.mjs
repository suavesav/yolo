import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCENT_LIGHT, accentLight } from '../host/launcher/model.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function onWhite(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

test('each manifest color has a light twin at 4.5:1 or more against white', () => {
  const prompt = read('docs/BUILD-BRIEF.md');
  for (const [dark, light] of Object.entries(ACCENT_LIGHT)) {
    assert.ok(prompt.includes(dark), `${dark} is a color the build prompt offers`);
    assert.ok(onWhite(light) >= 4.5, `${light} on white is ${onWhite(light).toFixed(2)}`);
    assert.equal(accentLight(dark.toUpperCase()), light);
  }
  assert.equal(Object.keys(ACCENT_LIGHT).length, 5);
  assert.equal(accentLight('#123456'), '#123456');
  assert.equal(accentLight(''), '');
});

test('the launcher and the opening page carry both palettes', () => {
  const css = read('host/launcher/launcher.css');
  assert.match(css, /^:root\{color-scheme:light dark;/m);
  assert.match(css, /^@media \(prefers-color-scheme:dark\)\{:root\{/m);
  const rest = css.split('\n').filter((l) => !/^(:root|@media \(prefers-color-scheme:dark\)\{:root)/.test(l)).join('\n');
  const literals = (rest.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) || []).filter((h) => h !== '#000');
  assert.deepEqual(literals, [], 'only the mask black is literal');
  for (const page of ['host/launcher/index.html', 'Shell/Shell/firstrun.html']) {
    assert.ok(read(page).includes('<meta name="color-scheme" content="light dark">'), page);
  }
  assert.match(read('Shell/Shell/firstrun.html'), /@media \(prefers-color-scheme: ?dark\)/);
});

test('the shell holds the appearance and only the launcher sets it', () => {
  const bridge = read('Shell/Shell/bridges/ShellBridge.swift');
  assert.ok(bridge.includes('r["shell.getAppearance"]') && bridge.includes('r["shell.setAppearance"]'));
  assert.match(read('Shell/Shell/BridgeDispatcher.swift'), /method == "shell\.setAppearance", !launcher/);
  const bridges = read('docs/BRIDGES.md');
  assert.ok(bridges.includes('| `shell.getAppearance` |') && bridges.includes('| `shell.setAppearance` |'));
  const css = read('host/launcher/launcher.css');
  const bg = (re) => re.exec(css)[1].toLowerCase();
  const light = bg(/^:root\{[^}]*?--bg:(#[0-9a-f]{6})/m);
  const dark = bg(/^@media \(prefers-color-scheme:dark\)\{:root\{[^}]*?--bg:(#[0-9a-f]{6})/m);
  const swift = [...read('Shell/Shell/Appearance.swift')
    .matchAll(/red: 0x(..) \/ 255\.0, green: 0x(..) \/ 255\.0, blue: 0x(..) \/ 255\.0/g)]
    .map((m) => `#${m[1]}${m[2]}${m[3]}`.toLowerCase());
  assert.deepEqual(swift, [dark, light]);
  const js = read('host/launcher/launcher.js');
  for (const call of ["native('shell.getAppearance')", "native('shell.setAppearance'"]) assert.ok(js.includes(call), call);
});

test("the shell's tile, ink and on are the launcher's, in both modes", () => {
  const css = read('host/launcher/launcher.css');
  const token = (block, name) => {
    const m = new RegExp(`${block}[^}]*?--${name}:(#[0-9a-f]{3,6})`, 'm').exec(css);
    const hex = m[1].toLowerCase();
    return hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex;
  };
  const swift = read('Shell/Shell/Appearance.swift');
  for (const name of ['tile', 'ink', 'on']) {
    const m = new RegExp(`static let ${name} = pair\\(0x([0-9a-f]{6}), 0x([0-9a-f]{6})\\)`).exec(swift);
    assert.ok(m, `Appearance.${name}`);
    assert.equal(`#${m[1]}`, token('^:root\\{', name), `${name} light`);
    assert.equal(`#${m[2]}`, token('^@media \\(prefers-color-scheme:dark\\)\\{:root\\{', name), `${name} dark`);
  }
});
