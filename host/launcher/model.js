export const OPEN_STATES = ['requested', 'building', 'pending', 'needs-rebase', 'laptop-only', 'failed', 'asking'];
export const ACTIVE_STATES = ['requested', 'building'];
export const READY_STATES = ['pending', 'laptop-only'];
export const FALLBACK_SECONDS = 300;
export const TEST_SECONDS = 60;
export const TEST_SAMPLES = 5;
export const MIN_AGENT_SECONDS = 15;
export const COMMIT_FRACTION = 0.9;
export const PROGRESS_CAP = 0.95;

export function titleCase(slug) {
  return String(slug || '').split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

export function appKey(rec) {
  if (rec.app) return rec.app;
  if (Array.isArray(rec.apps) && rec.apps.length) return rec.apps[0];
  return rec.slug;
}

export function attached(rec, dir) {
  return rec.app === dir || rec.slug === dir || (Array.isArray(rec.apps) && rec.apps.includes(dir));
}

export function isOpen(rec) { return OPEN_STATES.includes(rec.state); }
export function isActive(rec) { return ACTIVE_STATES.includes(rec.state); }
export function isReady(rec) { return READY_STATES.includes(rec.state); }
export function isMerging(rec) { return rec.merging === true && isOpen(rec); }
export const STOPPED = 'Stopped';
export function isStopped(rec) { return rec.state === 'failed' && rec.note === STOPPED; }

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const PROVIDERS = {
  claude: { name: 'Claude', models: ['fable', 'opus', 'sonnet', 'haiku'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    change: { model: 'sonnet', effort: 'high' }, create: { model: 'opus', effort: 'high' } },
  codex: { name: 'Codex', models: ['gpt-6.2-sol', 'gpt-6.1-terra'], efforts: ['low', 'medium', 'high', 'xhigh'],
    change: { model: 'gpt-6.1-terra', effort: 'high' }, create: { model: 'gpt-6.2-sol', effort: 'high' } },
};
const LABELS = {
  fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku',
  low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max',
};

export function olderVersion(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
}

export function shellBehind(have, needs) {
  if (![have, needs].every((v) => typeof v === 'string' && /^\d+(\.\d+){0,2}$/.test(v))) return null;
  return olderVersion(have, needs) ? `v${have}, out of date` : null;
}

export const modelFamily = (model) => String(model || '').replace(/\d+(\.\d+)*/, '#');
export function sameFamily(model, models) {
  if (models.includes(model)) return model;
  return models.find((m) => modelFamily(m) === modelFamily(model)) || null;
}

export function offerModels(offered) {
  for (const [agent, models] of Object.entries(offered && typeof offered === 'object' ? offered : {})) {
    if (!Object.hasOwn(PROVIDERS, agent) || !Array.isArray(models) || !models.length || !models.every((m) => typeof m === 'string')) continue;
    const p = PROVIDERS[agent];
    p.models = [...models];
    for (const kind of ['change', 'create']) p[kind] = { ...p[kind], model: sameFamily(p[kind].model, models) || models[0] };
  }
}

export function providerOf(p) {
  if (p && typeof p === 'object') return p;
  return PROVIDERS[p] || PROVIDERS.claude;
}

export function buildDefaults(provider, kind) {
  const p = providerOf(provider);
  return { ...(kind === 'create' ? p.create : p.change) };
}

export function agentsOf(list, configured) {
  const known = (Array.isArray(list) ? list : []).filter((a) => typeof a === 'string' && Object.hasOwn(PROVIDERS, a));
  if (known.length) return [...new Set(known)];
  return [Object.hasOwn(PROVIDERS, configured) ? configured : 'claude'];
}

export function effective({ agents = ['claude'], kind, yolo = null, app = null } = {}) {
  const list = Array.isArray(agents) && agents.length ? agents : ['claude'];
  let agent = list[0];
  for (const src of [app, yolo]) {
    const a = src && src.agent;
    if (typeof a === 'string' && list.includes(a)) { agent = a; break; }
  }
  const p = providerOf(agent);
  const d = buildDefaults(p, kind);
  const pick = (field, options) => {
    for (const src of [app, yolo]) {
      const v = src && src[field];
      const known = typeof v !== 'string' ? null : field === 'model' ? sameFamily(v, options) : options.includes(v) ? v : null;
      if (known) return known;
    }
    return d[field];
  };
  return { agent, model: pick('model', p.models), effort: pick('effort', p.efforts) };
}

export function overrideFor(base, next) {
  const out = {};
  for (const f of ['agent', 'model', 'effort']) if (next && next[f] && next[f] !== base[f]) out[f] = next[f];
  if (out.model && next.agent) out.agent = next.agent;
  return Object.keys(out).length ? out : null;
}

export function pickModel(cur, agent, model, kind) {
  const p = providerOf(agent);
  const effort = cur && p.efforts.includes(cur.effort) ? cur.effort : buildDefaults(p, kind).effort;
  return { agent, model, effort };
}

export function withChoice(base, once, kind, agents = [base.agent]) {
  const o = once || {};
  const own = !!(o.agent && o.model && agents.includes(o.agent));
  const agent = own ? o.agent : base.agent;
  const p = providerOf(agent);
  const cur = o.effort || base.effort;
  const effort = p.efforts.includes(cur) ? cur : buildDefaults(p, kind).effort;
  return { agent, model: own ? o.model : base.model, effort };
}

export function modelChoices(agents) {
  const list = (Array.isArray(agents) ? agents : []).filter((a) => Object.hasOwn(PROVIDERS, a));
  const out = [];
  for (const a of list) {
    if (list.length > 1) out.push({ group: PROVIDERS[a].name });
    for (const m of PROVIDERS[a].models) out.push({ agent: a, model: m, label: labelOf(m) });
  }
  return out;
}

export function pickLabel(p, agents) {
  const parts = [labelOf(p.model), labelOf(p.effort)];
  if (Array.isArray(agents) && agents.length > 1) parts.unshift(providerOf(p.agent).name);
  return parts.join(' · ');
}

export function sessionPick(rec, pick, configured) {
  const agent = sessionAgent(rec, configured);
  return pick && pick.agent === agent ? { model: pick.model, effort: pick.effort } : {};
}

export function sessionAgent(rec, configured) {
  if (rec && rec.agent) return rec.agent;
  return rec && rec.session ? 'claude' : configured;
}

export const ATTACH_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/webp'];
export const ATTACH_MAX = 4;
export const ATTACH_BYTES = 12 * 1024 * 1024;
export const attachable = (type) => ATTACH_TYPES.includes(type);

export function photosLabel(attach) {
  const n = Array.isArray(attach) ? attach.length : Math.max(0, Math.floor(Number(attach) || 0));
  return n ? `${n} ${n === 1 ? 'photo' : 'photos'}` : '';
}

export function withPhotos(label, attach) {
  return [label, photosLabel(attach)].filter(Boolean).join(' · ');
}

export function parsePick(text) {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

export function askOn(yolo, app) {
  if (app === '1' || app === '0') return app === '1';
  return yolo !== '0';
}

export function labelOf(v) {
  return LABELS[v] || String(v || '');
}

export const REBASE_TEXT = 'Rebase onto main';
export function needsRebase(rec) {
  if (rec.state === 'needs-rebase') return true;
  return rec.state === 'failed' && Array.isArray(rec.changes) && rec.changes.at(-1)?.text === REBASE_TEXT;
}

export function kindOf(rec) {
  return rec.app || (Array.isArray(rec.changes) && rec.changes.length) ? 'change' : 'new';
}

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function secondsBetween(from, to) {
  const a = Date.parse(from), b = Date.parse(to);
  return Number.isFinite(a) && Number.isFinite(b) && b > a ? (b - a) / 1000 : null;
}

function elapsed(rec, now = Date.now()) {
  const from = Date.parse(rec.started || rec.at);
  return Number.isFinite(from) ? (now - from) / 1000 : null;
}

export function testEstimate(history, rec = null) {
  const sample = (keep) => {
    const s = [];
    for (const r of history) {
      if (!keep(r)) continue;
      if (Number.isFinite(r.testSecs) && r.testSecs > 0) s.push(r.testSecs);
      if (s.length === TEST_SAMPLES) break;
    }
    return median(s);
  };
  const kind = rec ? appOnly(rec) : null;
  const own = rec ? sample((r) => appOnly(r) === kind) : null;
  return own ?? sample(() => true) ?? TEST_SECONDS;
}

export function appOnly(rec) {
  if (Array.isArray(rec.touched) && rec.touched.length) {
    return rec.touched.every((t) => t === 'apps') && Array.isArray(rec.apps) && rec.apps.length > 0;
  }
  return rec.by === 'launcher' || !!rec.app;
}

export const REVIEW_LABELS = { low: 'Low', medium: 'Medium', high: 'High' };
export const reviewLabel = (level) => REVIEW_LABELS[level] || '';
const REVIEW_SECONDS = 120;

export const hasReviewer = (rec) => !!rec.review && (rec.review.level === 'medium' || rec.review.level === 'high');

function reviewSecs(rec) {
  if (!rec.review || secondsBetween(rec.started, rec.review.started) === null) return null;
  return secondsBetween(rec.review.started, rec.review.ended);
}

const reviewAhead = (rec) => hasReviewer(rec) && (rec.review.state === null || rec.review.state === undefined || rec.review.state === 'running');

export function reviewNote(rec) {
  if (!rec.review || rec.review.state !== 'failed' || (rec.state !== 'pending' && rec.state !== 'laptop-only')) return '';
  const why = typeof rec.review.note === 'string' ? rec.review.note.replace(/^review (failed: )?/, '').slice(0, 160) : '';
  return why ? `Review failed: ${why}` : 'Review failed';
}

export function reviewEstimate(history) {
  const s = [];
  for (const r of history) {
    const secs = reviewSecs(r);
    if (secs !== null) s.push(secs);
    if (s.length === TEST_SAMPLES) break;
  }
  return median(s) ?? REVIEW_SECONDS;
}

export function agentEstimate(history, kind, el = 0, rec = null) {
  const t = testEstimate(history, rec);
  const d = [];
  for (const r of history) {
    if (kindOf(r) !== kind) continue;
    const secs = secondsBetween(r.started, r.built);
    if (secs === null) continue;
    const own = Number.isFinite(r.testSecs) && r.testSecs > 0 ? r.testSecs : testEstimate(history, r);
    d.push(Math.max(MIN_AGENT_SECONDS, secs - own - (reviewSecs(r) || 0)));
  }
  let p = median(d);
  if (p === null) return Math.max(MIN_AGENT_SECONDS, FALLBACK_SECONDS - t);
  if (el > p) {
    const over = d.filter((x) => x > el);
    if (over.length) p = median(over);
  }
  return p;
}

export function commitFraction(history) {
  const f = [];
  for (const r of history) {
    const total = secondsBetween(r.started, r.built);
    const toCommit = secondsBetween(r.started, r.phases && r.phases.committing);
    if (total === null || toCommit === null) continue;
    const agent = total - (Number.isFinite(r.testSecs) && r.testSecs > 0 ? r.testSecs : 0) - (reviewSecs(r) || 0);
    if (agent <= 0) continue;
    const x = toCommit / agent;
    if (x > 0 && x <= 1) f.push(x);
  }
  return median(f) ?? COMMIT_FRACTION;
}

export function phaseOf(rec, history, now = Date.now()) {
  if (testingSince(rec, history, now) !== null) return 'testing';
  return rec.review && rec.review.state === 'running' ? 'reviewing' : 'building';
}

function testingSince(rec, history, now = Date.now()) {
  const el = elapsed(rec, now);
  const since = stampAt(rec, 'testing', now);
  if (el === null || since === null) return null;
  return el <= since + testEstimate(history, rec) ? since : null;
}

function stampAt(rec, name, now) {
  const el = elapsed(rec, now);
  const at = secondsBetween(rec.started || rec.at, rec.phases && rec.phases[name]);
  return el === null || at === null || at > el ? null : at;
}

export function expected(rec, history, now = Date.now()) {
  const el = elapsed(rec, now);
  const t = testEstimate(history, rec);
  const testing = testingSince(rec, history, now);
  if (testing !== null) return testing + t;
  const review = reviewAhead(rec) ? reviewEstimate(history) : 0;
  const reviewing = rec.review && rec.review.state === 'running' ? stampAt(rec, 'reviewing', now) : null;
  if (reviewing !== null) return reviewing + review + t;
  const base = agentEstimate(history, kindOf(rec), el === null ? 0 : el, rec) + review + t;
  const toCommit = stampAt(rec, 'committing', now);
  if (toCommit === null) return base;
  return Math.max(base, toCommit / commitFraction(history) + review + t);
}

export function progress(rec, history, now = Date.now()) {
  if (!isActive(rec)) return isOpen(rec) ? 1 : 0;
  const el = elapsed(rec, now);
  if (el === null) return 0;
  const p = el / expected(rec, history, now);
  return Math.max(0, Math.min(PROGRESS_CAP, p));
}

export function tiles(apps, history, order = []) {
  const rank = new Map(order.map((d, i) => [d, i]));
  const sorted = [...apps].sort((a, b) => {
    const ra = rank.has(a.dir) ? rank.get(a.dir) : Infinity;
    const rb = rank.has(b.dir) ? rank.get(b.dir) : Infinity;
    return ra - rb || a.dir.localeCompare(b.dir);
  });
  const open = history.filter(isOpen);
  const out = sorted.map((app) => {
    const builds = open.filter((r) => attached(r, app.dir));
    const rank = (r) => (isActive(r) ? 0 : r.state === 'asking' ? 1 : isReady(r) ? 2 : 3);
    builds.sort((a, b) => rank(a) - rank(b));
    return { kind: 'app', app, build: builds[0] || null };
  });
  const dirs = new Set(apps.map((a) => a.dir));
  for (const b of open) {
    if (dirs.has(b.app) || dirs.has(b.slug) || (Array.isArray(b.apps) && b.apps.some((d) => dirs.has(d)))) continue;
    out.push({ kind: 'build', build: b, label: titleCase(appKey(b)) });
  }
  return out;
}

export function appName(apps, key) {
  const a = apps.find((x) => x.dir === key);
  return a ? a.name : titleCase(key);
}

function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function remaining(rec, history, now = Date.now()) {
  const el = elapsed(rec, now);
  if (el === null) return null;
  return expected(rec, history, now) - el;
}

function clock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function eta(rec, history, now = Date.now()) {
  const left = remaining(rec, history, now);
  if (left === null) return '';
  return left >= 0 ? `${clock(left)} left` : `${clock(-left)} over`;
}

export function ringText(rec, history, now = Date.now()) {
  if (rec.state !== 'building') return '';
  const left = remaining(rec, history, now);
  if (left === null) return '';
  return left >= 0 ? clock(left) : `+${clock(-left)}`;
}

export function previewHref(origin, rec) {
  const at = typeof rec.asksAt === 'string' && /^[0-9a-f]{40,64}$/.test(rec.asksAt) ? `?at=${rec.asksAt}` : '';
  return origin + rec.preview[0] + at;
}

export function sessionUrl(rec, solo) {
  if (!solo || typeof rec.session !== 'string' || !/^[\w-]{8,64}$/.test(rec.session)) return null;
  return `${String(solo).replace(/\/+$/, '')}/?session=${encodeURIComponent(rec.session)}#sessions`;
}

export function stateLabel(rec, history = [], now = Date.now(), seen = null) {
  switch (rec.state) {
    case 'requested': return 'Queued';
    case 'building': {
      const phase = phaseOf(rec, history, seen ?? now);
      const head = phase === 'testing' ? 'Testing' : phase === 'reviewing' ? 'Reviewing' : 'Building';
      if (seen !== null) return lastSeen(head, seen, now);
      const e = eta(rec, history, now);
      return e ? `${head}, ${e}` : head;
    }
    case 'pending': case 'laptop-only': {
      if (rec.merging) return seen === null ? 'Merging' : lastSeen('Merging', seen, now);
      return 'Ready to merge';
    }
    case 'needs-rebase': return 'Needs rebase';
    case 'asking': return 'Question';
    case 'failed': return isStopped(rec) ? 'Stopped' : 'Failed';
    case 'merged': return `Merged ${when(rec.at)}`;
    case 'dropped': return `Dropped ${when(rec.at)}`;
    default: return rec.state || '';
  }
}

export function entries(history, dir = null) {
  const recs = dir === null ? history : history.filter((r) => attached(r, dir));
  const out = [];
  for (const r of recs) {
    const changes = Array.isArray(r.changes) ? r.changes : [];
    const files = (x) => (Array.isArray(x.attach) ? x.attach : []);
    for (let i = changes.length - 1; i >= 0; i--) {
      out.push({ id: `${r.id}:${i}`, text: changes[i].text, at: changes[i].at, rec: r, first: false, attach: files(changes[i]) });
    }
    out.push({ id: `${r.id}:req`, text: r.request, at: r.at, rec: r, first: false, attach: files(r) });
  }
  if (dir !== null && out.length) {
    const last = out[out.length - 1];
    if (!last.rec.app) last.first = true;
  }
  return out;
}

export function entryTag(rec, apps) {
  if (rec.app) return { key: rec.app, name: appName(apps, rec.app) };
  if (Array.isArray(rec.apps) && rec.apps.length) return { key: rec.apps[0], name: appName(apps, rec.apps[0]) };
  if (isOpen(rec)) return { key: rec.slug, name: titleCase(rec.slug) };
  return { key: null, name: 'yolo' };
}

export function queuedFor(queue, dir = null) {
  const items = queue && Array.isArray(queue.items) ? queue.items : [];
  return (dir === null ? items : items.filter((i) => i.app === dir)).slice().reverse();
}

export function yoloWaits(history, queue) {
  if (!queue) return false;
  if (queuedFor(queue).some((i) => !i.app && !i.build && !i.locked)) return true;
  return !!queue.yolo && history.some((r) => r.id === queue.yolo && isOpen(r));
}

export function composerAction(history, dir, queue = null) {
  const open = history.filter((r) => attached(r, dir) && isOpen(r));
  const items = queuedFor(queue, dir).filter((i) => !i.locked);
  const asking = open.find((r) => r.state === 'asking' && r.session);
  if (asking) return { kind: 'continue', id: asking.id };
  const building = open.find((r) => r.state === 'building');
  if (building && !items.some((i) => !i.build)) return { kind: 'hold', id: building.id };
  const stopped = open.find((r) => r.state === 'failed' && (isStopped(r) || !r.session));
  if (stopped && !open.some(isActive)) return { kind: 'continue', id: stopped.id };
  if (open.some(isActive) || items.length) return { kind: 'queue', app: dir };
  const resumable = open.find((r) => r.session && r.state !== 'building');
  if (resumable) return { kind: 'continue', id: resumable.id };
  return { kind: 'start', app: dir };
}

export const SEND_TO = ['run', 'queue'];
export function sendChoice(action, to, dir = null) {
  return action && action.kind === 'hold' && to === 'queue' ? { kind: 'queue', app: dir } : action;
}

export function yoloAction(history, queue) {
  const id = queue && queue.yolo;
  const rec = id ? history.find((r) => r.id === id) : null;
  if (rec && rec.state === 'asking' && rec.session) return { kind: 'continue', id };
  const lane = queuedFor(queue).some((i) => !i.app && !i.build && !i.locked);
  if (rec && rec.state === 'building' && !lane) return { kind: 'hold', id };
  return { kind: 'queue', app: null };
}

export function editsYolo(history, queue, dir, apps, action = null) {
  if (!dir || (queue && queue.appsLocked === true)) return true;
  if (action && action.id) return history.some((r) => r.id === action.id && r.inYolo === true);
  const mine = history.filter((r) => attached(r, dir));
  return mine.length > 0 && !apps.some((a) => a.dir === dir) && mine.every((r) => r.inYolo === true && !r.app && !(r.apps || []).length);
}

export function appsInside(history, queue, dir, apps) {
  if (!dir || !queue || queue.appsLocked !== true) return false;
  const mine = history.filter((r) => attached(r, dir));
  if (apps.some((a) => a.dir === dir) || mine.some((r) => r.app || (r.apps || []).length)) return true;
  return !mine.some((r) => r.id === queue.yolo || (r.touched || []).length);
}

export const YOLO_FROM_PHONE = 'Change Yolo from your phone';
export const SHELL_TOO_OLD = 'Install Yolo on your phone again first';
export const NEEDS_FACE_ID = 'Needs Face ID';

export function latestEntryId(rec) {
  const n = Array.isArray(rec.changes) ? rec.changes.length : 0;
  return n ? `${rec.id}:${n - 1}` : `${rec.id}:req`;
}

export function parseFrames(buf) {
  const blocks = String(buf).replace(/\r\n/g, '\n').split('\n\n');
  const rest = blocks.pop();
  const frames = [];
  for (const b of blocks) {
    const data = b.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(l.startsWith('data: ') ? 6 : 5)).join('\n');
    if (!data) continue;
    try { frames.push(JSON.parse(data)); } catch {}
  }
  return { frames, rest };
}

export function groupTurns(lines) {
  const out = [];
  for (const l of Array.isArray(lines) ? lines : []) {
    if (!l) continue;
    if (l.kind === 'tool') {
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'steps') { prev.count++; prev.last = l.text; prev.lines.push(l.text); }
      else out.push({ kind: 'steps', count: 1, last: l.text, lines: [l.text] });
    } else out.push(l);
  }
  return out;
}

export function stepsLabel(item) {
  return `${item.count} ${item.count === 1 ? 'step' : 'steps'} · ${item.last}`;
}

export const isLiveLine = (l) => !!l && (l.kind === 'tool' || l.kind === 'text');

export const RESTORE_BACK = 5;

export const AUTO_MERGE = ['apps', 'changelog'];
export const TAP_ONLY = ['test/app-security.test.mjs', 'host/app-lint.mjs', 'docs/BUILD-BRIEF.md'];
export const autoMerges = (touched, files = []) => Array.isArray(touched) && touched.length > 0 && touched.every((t) => AUTO_MERGE.includes(t))
  && !files.some((f) => TAP_ONLY.includes(f));
export function willAutoMerge(rec) {
  return rec.state === 'pending' && rec.by === 'launcher' && !rec.note && autoMerges(rec.touched, rec.tapOnly || []) && !rec.allows?.length && !rec.asks?.length && !(rec.review && rec.review.state === 'failed');
}

export const FREE_AREAS = ['device', 'haptics', 'prefs'];
export const GRANT_AREAS = ['photos', 'pitch', 'shell', 'speech', 'store'];
export const AREA_LABEL = { photos: 'Photos', pitch: 'Microphone', shell: 'Shell', speech: 'Speech', store: 'Files' };

export function strictManifest(text) {
  const s = String(text);
  if (s.includes('\0') || s.includes('\\u')) return null;
  for (const key of ['"bridges"', '"hosts"']) if (s.split(key).length > 2) return null;
  try {
    const m = JSON.parse(s);
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
  } catch { return null; }
}

const HOST_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
export const isHostName = (h) => typeof h === 'string' && HOST_NAME.test(h.toLowerCase());

export function grantsOf(m) {
  const list = (v, ok) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').map((x) => x.toLowerCase()).filter(ok))].sort();
  return {
    bridges: list(m?.bridges, (a) => GRANT_AREAS.includes(a)),
    hosts: list(m?.hosts, isHostName),
  };
}

export function pagePolicy(hosts = []) {
  const named = [...new Set(hosts.filter(isHostName).map((h) => h.toLowerCase()))].sort();
  const src = named.flatMap((h) => [`https://${h}:*`, `http://${h}:*`]).join(' ');
  const ws = named.flatMap((h) => [`wss://${h}:*`, `ws://${h}:*`]).join(' ');
  const plus = (base) => (src ? `${base} ${src}` : base);
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    plus("img-src 'self' photo: data: blob:"),
    plus("media-src 'self' data: blob:"),
    plus("connect-src 'self'") + (ws ? ` ${ws}` : ''),
    `frame-src ${src || "'none'"}`,
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export const launcherPolicy = "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function widened(before, after) {
  const was = grantsOf(before);
  const now = grantsOf(after);
  const bridges = now.bridges.filter((a) => !was.bridges.includes(a));
  const hosts = now.hosts.filter((h) => !was.hosts.includes(h));
  if (!bridges.length && !hosts.length) return null;
  return { bridges, hosts, first: before == null };
}

export function askText(ask) {
  const parts = [];
  if (ask.bridges?.length) parts.push(ask.bridges.map((a) => AREA_LABEL[a] || a).join(', '));
  const head = `${ask.first ? 'New app ' : ''}${ask.name || ask.app} asks for: `;
  const net = ask.hosts?.length ? `Network: ${ask.hosts.join(', ')}` : '';
  return parts.length ? `${head}${parts[0]}.${net ? ` ${net}` : ''}` : `${head}${net}`;
}

export function restoreTargets(history, dir) {
  const merged = history.filter((r) => r.state === 'merged' && r.commit && Array.isArray(r.apps) && r.apps.includes(dir));
  return merged.slice(1, RESTORE_BACK + 1).map((r) => r.id);
}

export function newlyMerged(before, after) {
  if (!before) return [];
  const was = new Map(before.map((r) => [r.id, r.state]));
  return after.filter((r) => r.state === 'merged' && was.get(r.id) !== 'merged');
}

export function pollEvery(history, queue, { overApp = false, syncDue = false } = {}) {
  if (history.some((r) => isActive(r) || willAutoMerge(r) || isMerging(r))) return 1;
  return overApp || syncDue || queue.items.length || history.some((r) => r.state === 'asking') ? 3 : 0;
}

export const ACCENT_LIGHT = {
  '#f0ad1f': '#955d00', '#6fb7ff': '#1d68c4', '#5fd39b': '#14804f', '#ff8f7a': '#b9412b', '#c7a4ff': '#7a4fd0',
};

export function accentLight(hex) {
  return ACCENT_LIGHT[String(hex || '').toLowerCase()] || hex;
}

export function safeSvg(text) {
  const s = String(text || '').trim();
  if (!/^<svg[\s>]/i.test(s) || !/<\/svg>\s*$/i.test(s) || s.length > 16384) return '';
  if (/<script|<foreignObject|<iframe|<object|<embed|<a\b|<image|<set\b|<animate|[^a-z0-9]on[a-z]+\s*=|javascript:|href|&#|<!|<use\b/i.test(s)) return '';
  return s;
}

export function iconMask(svg) {
  return `url("data:image/svg+xml,${encodeURIComponent(String(svg))}")`;
}

export function atSwipeEdge(page, x, width, edge) {
  return page === 'log' ? x <= edge : x >= width - edge;
}

export function menuPlace(anchor, menu, view, { margin = 8, gap = 6 } = {}) {
  const top = view.top + margin;
  const bottom = view.top + view.height - margin;
  const above = Math.max(0, anchor.top - gap - top);
  const below = Math.max(0, bottom - anchor.bottom - gap);
  const up = above >= menu.height || above >= below;
  const maxHeight = Math.max(0, up ? above : below);
  const h = Math.min(menu.height, maxHeight);
  const y = up ? anchor.top - gap - h : anchor.bottom + gap;
  const right = view.left + view.width - margin;
  const w = Math.min(menu.width, right - view.left - margin);
  const x = Math.max(view.left + margin, Math.min(anchor.left, right - w));
  return { left: Math.round(x), top: Math.round(Math.max(top, y)), maxHeight: Math.floor(maxHeight) };
}

export const PAIR_FIRST = 'Pair this phone first';
export function pairView(status) {
  const known = !!status && typeof status.paired === 'boolean';
  const paired = known && status.paired;
  return { row: known, home: known && !paired, value: paired ? 'Paired' : '', blocked: known && !paired && status.needsPair === true };
}

const UNREACHED = /^(server unreachable|This is not your Mac|This app has no key)/;
export const unreached = (message) => UNREACHED.test(message || '');
export const syncProblem = (message) => (unreached(message) ? '' : `Not synced: ${message}`);

export function bannerRows(deploy, { away = false, sync = '', now = Date.now() } = {}) {
  const rows = [];
  if (sync && !away) rows.push(['bad', sync]);
  const d = deploy || {};
  const i = d.install || {};
  if (i.state === 'running') { if (!away) rows.push(['', 'Installing on phone']); }
  else if (i.state === 'failed') rows.push(['bad', 'Install failed' + (i.note ? '\n' + i.note : '')]);
  else if (i.state === 'ok' && now - Date.parse(i.at) < 600000) rows.push(['', 'Installed on phone']);
  if (d.restart === 'waiting' || d.restart === 'restarting') { if (!away) rows.push(['', 'Restarting host']); }
  else if (d.restart === 'manual') rows.push(['bad', 'Host not restarted']);
  return rows;
}

const APPS_WORK = "Your apps still work. You can't send or see builds until it's back.";
export const MAC_AWAY = {
  timeout: {
    title: "Can't reach your Mac",
    why: '',
    apps: APPS_WORK,
    steps: [
      ['The Mac is awake and online', 'A closed laptop is usually asleep.'],
      ['The Mac has Tailscale on', 'Its icon is in the menu bar.'],
      ['This phone has Tailscale on', 'Open the Tailscale app to see.'],
    ],
  },
  offline: {
    title: 'This phone is offline',
    why: '',
    apps: "Your apps still work. You can't send or see builds until it's back online.",
    steps: [
      ['Airplane Mode is off'],
      ['Wi-Fi or cellular is on', 'For cellular, check that Yolo may use it in Settings.'],
    ],
  },
  tailscale: {
    title: 'Tailscale looks off on this phone',
    why: 'Yolo needs it to find your Mac.',
    apps: 'Your apps still work.',
    steps: [
      ['Open the Tailscale app and turn it on'],
      ['Use the same account as on the Mac'],
    ],
  },
  down: {
    title: "Yolo isn't running on your Mac",
    why: "The Mac answers, but Yolo on it doesn't.",
    apps: 'Your apps still work.',
    steps: [
      ['On the Mac, open Terminal in the yolo folder'],
      ['Run `node bin/yolo.mjs`', 'Your coding agent finds what stopped and starts it again.'],
    ],
  },
  refused: {
    title: 'This is not your Mac',
    why: "Something else answered at your Mac's address. Nothing was sent to it.",
    apps: '',
    steps: [
      ['Turn on Tailscale on this phone'],
      ['New Mac, or set up again?', 'Run `npm run install-phone` on it.'],
    ],
  },
  nokey: {
    title: 'This app has no key for your Mac',
    why: "It can't tell your Mac from another computer, so it connects to none.",
    apps: '',
    steps: [['On the Mac, run `npm run install-phone`']],
  },
};
export const MAC_BACK = 'Your Mac is back';
export const NOT_SENT = 'Not sent';
export const STILL_SENDING = 'Still sending';
export const MAYBE_SENT = ['This may not have been sent', 'Check the log before you send it again.'];
export const NO_LOG_YET = "Can't show builds until your Mac answers";
export const notThrough = (title) => `Didn't go through. ${title}.`;
export const maybeThrough = (title) => `This may not have gone through. ${title}.`;

export function awayKind(message) {
  const text = String(message || '');
  for (const kind of ['refused', 'nokey']) if (text === MAC_AWAY[kind].title) return kind;
  const m = /\((-\d+)\)\s*$/.exec(text);
  return { [-1009]: 'offline', [-1020]: 'offline', [-1003]: 'tailscale', [-1006]: 'tailscale', [-1004]: 'down' }[m ? m[1] : ''] || 'timeout';
}

export const REACH = { limit: 6000, busy: 20000, again: 2000, beside: 3000, every: 5000, idle: 10000, quiet: 30000, send: 3000, slow: 3000 };

export function macReach({
  ask, why, changed, restarting = () => false, busy = () => false, times = REACH, now = () => Date.now(),
  after = (fn, ms) => setTimeout(fn, ms), cancel = (t) => clearTimeout(t),
}) {
  let last = 0;
  let kind = null;
  let probe = null;
  let next = null;
  let paused = false;

  function halt(p) {
    p.turn++;
    cancel(p.limit);
    cancel(p.again);
    cancel(p.beside);
    for (const stop of p.stops.splice(0)) stop();
  }

  function finish(ok) {
    const p = probe;
    probe = null;
    if (!p) return;
    halt(p);
    for (const done of p.waiting) done(ok);
  }

  function lookIn(ms) {
    cancel(next);
    if (!paused) next = after(look, ms);
  }

  function answered() {
    last = now();
    const was = kind;
    kind = null;
    lookIn(times.idle);
    finish(true);
    if (was) changed(null, was);
  }

  function away(found) {
    const was = kind;
    kind = found;
    lookIn(times.every);
    if (was !== found) changed(found, was);
    finish(false);
  }

  function silent(p) {
    const wait = busy() ? times.busy : times.limit;
    const waited = now() - p.began;
    if (waited > wait + times.again) begin(p);
    else if (waited < wait) p.limit = after(() => silent(p), wait - waited);
    else away('timeout');
  }

  async function askBeside(p) {
    const turn = p.turn;
    try { await ask((stop) => { p.stops.push(stop); }); } catch { return; }
    if (probe === p && p.turn === turn) answered();
  }

  async function attempt(p, tries) {
    const turn = p.turn;
    const mine = () => probe === p && p.turn === turn;
    try {
      await ask((stop) => { p.stops.push(stop); });
      if (mine()) answered();
      return;
    } catch {}
    if (!mine()) return;
    const found = await why();
    if (!mine()) return;
    if (!found) return answered();
    if (found === 'down' && restarting()) {
      p.began = now();
      p.again = after(() => attempt(p, tries), times.again);
    } else if (kind || tries > 1 || !['timeout', 'tailscale', 'down'].includes(found)) away(found);
    else p.again = after(() => attempt(p, tries + 1), times.again);
  }

  function begin(p) {
    halt(p);
    p.began = now();
    p.limit = after(() => silent(p), busy() ? times.busy : times.limit);
    if (!kind) p.beside = after(() => askBeside(p), times.beside);
    attempt(p, 1);
  }

  function look() {
    cancel(next);
    if (probe) return;
    probe = { turn: 0, began: 0, limit: null, again: null, beside: null, stops: [], waiting: [] };
    if (!paused) begin(probe);
  }

  return {
    kind: () => kind,
    last: () => last,
    answered,
    refused: (message) => away(awayKind(message)),
    check(fresh = 0) {
      if (!kind && now() - last < fresh) return Promise.resolve(true);
      return new Promise((done) => { look(); probe.waiting.push(done); });
    },
    follow() {
      if (!kind && now() - last >= times.quiet) look();
      let timer = null;
      const again = (gap) => { timer = after(() => { if (!kind && now() - last >= gap) look(); again(times.limit); }, gap); };
      again(times.again);
      return () => cancel(timer);
    },
    pause() {
      paused = true;
      cancel(next);
      if (probe) halt(probe);
    },
    resume() {
      if (!paused) return;
      paused = false;
      if (probe) begin(probe);
      else if (kind) look();
      else lookIn(times.idle);
    },
  };
}

function dayAndTime(at, now) {
  const d = new Date(at);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400000);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return [days === 0 ? 'today' : days === 1 ? 'yesterday' : when(at), time];
}
export function lastAnswered(at, now = Date.now()) {
  return at ? `Last answered ${dayAndTime(at, now).join(' at ')}` : '';
}
export function lastSeen(what, at, now = Date.now()) {
  if (!at) return `${what} when last seen`;
  const [day, time] = dayAndTime(at, now);
  return `${what} when last seen ${day === 'today' ? '' : `${day} `}at ${time}`;
}

export const SAVED_MAX = 65536;
const NOT_SAVED = ['worktree', 'branch', 'tested', 'testedOn', 'pid', 'agentPid', 'rules', 'rebased', 'checks', 'taken', 'brief'];
const bytes = (text) => new TextEncoder().encode(text).length;
export function logToSave(history, at, max = SAVED_MAX) {
  const slim = history.map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !NOT_SAVED.includes(k)))));
  const keep = new Set();
  let left = max - bytes(JSON.stringify({ at, builds: [] }));
  for (const open of [true, false]) {
    for (const [i, r] of history.entries()) {
      if (isOpen(r) !== open) continue;
      const size = bytes(slim[i]) + 1;
      if (size > left) { if (open) continue; break; }
      left -= size;
      keep.add(i);
    }
  }
  return `{"at":${JSON.stringify(at)},"builds":[${slim.filter((_, i) => keep.has(i)).join(',')}]}`;
}
export function savedLog(text) {
  try {
    const v = JSON.parse(text || 'null');
    if (!v || !Array.isArray(v.builds)) return null;
    const builds = v.builds.filter((r) => r && typeof r.id === 'string' && typeof r.state === 'string');
    return { at: Number.isFinite(v.at) ? v.at : 0, builds };
  } catch { return null; }
}

