import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkApps, checkApp, RULES, SKIP_TOP } from '../host/app-lint.mjs';
import { APP_PRIVATE } from '../host/serve.mjs';
import { APPS_DIR, scopedApps } from '../host/app-check.mjs';

test('every app in the repo passes the scan', () => {
  const apps = scopedApps(APPS_DIR);
  const found = checkApps(APPS_DIR).filter((f) => apps.includes(f.app));
  assert.deepEqual(found, [], found.map((f) => `apps/${f.app}/${f.file}:${f.line} ${f.rule}: ${f.text}`).join('\n'));
});

function app(files, { name = 'demo', hosts, bridges } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-lint-'));
  const appDir = path.join(dir, name);
  fs.mkdirSync(appDir);
  fs.writeFileSync(path.join(appDir, 'manifest.json'), JSON.stringify({ name, ...(hosts ? { hosts } : {}), ...(bridges !== undefined ? { bridges } : {}) }));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(appDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(appDir, rel), text);
  }
  return { dir, appDir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function rulesOf(text, { file = 'main.js', ...opts } = {}) {
  const a = app({ [file]: text }, opts);
  try {
    const found = checkApp(a.appDir);
    return text.split('\n').map((_, i) => found.filter((f) => f.line === i + 1).map((f) => f.rule));
  } finally { a.done(); }
}

test('remote-load: a loadable resource from an unlisted host; links out and listed hosts pass', () => {
  const html = [
    '<script src="https://cdn.example.com/x.js"></script>',
    '<link rel="stylesheet" href="//fonts.example.com/f.css">',
    '<img src="http://img.example.com/a.png">',
    '<iframe src="https://site.example.org"></iframe>',
    '<a href="https://site.example.org/about">About</a>',
    '<script src="app.js"></script>',
    '<iframe src="https://ok.example.net/"></iframe>',
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    '<style>@import url("https://fonts.example.com/f.css"); body{background:url(https://img.example.com/b.png)}</style>',
    '<style>.x{background:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E")}</style>',
    '<iframe src="https://site.example.org"></iframe><!-- app-lint: allow remote-load the request is to show this site -->',
  ].join('\n');
  assert.deepEqual(rulesOf(html, { file: 'index.html', hosts: ['ok.example.net'] }), [
    ['remote-load'], ['remote-load'], ['remote-load'], ['remote-load'], [], [], [], [], ['remote-load'], [], [],
  ]);
  const js = [
    "import { x } from 'https://cdn.example.com/m.js';",
    "const m = await import('https://cdn.example.com/m.js');",
    "img.src = 'https://img.example.com/a.png';",
    "el.setAttribute('src', '//img.example.com/a.png');",
    "import { y } from './y.js';",
    "const NS = 'http://www.w3.org/2000/svg';",
    "a.href = 'https://example.com/';",
  ].join('\n');
  assert.deepEqual(rulesOf(js), [['remote-load'], ['remote-load'], ['remote-load'], ['remote-load'], [], [], []]);
  assert.deepEqual(rulesOf('@import "https://fonts.example.com/f.css";\nbody{background:url(img/a.png)}', { file: 'style.css' }), [['remote-load'], []]);
});

test('eval: eval in any spelling, Function with or without new, and a string to a timer', () => {
  const js = [
    "eval('1 + 1');",
    "const f = new Function('a', 'return a');",
    "setTimeout('tick()', 10);",
    'setInterval(`tick()`, 10);',
    "const g = Function('return 1');",
    "window.eval('1');",
    "globalThis.eval('1');",
    "(0, eval)('1');",
    "self['eval']('1');",
    'const e = window.eval; e(code);',
    'setTimeout(tick, 10);',
    'setTimeout(() => tick(), 10);',
    'const evaluate = (x) => x; evaluate(1);',
    'this.eval(1);',
    'makeFunction(1); x.Function(2);',
  ].join('\n');
  assert.deepEqual(rulesOf(js), [['eval'], ['eval'], ['eval'], ['eval'], ['eval'], ['eval'], ['eval'], ['eval'], ['eval'], ['eval'], [], [], [], [], []]);
});

test('remote-fetch: an unlisted host or the yolo host\'s /api', () => {
  const js = [
    "fetch('https://api.example.com/v1');",
    "fetch('/api/builds');",
    "fetch('../../api/history');",
    "new WebSocket('wss://live.example.com/s');",
    "new EventSource('https://events.example.com/');",
    "xhr.open('GET', 'https://api.example.com/v1');",
    "fetch('https://ok.example.net/data.json');",
    "fetch('data.json');",
    'fetch(url);',
    "fetch(`https://${host}/x`);",
    "navigator.sendBeacon('https://log.example.com/b', data);",
    "const base = '/api/';",
    'const u = `${origin}/api/builds`;',
    "const p = ['', 'api', 'x'].join('/');",
    "fetch('https://ok.example.net/api/v1');",
    "const text = 'see the apiary';",
  ].join('\n');
  assert.deepEqual(rulesOf(js, { hosts: ['ok.example.net'] }), [
    ['remote-fetch'], ['remote-fetch'], ['remote-fetch'], ['remote-fetch'], ['remote-fetch'], ['remote-fetch'], [], [], [], ['remote-fetch'],
    ['remote-fetch'], ['remote-fetch'], ['remote-fetch'], [], [], [],
  ]);
  const html = [
    '<form action="https://forms.example.com/post" method="post">',
    '<form action="/api/build" method="post">',
    '<form action="save" method="post">',
    '<a href="/api/history">History</a>',
  ].join('\n');
  assert.deepEqual(rulesOf(html, { file: 'index.html' }), [['remote-fetch'], ['remote-fetch'], [], ['remote-fetch']]);
});

test('svg files are scanned: a remote image or use, and script in them', () => {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">',
    '<image href="https://img.example.com/a.png"/>',
    '<use xlink:href="//sprites.example.com/s.svg#i"/>',
    '<script>eval(location.hash)</script>',
    '<use href="#local"/>',
    '</svg>',
  ].join('\n');
  assert.deepEqual(rulesOf(svg, { file: 'icon.svg' }), [[], ['remote-load'], ['remote-load'], ['inline-script', 'eval'], [], []]);
});

