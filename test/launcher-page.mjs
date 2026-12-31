import fs from 'node:fs';

const LAUNCHER = new URL('../host/launcher/', import.meta.url);
const FIRST_RUN = new URL('../Shell/Shell/firstrun.html', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, LAUNCHER), 'utf8');

export function clock(start = new Date(2026, 0, 15, 12).getTime()) {
  let time = start;
  let seq = 0;
  const timers = new Map();
  const settle = () => new Promise((r) => setImmediate(r));
  async function run(ms, done = () => false) {
    const end = time + ms;
    for (;;) {
      await settle();
      const v = await done();
      if (v) return v;
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) break;
      const [id, t] = next;
      time = Math.max(time, t.at);
      if (t.every) t.at = time + t.every; else timers.delete(id);
      t.fn();
    }
    time = end;
    return null;
  }
  const c = {
    now: () => time,
    set(fn, ms = 0, every = 0) { timers.set(++seq, { fn, at: time + Math.max(0, ms || 0), every }); return seq; },
    clear: (id) => { timers.delete(id); },
    wait: (ms) => run(ms),
    async until(what, ms = 120000) {
      const v = await run(ms, what);
      if (!v) throw new Error(`did not happen: ${what}`);
      return v;
    },
  };
  c.Date = class extends Date {
    constructor(...a) { if (a.length) super(...a); else super(time); }
    static now() { return time; }
  };
  return c;
}

const VOID = new Set(['meta', 'input', 'img', 'br', 'link']);
const FLAGS = ['hidden', 'disabled', 'open'];

class Target {
  constructor() { this.heard = {}; }
  addEventListener(type, fn) { (this.heard[type] ||= []).push(fn); }
  dispatchEvent(ev) { for (const fn of this.heard[ev.type] || []) fn(ev); return !ev.defaultPrevented; }
}

const event = (type, more = {}) => ({ type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...more });

