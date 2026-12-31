import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../host/serve.mjs';
import { pagePolicy, launcherPolicy } from '../host/launcher/model.js';

let server, base, tmp;

const DATA_RE = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/;
const pageData = (t) => {
  const m = DATA_RE.exec(t);
  assert.ok(m, 'data block');
  return { raw: m[1], data: JSON.parse(m[1]) };
};

const identity = () => ({ tokenPath: path.join(tmp, 'host-token'), tailnet: { owner: async () => 'me@example.com', login: async () => null } });

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-host-'));
  const apps = path.join(tmp, 'apps');
  fs.mkdirSync(path.join(apps, 'x'), { recursive: true });
  fs.mkdirSync(path.join(apps, 'plain'));
  fs.writeFileSync(path.join(apps, 'x', 'manifest.json'), JSON.stringify({ name: 'X <b>app</b>', icon: '*', description: 'd', bridges: ['store', 'photos', 'bogus'], hosts: ['Picsum.photos', 'not a host'] }));
  fs.writeFileSync(path.join(apps, 'x', 'index.html'), '<h1>x app</h1>');
  fs.writeFileSync(path.join(apps, 'x', 'a.js'), 'export {}');
  fs.writeFileSync(path.join(apps, 'plain', 'index.html'), 'plain');
  fs.writeFileSync(path.join(apps, 'x', '.env'), 'k=v');
  fs.writeFileSync(path.join(apps, 'x', 'm.wasm'), '\0asm');
  fs.mkdirSync(path.join(apps, 'x', 'test'));
  fs.writeFileSync(path.join(apps, 'x', 'test', 'x.test.mjs'), 'export {}');
  fs.mkdirSync(path.join(apps, 'x', 'changelog'));
  fs.writeFileSync(path.join(apps, 'x', 'changelog', '2026-01-01-x.md'), '# x');
  fs.mkdirSync(path.join(apps, 'drawn'));
  fs.writeFileSync(path.join(apps, 'drawn', 'manifest.json'), JSON.stringify({ name: 'Drawn', icon: 'icon.svg', color: '#6fb7ff' }));
  fs.writeFileSync(path.join(apps, 'drawn', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 3l18 18"/></svg>');
  fs.writeFileSync(path.join(apps, 'drawn', 'index.html'), 'drawn');
  fs.mkdirSync(path.join(apps, 'evil'));
  fs.writeFileSync(path.join(apps, 'evil', 'manifest.json'), JSON.stringify({ name: 'Evil', icon: 'icon.svg', color: 'red', description: 'has {{DATA}} and {{CSS}} in it' }));
  fs.writeFileSync(path.join(apps, 'evil', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  fs.writeFileSync(path.join(apps, 'evil', 'index.html'), 'evil');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');
  fs.mkdirSync(path.join(tmp, 'cfg'));
  fs.writeFileSync(path.join(tmp, 'cfg', 'host-token'), 'secret');
  fs.writeFileSync(path.join(tmp, 'cfg', 'manifest.json'), JSON.stringify({ name: 'Linked' }));
  fs.symlinkSync(path.join(tmp, 'cfg'), path.join(apps, 'linked'));
  fs.symlinkSync(path.join(tmp, 'cfg'), path.join(apps, 'x', 'sub'));
  server = createServer({ appsDir: apps, soloUrl: 'https://solo.test/</script><!--', ...identity() });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const get = (p) => fetch(base + p, { redirect: 'manual' });

const rawGet = (port, p, headers) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, headers, setHost: false }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});

test('an empty solo origin bakes null and turns the links off', async () => {
  const s = createServer({ appsDir: path.join(tmp, 'apps'), soloUrl: '', ...identity() });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  try {
    const t = await (await fetch(`http://127.0.0.1:${s.address().port}/`)).text();
    assert.equal(pageData(t).data.solo, null);
  } finally { s.close(); }
});

test('launcher bakes the apps in as JSON with closing tags escaped', async () => {
  const r = await get('/');
  assert.equal(r.status, 200);
  const t = await r.text();
  const { raw, data } = pageData(t);
  assert.ok(!raw.includes('<'), 'no angle bracket inside the data block');
  assert.deepEqual(Object.keys(data), ['apps', 'solo', 'agent', 'agents', 'models', 'version', 'shellNeeds']);
  const apps = data.apps;
  assert.deepEqual(apps.map((a) => a.dir), ['drawn', 'evil', 'plain', 'x']);
  assert.equal(apps[3].name, 'X <b>app</b>');
  assert.match(apps[0].iconSvg, /^<svg[\s\S]*<\/svg>$/);
  assert.equal(apps[0].color, '#6fb7ff');
  assert.equal(apps[1].iconSvg, '', 'script in an icon is dropped');
  assert.equal(apps[1].color, '', 'a bad color is dropped');
  assert.equal(apps[1].description, 'has {{DATA}} and {{CSS}} in it', 'placeholders in app text are left alone');
  assert.equal(t.split(' id="data"').length, 2);
  assert.ok(!('iconSvg' in apps[3]));
  assert.equal(data.solo, 'https://solo.test/</script><!--');
  assert.equal(t.split('</script>').length, 4, 'three scripts close, none from the solo origin');
  assert.match(t, /viewport-fit=cover/);
  assert.match(t, /apple-mobile-web-app-capable/);
  for (const s of ['id="grid"', 'id="log"', 'id="composer"']) assert.ok(t.includes(s), s);
  const js = await (await get('/launcher/launcher.js')).text();
  for (const s of ['/api/history', 'shell.getServer', 'Describe your app', 'Describe your change']) assert.ok(js.includes(s), s);
  assert.ok(!t.includes('—'));
});

test('the launcher page runs no inline script', async () => {
  const t = await (await get('/')).text();
  const tags = [...t.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1].trim());
  assert.deepEqual(tags, ['type="application/json" id="data"', 'src="launcher/model.js"', 'src="launcher/launcher.js"']);
  assert.ok(!/<script\b[^>]*\bsrc=[^>]*>[^<]+<\/script>/i.test(t), 'a script with src has no body');
  assert.ok(!/\son[a-z]+\s*=/i.test(t.replace(DATA_RE, '')), 'no inline handler');
  assert.ok(!/javascript:/i.test(t.replace(DATA_RE, '')), 'no javascript: url');
});