test('an allow names its rule and gives a reason, else it does not count', () => {
  const js = [
    'el.innerHTML = html; // app-lint: allow html-sink built from escaped parts',
    'el.innerHTML = html; // app-lint: allow html-sink',
    'el.innerHTML = html; // app-lint: allow eval because',
    "fetch('/api/x'); // app-lint: allow html-sink wrong rule",
  ].join('\n');
  assert.deepEqual(rulesOf(js), [[], ['html-sink'], ['html-sink'], ['remote-fetch']]);
  assert.deepEqual(rulesOf('<iframe src="https://x.example.org"></iframe><!-- app-lint: allow remote-load -->', { file: 'index.html' }), [['remote-load']]);
});

test('html-sink: markup from anything but a plain literal', () => {
  const js = [
    'el.innerHTML = name;',
    'el.innerHTML = `<b>${name}</b>`;',
    "el.innerHTML = '<b>' + name + '</b>';",
    'el.outerHTML = x;',
    "el.insertAdjacentHTML('beforeend', row);",
    'document.write(text);',
    "el.innerHTML += '<i></i>' + x;",
    "el.innerHTML = '<div class=\"name\"></div>';",
    "el.innerHTML = '';",
    'el.innerHTML = `<p></p>`;',
    "el.insertAdjacentHTML('beforeend', '<hr>');",
    'if (el.innerHTML === x) {}',
    'el.textContent = name;',
    'el.innerHTML = html; // app-lint: allow html-sink html is built from escaped parts',
  ].join('\n');
  assert.deepEqual(rulesOf(js), [
    ['html-sink'], ['html-sink'], ['html-sink'], ['html-sink'], ['html-sink'], ['html-sink'], ['html-sink'], [], [], [], [], [], [], [],
  ]);
});

test('store-name: the first segment is the app\'s folder; store.list names a prefix', () => {
  const js = [
    "const LOG = 'demo/log.jsonl';",
    "const OTHER = 'strength/log.jsonl';",
    "native('store.read', { name: 'demo/a.json' });",
    "native('store.write', { name: 'other/a.json', text: '' });",
    'native(\'store.append\', { name: LOG, text });',
    'native(\'store.read\', { name: OTHER });',
    "native('store.list', { prefix: 'demo/' });",
    "native('store.list');",
    "native('store.list', { prefix: '' });",
    "env.native('store.read', { name: `demo/${day}.json` });",
    "native('store.read', { name: `${app}/x` });",
    'native(\'store.read\', { name: someName });',
    "native('store.read', { name: 'log.json' });",
  ].join('\n');
  assert.deepEqual(rulesOf(js, { bridges: ['store'] }), [
    [], [], [], ['store-name'], [], ['store-name'], [], ['store-name'], ['store-name'], [], [], [], ['store-name'],
  ]);
});

test('inline-script and inline-handler: what the page policy blocks', () => {
  const html = [
    '<script>start()</script>',
    '<script src="app.js"></script>',
    '<SCRIPT type="module">',
    '<script type="application/json">{"a":1}</script>',
    '<script type="importmap">{}</script>',
    '<button onclick="go()">Go</button>',
    '<body onload=\'init()\'>',
    '<a href="javascript:void(0)">x</a>',
    '<p>one two</p>',
    '<script>x()</script> <!-- app-lint: allow inline-script legacy -->',
  ].join('\n');
  assert.deepEqual(rulesOf(html, { file: 'index.html' }), [
    ['inline-script'], [], ['inline-script'], [], [], ['inline-handler'], ['inline-handler'], ['inline-handler'], [], ['inline-script'],
  ]);
  const js = [
    "el.setAttribute('onclick', 'go()');",
    "el.onclick = () => go();",
    "const s = '<script>';",
    "location.href = 'javascript:alert(1)';",
  ].join('\n');
  assert.deepEqual(rulesOf(js), [['inline-handler'], [], [], ['inline-handler']]);
  assert.deepEqual(rulesOf('<svg><script>x()</script></svg>', { file: 'icon.svg' }), [['inline-script']]);
  const tags = [
    '<script',
    '  src="ok.js"></script>',
    '<script data-src="x.js">evil()</script>',
    '<script type="text/template"><p>row</p></script>',
    "<script type='text/javascript'>go()</script>",
    '<script type=module>go()</script>',
    '<script',
    '  defer>go()</script>',
  ].join('\n');
  assert.deepEqual(rulesOf(tags, { file: 'index.html' }), [[], [], ['inline-script'], [], ['inline-script'], ['inline-script'], ['inline-script'], []]);
});

