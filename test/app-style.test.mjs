import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APPS_DIR, governed, styleProblems, designTokens, scopedApps } from '../host/app-check.mjs';

const APPS = APPS_DIR;
const apps = scopedApps(APPS);
const { block: DESIGN_BLOCK, themed: THEMED, shared: SHARED } = designTokens();

const BLOCK = `${DESIGN_BLOCK}html,body{height:100%;margin:0;background:var(--bg)}\n`;
const REST = `/* a #fff in a comment, or a } in one, is not a color in use */
#add:active .x:not(.y){color:var(--ink);background:rgba(var(--a,1,2,3),.2);font-family:"Arial Black";white-space:nowrap;
  filter:url(#fade);border-color:transparent;fill:currentColor;outline:1px solid var(--on-accent)}
@media (orientation:landscape) and (max-height:520px){h1{font-size:17px}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
`;
const HEAD = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark">';

test('a stylesheet on the block passes, and each departure is named', () => {
  assert.ok(THEMED.includes('bg') && THEMED.includes('on-accent') && SHARED.includes('tap') && SHARED.includes('sr'));
  assert.equal(governed(BLOCK), true);
  assert.equal(governed(':root {\n  color-scheme: light dark;\n  --bg: #fff }'), true, 'however it is laid out');
  assert.equal(governed(':root{--bg:#000}'), false);
  assert.deepEqual(styleProblems(BLOCK + REST, HEAD), []);
  const loose = (BLOCK + REST).replace('html,body{height:100%;margin:0;background:var(--bg)}', 'html { background: var(--bg) }\nbody { margin: 0; background-color: var(--bg) }')
    .replace('@media (orientation:landscape) and (max-height:520px)', '@media (max-height: 520px) and (orientation: landscape)');
  assert.deepEqual(styleProblems(loose, HEAD), []);
  const has = (css, html, text) => assert.ok(styleProblems(css, html).some((p) => p.includes(text)), text);
  has(BLOCK + REST + '.a{color:#ff0000}', HEAD, 'color outside the token blocks: color:#ff0000');
  has(BLOCK + REST + '.a{box-shadow:0 0 0 2px rgba(0,0,0,.4)}', HEAD, 'color outside');
  has(BLOCK + REST + '.a{background:white}', HEAD, 'color outside');
  has(BLOCK + REST + '.a{color:red}', HEAD, 'color outside');
  has(BLOCK + REST + '.a{color:oklch(60% .2 30)}', HEAD, 'color outside');
  has(BLOCK + REST + '.a{--mine:#123456}', HEAD, 'color outside');
  has(BLOCK.replace('--tile2:#3a3a3d;', '') + REST, HEAD, 'dark block lacks --tile2');
  has(BLOCK.replace('--tap:44px;', '') + REST, HEAD, 'light block lacks --tap');
  has(BLOCK.replace('--shadow:none}}', '--shadow:none;--z:1}}') + REST, HEAD, '--z is set in dark only');
  has(BLOCK + REST.replace('orientation:landscape', 'min-width:700px'), HEAD, 'no landscape layout');
  has(BLOCK + REST.replace('prefers-reduced-motion:reduce', 'min-width:1px'), HEAD, 'no reduced-motion block');
  has(BLOCK.replace('background:var(--bg)', '') + REST, HEAD, 'html does not set');
  has(BLOCK.replace('html,body{', 'html{') + REST, HEAD, 'body does not set');
  has(BLOCK + REST, HEAD.replace('light dark', 'dark'), 'no color-scheme meta');
  has(BLOCK + REST, HEAD.replace(', viewport-fit=cover', ''), 'viewport meta');
  assert.deepEqual(styleProblems(BLOCK.replace('@media (prefers-color-scheme:dark)', '@media (x)') + REST, HEAD), ['no dark token block']);
});

for (const app of apps) {
  const file = path.join(APPS, app, 'style.css');
  if (!fs.existsSync(file)) continue;
  const css = fs.readFileSync(file, 'utf8');
  if (!governed(css)) continue;
  test(`${app}: the stylesheet keeps to the token block`, () => {
    const html = fs.readFileSync(path.join(APPS, app, 'index.html'), 'utf8');
    assert.deepEqual(styleProblems(css, html), []);
  });
}