test('the launcher\'s script files are served as the page loads them', async () => {
  const src = (f) => fs.readFileSync(new URL(`../host/launcher/${f}`, import.meta.url), 'utf8');
  const model = await get('/launcher/model.js');
  assert.equal(model.status, 200);
  assert.equal(model.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(model.headers.get('x-content-type-options'), 'nosniff');
  const m = await model.text();
  assert.equal(m, src('model.js').replace(/^export /gm, ''));
  assert.ok(!/^export /m.test(m), 'model served without export');
  assert.match(m, /^const launcherPolicy = /m);
  const js = await get('/launcher/launcher.js');
  assert.equal(js.status, 200);
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(await js.text(), src('launcher.js'));
  assert.equal((await fetch(base + '/launcher/model.js', { method: 'HEAD' })).status, 200);
  for (const p of ['/launcher/launcher.css', '/launcher/index.html', '/launcher/', '/launcher/x.js', '/launcher/constructor.js', '/launcher/model.js/', '/launcher/MODEL.js']) {
    assert.equal((await get(p)).status, 404, p);
  }
  assert.equal((await fetch(base + '/launcher/model.js', { method: 'POST' })).status, 405);
});

test('/api/apps shape', async () => {
  const j = await (await get('/api/apps')).json();
  assert.deepEqual(j, [
    { dir: 'drawn', name: 'Drawn', icon: 'icon.svg', color: '#6fb7ff', description: '', bridges: [], hosts: [] },
    { dir: 'evil', name: 'Evil', icon: 'icon.svg', color: '', description: 'has {{DATA}} and {{CSS}} in it', bridges: [], hosts: [] },
    { dir: 'plain', name: 'plain', icon: '', color: '', description: '', bridges: [], hosts: [] },
    { dir: 'x', name: 'X <b>app</b>', icon: '*', color: '', description: 'd', bridges: ['photos', 'store'], hosts: ['picsum.photos'] },
  ]);
});

test('static files and no-store', async () => {
  const r = await get('/a/x/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(await r.text(), '<h1>x app</h1>');
  const js = await get('/a/x/a.js');
  assert.match(js.headers.get('content-type'), /text\/javascript/);
});

test('an app\'s files carry its policy, with its own manifest\'s hosts only', async () => {
  const x = pagePolicy(['picsum.photos']);
  for (const p of ['/a/x/', '/a/x/a.js']) assert.equal((await get(p)).headers.get('content-security-policy'), x, p);
  assert.equal((await get('/a/plain/')).headers.get('content-security-policy'), pagePolicy([]));
  assert.match(x, /connect-src 'self' https:\/\/picsum\.photos:\* http:\/\/picsum\.photos:\*/);
  assert.equal((await get('/')).headers.get('content-security-policy'), launcherPolicy);
  for (const p of ['/launcher/model.js', '/launcher/launcher.js']) assert.equal((await get(p)).headers.get('content-security-policy'), null, p);
});

test('traversal is refused', async () => {
  for (const p of ['/a/x/../../secret.txt', '/a/x/%2e%2e/%2e%2e/secret.txt', '/a/x/%2e%2e/', '/a/x/..%2f..%2fsecret.txt', '/a/x/%00']) {
    const r = await get(p);
    assert.ok([400, 403, 404].includes(r.status), `${p} -> ${r.status}`);
    assert.ok(!(await r.text()).includes('secret'));
  }
  const raw = await new Promise((resolve) => {
    import('node:net').then(({ default: net }) => {
      const s = net.connect(server.address().port, '127.0.0.1', () => s.write(`GET /a/x/../../secret.txt HTTP/1.0\r\nHost: 127.0.0.1:${server.address().port}\r\n\r\n`));
      let d = ''; s.on('data', (c) => (d += c)); s.on('end', () => resolve(d));
    });
  });
  assert.ok(!raw.includes('secret\n') && !/\r\n\r\nsecret$/.test(raw));
});

test('bad dir names and unknown routes 404', async () => {
  assert.equal((await get('/a/Bad_Name/')).status, 404);
  assert.equal((await get('/a/x/nope.js')).status, 404);
  assert.equal((await get('/nope')).status, 404);
});

test('an app\'s test and changelog folders are 404, nested folders of those names are served', async () => {
  assert.equal((await get('/a/x/test/x.test.mjs')).status, 404);
  assert.equal((await get('/a/x/changelog/2026-01-01-x.md')).status, 404);
  assert.equal((await get('/a/x/test/')).status, 404);
  for (const p of ['/a/x//test/x.test.mjs', '/a/x/%2Ftest/x.test.mjs', '/a/x/TEST/x.test.mjs', '/a/x/Changelog/2026-01-01-x.md', '/a/x//changelog/2026-01-01-x.md', '/a/x/./test/x.test.mjs']) {
    assert.equal((await get(p)).status, 404, p);
  }
  fs.mkdirSync(path.join(tmp, 'apps', 'plain', 'lib', 'test'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'apps', 'plain', 'lib', 'test', 'k.js'), 'export {}');
  assert.equal((await get('/a/plain/lib/test/k.js')).status, 200);
  fs.rmSync(path.join(tmp, 'apps', 'plain', 'lib'), { recursive: true });
});

test('dotfiles are 404', async () => {
  assert.equal((await get('/a/x/.env')).status, 404);
  assert.equal((await get('/a/x/%2eenv')).status, 404);
  assert.equal((await get('/a/x/.git/config')).status, 404);
});

test('nosniff on every response and wasm MIME', async () => {
  for (const p of ['/', '/api/apps', '/a/x/', '/a/x/missing', '/a/x']) {
    assert.equal((await get(p)).headers.get('x-content-type-options'), 'nosniff', p);
  }
  assert.equal((await get('/a/x/m.wasm')).headers.get('content-type'), 'application/wasm');
});

test('/api/manifest lists app files and virtual entries with hashes of the served bytes', async () => {
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const r = await get('/api/manifest');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const m = await r.json();
  assert.ok(!Number.isNaN(Date.parse(m.generated)));
  const paths = m.files.map((f) => f.path);
  assert.deepEqual(paths, [...paths].sort());
  assert.deepEqual(paths, ['a/drawn/icon.svg', 'a/drawn/index.html', 'a/drawn/manifest.json', 'a/evil/icon.svg', 'a/evil/index.html', 'a/evil/manifest.json', 'a/plain/index.html', 'a/x/a.js', 'a/x/index.html', 'a/x/m.wasm', 'a/x/manifest.json', 'api/apps', 'index.html', 'launcher/launcher.js', 'launcher/model.js']);
  assert.ok(!paths.some((p) => p.startsWith('/') || p.includes('.env')));
  const by = Object.fromEntries(m.files.map((f) => [f.path, f]));
  for (const [p, url] of [['a/x/index.html', '/a/x/index.html'], ['a/x/m.wasm', '/a/x/m.wasm'], ['index.html', '/'], ['api/apps', '/api/apps'], ['launcher/launcher.js', '/launcher/launcher.js'], ['launcher/model.js', '/launcher/model.js']]) {
    const buf = Buffer.from(await (await get(url)).arrayBuffer());
    assert.equal(by[p].sha256, sha(buf), p);
    assert.equal(by[p].size, buf.length, p);
  }
});

test('a symlinked app folder or a symlinked folder inside an app is not served or listed', async () => {
  for (const p of ['/a/linked/host-token', '/a/linked/', '/a/x/sub/host-token']) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    assert.ok(!(await r.text()).includes('secret'), p);
  }
  assert.ok(!(await (await get('/api/apps')).json()).some((a) => a.dir === 'linked'));
  const paths = (await (await get('/api/manifest')).json()).files.map((f) => f.path);
  assert.ok(!paths.some((p) => p.startsWith('a/linked/') || p.startsWith('a/x/sub/')), paths.join());
  assert.ok(paths.includes('a/x/index.html'));
});

test('a symlinked manifest or icon is not read', async () => {
  const apps = path.join(tmp, 'apps2');
  fs.mkdirSync(path.join(apps, 'y'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'outside.json'), JSON.stringify({ name: 'Outside', icon: 'icon.svg' }));
  fs.writeFileSync(path.join(tmp, 'outside.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1"/></svg>');
  fs.symlinkSync(path.join(tmp, 'outside.json'), path.join(apps, 'y', 'manifest.json'));
  fs.mkdirSync(path.join(apps, 'z'));
  fs.writeFileSync(path.join(apps, 'z', 'manifest.json'), JSON.stringify({ name: 'Z', icon: 'icon.svg' }));
  fs.symlinkSync(path.join(tmp, 'outside.svg'), path.join(apps, 'z', 'icon.svg'));
  const s = createServer({ appsDir: apps, ...identity() });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  try {
    const b = `http://127.0.0.1:${s.address().port}`;
    assert.deepEqual((await (await fetch(b + '/api/apps')).json()).map((a) => a.name), ['y', 'Z']);
    const t = await (await fetch(b + '/')).text();
    const listed = pageData(t).data.apps;
    assert.equal(listed.find((a) => a.dir === 'z').iconSvg, '');
  } finally { s.close(); }
});

test('a Host header that is not this host answers 421', async () => {
  const port = server.address().port;
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`]) {
    assert.equal((await rawGet(port, '/api/apps', { Host: host })).status, 200, host);
  }
  for (const host of ['evil.example', `evil.example:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', `a@127.0.0.1:${port}`, `127.0.0.1:${port}/x`]) {
    const r = await rawGet(port, '/', { Host: host });
    assert.equal(r.status, 421, host);
    assert.equal(r.body, 'Misdirected request');
    assert.match(r.headers['content-type'], /^text\/plain/);
  }
  assert.equal((await rawGet(port, '/a/x/', { Host: `evil.example:${port}` })).status, 421);
});

test('the configured server and bound tailnet addresses are allowed hosts', async () => {
  const s = createServer({ appsDir: path.join(tmp, 'apps'), ...identity(), hosts: ['Mac.tail1234.ts.net:4790'], listeners: ['100.64.0.7', 'fd7a:115c:a1e0::7'] });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  try {
    for (const host of ['mac.tail1234.ts.net:4790', `100.64.0.7:${port}`, `[fd7a:115c:a1e0:0::7]:${port}`, `[::1]:${port}`]) {
      assert.equal((await rawGet(port, '/api/apps', { Host: host })).status, 200, host);
    }
    for (const host of ['mac.tail1234.ts.net', `mac.tail1234.ts.net:${port}`, '100.64.0.7:4790', `100.64.0.8:${port}`]) {
      assert.equal((await rawGet(port, '/api/apps', { Host: host })).status, 421, host);
    }
  } finally { s.close(); }
});

test('the launcher cannot be framed and runs only its own script files', async () => {
  const r = await get('/');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('content-security-policy'), launcherPolicy);
  assert.equal(launcherPolicy, "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  assert.doesNotMatch(launcherPolicy, /default-src|connect-src|img-src/);
});

test('the launcher draws svg icons as masks, never as markup', async () => {
  const t = await (await get('/')).text() + await (await get('/launcher/model.js')).text() + await (await get('/launcher/launcher.js')).text();
  assert.ok(!/innerHTML/.test(t));
  assert.match(t, /function iconMask\(svg\)/);
});