test('service-worker', () => {
  assert.deepEqual(rulesOf("navigator.serviceWorker.register('sw.js');\nnavigator.serviceWorker.getRegistrations();"), [['service-worker'], []]);
});

test('undeclared-bridge: a granted area called without a manifest entry; free areas need none; an allow does not excuse', () => {
  const js = [
    "native('photos.list');",
    "native('haptics.impact', { style: 'light' });",
    "env.native(`pitch.start`);",
    'native("store.read", { name: \'demo/a\' });',
    "native('prefs.get', { key: 'a' }); native('device.info');",
    "native('speech.start'); // app-lint: allow undeclared-bridge the app needs it",
  ].join('\n');
  assert.deepEqual(rulesOf(js), [['undeclared-bridge'], [], ['undeclared-bridge'], ['undeclared-bridge'], [], ['undeclared-bridge']]);
  assert.deepEqual(rulesOf(js, { bridges: ['photos', 'pitch', 'store', 'speech'] }), [[], [], [], [], [], []]);
  assert.deepEqual(rulesOf(js, { bridges: ['photos', 'haptics'] }), [[], [], ['undeclared-bridge'], ['undeclared-bridge'], [], ['undeclared-bridge']]);
});

test('bad-grant: a bridges entry that is not a known area, or bridges not an array; an allow does not excuse', () => {
  const found = (bridges) => {
    const a = app({ 'main.js': "native('shell.status'); // app-lint: allow bad-grant not a thing" }, { bridges });
    try { return checkApp(a.appDir).map((f) => `${f.file}:${f.rule}`); } finally { a.done(); }
  };
  assert.deepEqual(found(['shell', 'device', 'prefs', 'haptics']), []);
  assert.deepEqual(found(['shell', 'camera']), ['manifest.json:bad-grant']);
  assert.deepEqual(found(['shell', 7, null]), ['manifest.json:bad-grant', 'manifest.json:bad-grant']);
  assert.deepEqual(found('shell'), ['manifest.json:bad-grant', 'main.js:undeclared-bridge']);
  assert.deepEqual(found({}), ['manifest.json:bad-grant', 'main.js:undeclared-bridge']);
});

test('not-scanned: a file too big or unreadable is a finding, an allow in it does not excuse, and the rest is still scanned', () => {
  const a = app({ 'a.js': 'eval(1);', 'big.js': `// app-lint: allow not-scanned it is data\n${' '.repeat(2 * 1024 * 1024)}eval(1);`, 'locked.css': 'a{}' });
  try {
    fs.chmodSync(path.join(a.appDir, 'locked.css'), 0);
    assert.deepEqual(checkApp(a.appDir).map((f) => [f.file, f.rule, f.text]), [
      ['a.js', 'eval', 'eval(1);'],
      ['big.js', 'not-scanned', 'over 2 MB, too big to scan'],
      ['locked.css', 'not-scanned', 'could not be read (EACCES)'],
    ]);
  } finally { a.done(); }
});

test('the scan covers what the host serves: top-level test/ and changelog/ only are skipped; findings carry app, file, line and text', () => {
  assert.deepEqual(SKIP_TOP, APP_PRIVATE, 'the folders the host does not serve');
  const a = app({
    'test/x.test.mjs': 'eval(1);',
    'changelog/2026-01-01-x.js': 'eval(1);',
    'Test/upper.js': 'eval(1);',
    '.hidden/x.js': 'eval(1);',
    'node_modules/m/index.js': 'eval(1);',
    'lib/test/served.js': 'eval(1);',
    'notes.txt': 'eval(1);',
    'lib/deep.mjs': '\n  eval(code);',
  });
  try {
    fs.symlinkSync(path.join(a.appDir, 'lib'), path.join(a.appDir, 'linked'));
    assert.deepEqual(checkApps(a.dir), [
      { app: 'demo', file: 'lib/deep.mjs', line: 2, rule: 'eval', text: 'eval(code);' },
      { app: 'demo', file: 'lib/test/served.js', line: 1, rule: 'eval', text: 'eval(1);' },
      { app: 'demo', file: 'node_modules/m/index.js', line: 1, rule: 'eval', text: 'eval(1);' },
    ]);
  } finally { a.done(); }
  assert.deepEqual(checkApps(path.join(os.tmpdir(), 'no-such-apps-dir')), []);
  assert.deepEqual(RULES, ['remote-load', 'eval', 'remote-fetch', 'html-sink', 'store-name', 'service-worker', 'undeclared-bridge', 'bad-grant', 'inline-script', 'inline-handler', 'not-scanned']);
});