class Node extends Target {
  constructor(tag, page) {
    super();
    Object.assign(this, { tag, page, attrs: {}, kids: [], parentNode: null, text: '', value: '', offsetWidth: 0, offsetHeight: 0, clientHeight: 0, scrollHeight: 0, scrollTop: 0 });
    this.style = { setProperty(k, v) { this[k] = v; } };
    this.dataset = new Proxy({}, {
      get: (_, k) => this.attrs[`data-${String(k)}`],
      set: (_, k, v) => { this.attrs[`data-${String(k)}`] = String(v); return true; },
    });
    const names = () => (this.attrs.class || '').split(/\s+/).filter(Boolean);
    const put = (list) => { this.attrs.class = [...new Set(list)].join(' '); };
    this.classList = {
      contains: (c) => names().includes(c), add: (...c) => put([...names(), ...c]), remove: (...c) => put(names().filter((n) => !c.includes(n))),
      toggle: (c, on = !names().includes(c)) => { put(on ? [...names(), c] : names().filter((n) => n !== c)); return on; },
    };
  }
  get id() { return this.attrs.id || ''; }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = v; }
  get children() { return this.kids.filter((k) => k.tag !== '#text'); }
  get firstChild() { return this.kids[0] || null; }
  get lastChild() { return this.kids.at(-1) || null; }
  get isConnected() { return this === this.page.body || !!this.parentNode?.isConnected; }
  get textContent() { return this.tag === '#text' ? this.text : this.kids.map((k) => k.textContent).join(''); }
  set textContent(v) {
    if (this.tag === '#text') { this.text = String(v); return; }
    for (const k of this.kids) k.parentNode = null;
    this.kids = [];
    if (v !== '' && v !== null && v !== undefined) this.appendChild(this.page.createTextNode(v));
  }
  append(...list) { for (const n of list) this.appendChild(typeof n === 'string' ? this.page.createTextNode(n) : n); }
  appendChild(n) { n.remove(); n.parentNode = this; this.kids.push(n); return n; }
  remove() { if (this.parentNode) this.parentNode.kids = this.parentNode.kids.filter((k) => k !== this); this.parentNode = null; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; }
  matches(selector) { return selector.split(',').some((s) => fits(this, s.trim().replace(/\s*>\s*/g, ' >').split(/\s+/))); }
  querySelectorAll(selector) { return this.children.flatMap((k) => [...(k.matches(selector) ? [k] : []), ...k.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest?.(selector) || null; }
  contains(n) { return n === this || !!n?.parentNode && this.contains(n.parentNode); }
  getBoundingClientRect() { return { left: 100, top: 100, right: 160, bottom: 160, width: 60, height: 60 }; }
  focus() { this.page.activeElement = this; this.dispatchEvent(event('focus')); }
  blur() { if (this.page.activeElement === this) this.page.activeElement = null; }
  get off() { return this.disabled || this.hidden || !!this.closest('[inert]') || (this.parentNode?.off ?? false); }
  click() {
    if (this.off) return false;
    const ev = event('click', { target: this });
    for (let n = this; n && !ev.stopped; n = n.parentNode) n.onclick?.(ev);
    return true;
  }
}
for (const f of FLAGS) Object.defineProperty(Node.prototype, f, { get() { return f in this.attrs; }, set(on) { this.toggleAttribute(f, !!on); } });
Object.defineProperty(Node.prototype, 'href', { get() { return this.attrs.href; }, set(v) { this.attrs.href = v; } });

function fits(node, parts) {
  const last = parts.at(-1);
  if (!one(node, last.replace(/^>/, ''))) return false;
  const rest = parts.slice(0, -1);
  if (!rest.length) return true;
  if (last.startsWith('>')) return !!node.parentNode?.tag && fits(node.parentNode, rest);
  for (let p = node.parentNode; p; p = p.parentNode) if (fits(p, rest)) return true;
  return false;
}

function one(node, simple) {
  for (const m of simple.matchAll(/#([\w-]+)|\.([\w-]+)|\[([\w-]+)\]|\*|([a-z]\w*)/g)) {
    if (m[1] && node.id !== m[1]) return false;
    if (m[2] && !node.classList.contains(m[2])) return false;
    if (m[3] && !(m[3] in node.attrs)) return false;
    if (m[4] && node.tag !== m[4]) return false;
  }
  return true;
}

function page(html) {
  const doc = new Target();
  Object.assign(doc, { hidden: false, activeElement: null });
  doc.createElement = (tag) => new Node(tag, doc);
  doc.createTextNode = (text) => { const n = new Node('#text', doc); n.text = String(text); return n; };
  doc.body = doc.createElement('body');
  const open = [doc.body];
  const inner = /<body>([\s\S]*)<\/body>/.exec(html)[1];
  for (const m of inner.matchAll(/<(\/?)([a-z0-9]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    if (m[5]) { open.at(-1).appendChild(doc.createTextNode(m[5])); continue; }
    if (m[1]) { open.pop(); continue; }
    const n = doc.createElement(m[2]);
    for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) n.attrs[a[1]] = a[2] ?? '';
    open.at(-1).appendChild(n);
    if (!m[4] && !VOID.has(m[2])) open.push(n);
  }
  doc.getElementById = (id) => doc.body.querySelector(`#${id}`);
  doc.querySelector = (s) => doc.body.querySelector(s);
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  return doc;
}

export function fakeMac({ history = [], queue = { items: [], yolo: null }, clock }) {
  const mac = { clock, history, queue, mode: 'up', delay: 0, got: [], sent: [], answer: null, checks: null, origin: 'http://127.0.0.1:4790' };
  const open = new Set();
  const refused = () => new TypeError('fetch failed');
  mac.fetch = (url, { method = 'GET', body, signal } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    signal?.addEventListener('abort', () => reject(signal.reason));
    if (mac.mode === 'stopped') { reject(refused()); return; }
    open.add(reject);
    const path = url.slice(mac.origin.length);
    mac.got.push(`${method} ${path}`);
    if (mac.mode === 'silent') return;
    if (method === 'POST') {
      mac.sent.push({ url: path, body: JSON.parse(body || '{}') });
      if (mac.mode === 'dies on send') { mac.mode = 'silent'; return; }
    }
    clock.set(() => {
      open.delete(reject);
      const j = method === 'POST' ? (typeof mac.answer === 'function' ? mac.answer(path, JSON.parse(body || '{}')) : mac.answer) ?? { ok: true }
        : { '/api/history': mac.history, '/api/queue': mac.queue, '/api/deploy': { install: null, restart: 'idle' }, '/api/app-checks': mac.checks }[path] ?? { ok: false };
      const text = JSON.stringify(j);
      resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, body: null, json: async () => JSON.parse(text) });
    }, mac.delay);
  });
  mac.sync = () => new Promise((resolve, reject) => {
    const failed = (why) => reject(new Error(`server unreachable: ${why}`));
    if (mac.mode === 'stopped') failed('Could not connect to the server. (-1004)');
    else if (mac.mode === 'silent') clock.set(() => failed('The request timed out. (-1001)'), 6000);
    else clock.set(() => resolve({ ok: true }), mac.delay);
  });
  mac.stop = () => { mac.mode = 'stopped'; for (const reject of open) reject(refused()); open.clear(); };
  mac.start = () => { mac.mode = 'up'; };
  return mac;
}

