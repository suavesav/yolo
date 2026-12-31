import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCENT_LIGHT } from '../host/launcher/model.js';
import { composePrompt } from '../host/build.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const design = read('docs/DESIGN.md');

function props(body) {
  const out = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):([^;}]+)/g)) out[m[1]] = m[2].trim().toLowerCase();
  return out;
}

function blocks(css) {
  const light = /:root\{([^}]*)\}/.exec(css);
  const dark = /@media \(prefers-color-scheme: ?dark\)\{:root\{([^}]*)\}\}/.exec(css);
  assert.ok(light && dark, 'both blocks');
  return { light: props(light[1]), dark: props(dark[1]) };
}

const fence = /```css\n([\s\S]*?)```/.exec(design);

test('DESIGN.md has one css block with a light and a dark palette', () => {
  assert.ok(fence, 'a css fence');
  assert.equal(design.match(/```css/g).length, 1);
  const t = blocks(fence[1]);
  for (const name of ['bg', 'tile', 'tile2', 'ink', 'dim', 'line', 'ok', 'bad', 'accent']) {
    assert.ok(t.light[name], `light --${name}`);
    assert.ok(t.dark[name], `dark --${name}`);
  }
  assert.match(fence[1], /^:root\{color-scheme:light dark;/);
});

test('the palette an app copies is the launcher palette', () => {
  const app = blocks(fence[1]);
  const launcher = blocks(read('host/launcher/launcher.css'));
  for (const mode of ['light', 'dark']) {
    for (const name of ['bg', 'tile', 'tile2', 'ink', 'dim', 'ok', 'bad']) {
      assert.equal(app[mode][name], launcher[mode][name], `${mode} --${name}`);
    }
  }
});

test('the accent table is the launcher accent map, and the block shows one of its pairs', () => {
  const rows = [...design.matchAll(/^\| `(#[0-9a-f]{6})` \| `(#[0-9a-f]{6})` \|$/gm)].map((m) => [m[1], m[2]]);
  assert.deepEqual(Object.fromEntries(rows), ACCENT_LIGHT);
  const app = blocks(fence[1]);
  assert.equal(ACCENT_LIGHT[app.dark.accent], app.light.accent);
  for (const hex of [...Object.values(ACCENT_LIGHT), app.light.dim, app.light.ok, app.light.bad]) {
    assert.ok(contrast(hex, app.light.bg) >= 4.5, `${hex} on the light ground`);
  }
  for (const hex of [...Object.keys(ACCENT_LIGHT), app.dark.dim, app.dark.ok, app.dark.bad]) {
    assert.ok(contrast(hex, app.dark.tile) >= 4.5, `${hex} on a dark tile`);
  }
});

function contrast(a, b) {
  const lum = (h) => {
    const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

test('the build prompt sends the agent to DESIGN.md, and the file keeps its own rules', () => {
  const p = composePrompt({ id: 'x-0000', branch: 'build/x', request: 'r' }, { repoDir: root });
  assert.match(p, /DESIGN\.md/);
  assert.ok(p.includes(`color is one of ${Object.keys(ACCENT_LIGHT).join(', ')},`), 'the prompt lists the same accents');
  assert.match(design, /viewport-fit=cover/);
  assert.ok(!design.includes('—'), 'no em dash');
  const lines = design.split('\n').length;
  assert.ok(lines <= 160, `${lines} lines; the file is meant to stay short`);
  for (const h of ['Tokens', 'Principles', 'Before finishing']) assert.ok(design.includes(`\n## ${h}\n`), `a ${h} section`);
  assert.match(design, /in portrait and in\s+landscape/);
  assert.match(design, /`touchstart` listener/);
  assert.match(p, /in portrait and in landscape/);
  assert.match(design, /`html` and `body` both\s+set `background: var\(--bg\)`/);
});