export const draftKey = (mode, dir) => (mode === 'home' ? 'draft.home' : dir ? `draft.app.${dir}` : 'draft.log');

export function textAfterSend(now, text, sent) {
  if (sent) return now.trimStart().startsWith(text) ? now.trimStart().slice(text.length).trimStart() : now;
  if (now.includes(text)) return now;
  return now.trim() ? `${text}\n${now}` : text;
}

export function savedDraft(text) {
  try {
    const v = JSON.parse(text || 'null');
    return v && typeof v.text === 'string' && v.text.trim() ? { text: v.text, unsure: v.unsure === true } : null;
  } catch { return null; }
}

export const CHECKS_MAX = 20;
export function checksCard(body, apps = []) {
  if (!body || typeof body !== 'object' || body.error || !Array.isArray(body.apps)) return null;
  const rows = [];
  for (const r of body.apps) {
    if (!r || typeof r.app !== 'string' || !/^[a-z0-9-]+$/.test(r.app)) continue;
    const app = apps.find((a) => a.dir === r.app);
    if (!app) continue;
    const request = typeof r.request === 'string' && r.request.trim() ? r.request.trim().slice(0, 200) : `Bring ${r.app} up to the current app rules`;
    rows.push({ app: r.app, name: app.name || r.app, summary: typeof r.summary === 'string' ? r.summary.slice(0, 160) : '', request });
    if (rows.length === CHECKS_MAX) break;
  }
  if (!rows.length) return null;
  return { title: rows.length === 1 ? '1 app needs changes for the current rules' : `${rows.length} apps need changes for the current rules`, rows };
}

export const HINTS = {
  plus: 'Tap + and describe an app. Your Mac builds it.',
  build: 'Your Mac is building it. The ring counts down. Tap to watch.',
  ready: 'Preview tries it out. Merge keeps it. Drop throws it away.',
  around: 'Getting around',
};
export function nextHint({ seen = [], page = 'home', apps = [], history = [], edit = false, composing = false, acts = false, shell = true, away = false } = {}) {
  const want = (id) => !seen.includes(id);
  if (away) return null;
  if (page === 'log') return want('ready') && acts ? 'ready' : null;
  if (edit || composing) return null;
  if (want('plus') && !apps.length && !history.some(isOpen)) return 'plus';
  if (want('build') && history.some(isActive)) return 'build';
  if (shell && want('around') && apps.length) return 'around';
  return null;
}
