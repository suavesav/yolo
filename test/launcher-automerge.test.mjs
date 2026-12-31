import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../host/launcher/${f}`, import.meta.url), 'utf8');

test('the rows: On and Off in Settings, Default as well on an app, hidden until the host answers', () => {
  const html = read('index.html');
  const b = (v, l) => `<button type="button" data-v="${v}">${l}</button>`;
  assert.ok(html.includes(`<div id="bmergerow" class="row" hidden><span>Auto-merge</span><div id="bmerge" class="seg mini">${b(1, 'On')}${b(0, 'Off')}</div></div>`));
  assert.ok(html.includes(`<div id="aomergerow" class="row" hidden><span>Auto-merge</span><div id="aomerge" class="seg mini">${b('', 'Default')}${b(1, 'On')}${b(0, 'Off')}</div></div>`));
});

test('the setting is the host\'s, read and written there and never in the phone\'s prefs', () => {
  const js = read('launcher.js');
  assert.match(js, /askHost\('\/api\/settings\/merge'\)/);
  assert.match(js, /post\('\/api\/settings\/merge', body\)/);
  assert.match(js, /setMerge\(\{ app: optsDir, auto: b\.dataset\.v \? b\.dataset\.v === '1' : null \}\)/);
  assert.match(js, /\$\('bmerge'\)\.children\) b\.onclick = \(\) => setMerge\(\{ auto: b\.dataset\.v === '1' \}\)/);
  assert.match(js, /const onOff = \(v\) => \(v === true \? '1' : v === false \? '0' : ''\);/);
  assert.equal(js.split('loadMerge();').length - 1, 3, 'at boot and as each sheet opens');
  assert.equal(js.split('turn === mergeAsk').length - 1, 2);
  assert.doesNotMatch(js, /prefSet\([^)]*merge/i);
  assert.match(js, /\$\('aomergerow'\)\.hidden = autoMerging\.auto === null \|\| !APPS\.some\(\(a\) => a\.dir === optsDir\)/);
});

function mergeSetting(answers) {
  const js = read('launcher.js');
  const cut = (from, to) => js.slice(js.indexOf(from), js.indexOf(to));
  const asked = [];
  const painted = [];
  const fetch = async (url) => { asked.push(url); return { json: () => answers.shift() }; };
  const load = new Function('fetch', 'painted', `const askHost = (path) => fetch('https://h' + path);
    let mergeAsk = 0; let autoMerging = { auto: null, apps: {} }; const paintMergeRows = () => painted.push(autoMerging.auto);
    ${cut('  const mergeState = ', '  const onOff = ')}
    return loadMerge;`)(fetch, painted);
  return { load, asked, painted };
}

test('the setting is asked for and shown; a late answer does not replace a newer one', async () => {
  const one = mergeSetting([{ ok: true, auto: true, apps: {} }]);
  await one.load();
  assert.deepEqual(one.asked, ['https://h/api/settings/merge']);
  assert.deepEqual(one.painted, [true]);
  let late;
  const two = mergeSetting([new Promise((r) => { late = r; }), { ok: true, auto: false, apps: {} }]);
  const first = two.load();
  await two.load();
  late({ ok: true, auto: true, apps: {} });
  await first;
  assert.deepEqual(two.painted, [false, false]);
});