export function openLauncher(mac, { apps = [], hash = '', prefs = {}, over = false, sync = null, desktop = false, unlock = () => ({ nonce: 'n', signature: 's', seconds: 600 }) } = {}) {
  const data = JSON.stringify({ apps, solo: null, agent: 'claude', agents: ['claude'] });
  const doc = page(read('index.html').replace('{{CSS}}', '').replace('{{DATA}}', data));
  const win = new Target();
  const timers = new Set();
  let closed = false;
  const calls = [];
  const loads = [];
  const native = async (method, params = {}) => {
    calls.push([method, params]);
    if (method === 'shell.getServer') return { url: `${mac.origin}/` };
    if (method === 'prefs.get') return { value: prefs[params.key] ?? null };
    if (method === 'prefs.set') { if (params.value === null) delete prefs[params.key]; else prefs[params.key] = params.value; return { ok: true }; }
    if (method === 'shell.sync') {
      return sync ? sync() : mac.sync();
    }
    if (method === 'shell.hostToken') return { token: 't' };
    if (method === 'shell.unlockYolo') return unlock(params);
    if (method === 'shell.status') return { paired: true, asksPerApp: true };
    throw new Error(`unknown method: ${method}`);
  };
  const place = { origin: desktop ? mac.origin : 'yolo://local', pathname: '/', search: over ? '?over=1' : '', reload: () => loads.push('reload'), at: hash };
  Object.defineProperty(place, 'hash', { get: () => place.at, set: (v) => { const to = v && !v.startsWith('#') ? `#${v}` : v; if (to === place.at) return; place.at = to; queueMicrotask(() => win.dispatchEvent(event('hashchange'))); } });
  Object.defineProperty(place, 'href', { set: (v) => loads.push(v) });
  Object.assign(win, { native: desktop ? undefined : native, innerWidth: 390, innerHeight: 844, visualViewport: null, prompt: () => { throw new Error('asked for the host token'); } });
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  const { clock } = mac;
  const start = (fn, ms, every) => { if (closed) return null; const t = clock.set(fn, ms, every); timers.add(t); return t; };
  const later = (fn, ms) => start(fn, ms);
  const model = read('model.js').replace(/^export /gm, '');
  const js = read('launcher.js');
  const names = { window: win, document: doc, location: place, sessionStorage: storage, localStorage: storage, Date: clock.Date, fetch: mac.fetch, setTimeout: later, clearTimeout: clock.clear, setInterval: (fn, ms) => start(fn, ms, ms), clearInterval: clock.clear, requestAnimationFrame: (fn) => later(fn, 0), queueMicrotask };
  new Function(...Object.keys(names), `${model}\n${js}`)(...Object.values(names));
  const $ = (id) => doc.getElementById(id);
  return {
    doc, win, $, prefs, calls, loads, store, place,
    line: () => ($('homeline').hidden ? null : $('homeline').querySelector('b').textContent),
    note: () => ($('composer').hidden || $('cline').hidden ? null : [$('cline').querySelector('b').textContent, $('cline').querySelector('small').textContent].filter(Boolean).join(' / ')),
    entries: () => $('entries').textContent,
    button: (label) => doc.querySelectorAll('button').find((b) => b.textContent === label),
    go: (to) => { place.hash = to; return clock.wait(5); },
    unlock: async () => { $('lock').click(); await clock.until(() => !$('text').off); },
    type(text) { if ($('text').closest('form').hidden) throw new Error('the box is locked'); $('text').focus(); $('text').value = text; $('text').dispatchEvent(event('input')); },
    send() { $('composer').dispatchEvent(event('submit')); },
    show(on) { doc.hidden = !on; doc.dispatchEvent(event('visibilitychange')); },
    say: (type, detail) => win.dispatchEvent(event(type, { detail })),
    close() { closed = true; for (const t of timers) clock.clear(t); },
  };
}

export function openFirstRun(state, native) {
  const [, before, js] = /^([\s\S]*)<script>([\s\S]*)<\/script>/.exec(fs.readFileSync(FIRST_RUN, 'utf8'));
  const doc = page(`${before}</body>`);
  const win = { native };
  new Function('window', 'document', js.replace('const STATE = null;', () => `const STATE = ${JSON.stringify(state)};`))(win, doc);
  const shown = () => doc.querySelectorAll('button').filter((b) => !b.off);
  return { doc, win, buttons: () => shown().map((b) => b.textContent), tap: (label) => shown().find((b) => b.textContent === label).click() };
}
