(() => {
  const $ = (id) => document.getElementById(id);
  const data = (() => {
    try { return JSON.parse($('data')?.textContent || '{}') || {}; } catch { return {}; }
  })();
  const APPS = Array.isArray(data.apps) ? data.apps : [];
  const SOLO = typeof data.solo === 'string' ? data.solo : null;
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const native = window.native;
  const POLL = 5000;
  const HOLD = 450;
  const EDGE = 24;
  const SWIPE = 60;

  let origin = location.origin;
  let history = [];
  let known = false;
  let current = false;
  let queue = { items: [], yolo: null };
  let order = [];
  let timer = null;
  let tick = null;
  let edit = false;
  let expanded = null;
  let live = null;
  const peeks = new Map();
  const PEEKS = 2;
  let deployTimer = null;
  let reloadDue = false;
  let lastDeploy = {};
  let deployAt = 0;
  const overApp = /(^|[?&])over=1(&|$)/.test(location.search) && !!native;
  let syncDue = overApp;
  let syncError = '';
  let logKey = '';
  let seen = [];
  let shown = null;
  let hintTimer = null;
  let settled = false;
  const configured = typeof data.agent === 'string' && data.agent ? data.agent : 'claude';
  offerModels(data.models);
  const agents = agentsOf(Array.isArray(data.agents) && data.agents.length ? data.agents : [configured], configured);
  const bp = { change: null, create: null, ask: null, apps: {}, askApps: {}, loaded: new Set() };
  const NO_CHOICE = { agent: null, model: null, effort: null };
  let once = { ...NO_CHOICE };
  let sendTo = 'run';
  let review = { level: null, levels: [], soon: [] };
  let onceReview = null;
  let autoMerging = { auto: null, apps: {} };
  let mergeAsk = 0;
  let atts = [];
  let sending = false;
  let screenAttach = true;
  let unlocked = null;
  let unlocking = false;

  async function resolveOrigin() {
    if (!native) return;
    try {
      const s = await native('shell.getServer');
      if (s && s.url) origin = new URL(s.url).origin;
    } catch {}
  }

  let hostToken = '';

  const waiting = new Set();
  const RESTARTS = 60000;

  const reach = macReach({
    ask(onStop) {
      const ctrl = new AbortController();
      onStop(() => ctrl.abort());
      return fetch(`${origin}/api/apps`, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
    },
    async why() {
      if (!native) return 'timeout';
      try { await native('shell.sync'); } catch (e) { return unreached(e.message) ? awayKind(e.message) : null; }
      return null;
    },
    changed: macChanged,
    restarting: () => Date.now() - mergedAt() < RESTARTS || (['waiting', 'restarting'].includes(lastDeploy.restart) && Date.now() - deployAt < RESTARTS),
    busy: () => uploading(),
  });

  const awayError = () => Object.assign(new Error(MAC_AWAY[reach.kind() || 'timeout'].title), { away: true });

  function held(promise, keep = false, stop = () => {}) {
    return new Promise((resolve, reject) => {
      const unfollow = reach.follow();
      const settle = (done) => (value) => { waiting.delete(entry); unfollow(); done(value); };
      const entry = { keep, drop: (e) => { settle(reject)(e); stop(); } };
      waiting.add(entry);
      promise.then(settle(resolve), settle(reject));
    });
  }

  async function askHost(path, init = {}, { keep = false } = {}) {
    if (reach.kind()) throw awayError();
    const ctrl = init.signal ? null : new AbortController();
    const r = await held(fetch(origin + path, ctrl ? { ...init, signal: ctrl.signal } : init), keep, () => ctrl && ctrl.abort());
    reach.answered();
    return r;
  }

  async function hostFetch(path, init, how) {
    try { return await askHost(path, init, how); } catch (e) {
      if (e.away) throw e;
      if (!(await reach.check())) throw awayError();
      throw new Error(`Mac refused this page at ${origin}`);
    }
  }

  function mergedAt() {
    try { return Number(sessionStorage.getItem('merged')) || 0; } catch { return 0; }
  }

  function noteMerge() {
    try { sessionStorage.setItem('merged', String(Date.now())); } catch {}
  }

  const unsentError = () => Object.assign(new Error(notThrough(awayError().message)), { sent: 'no' });
  const lostError = () => Object.assign(new Error(maybeThrough(reach.kind() ? awayError().message : 'No answer from your Mac')), { sent: 'maybe' });

  const post = (path, body) => postRaw(path, JSON.stringify(body || {}), 'application/json');

  async function postRaw(path, body, type, attempt = 0, method = 'POST') {
    const upload = path === '/api/attach';
    const sends = method === 'POST' && !upload;
    if (sends && (reach.kind() || !(await reach.check(REACH.send)))) throw unsentError();
    const headers = { 'X-Yolo-Build': '1', 'Content-Type': type };
    if (hostToken) headers.Authorization = `Bearer ${hostToken}`;
    let r;
    let j = null;
    try {
      r = await hostFetch(path, { method, headers, body, cache: 'no-store' }, { keep: upload });
      if ((r.headers.get('content-type') || '').includes('json')) j = await held(r.json());
    } catch (e) { throw sends ? lostError() : e; }
    if (r.status === 401 && attempt < 2) {
      let t = '';
      if (window.native) {
        try { t = (await native('shell.hostToken', { refresh: attempt > 0 })).token || ''; } catch {}
      }
      if (!t && (await paintPair()).blocked) {
        askPair();
        throw new Error(PAIR_FIRST);
      }
      if (!t && attempt === 0) t = (window.prompt('Host token') || '').trim();
      if (t && (attempt === 0 || t !== hostToken)) { hostToken = t; return postRaw(path, body, type, attempt + 1, method); }
    }
    if (!j) throw new Error(`host answered ${r.status}`);
    if (!j.ok) throw Object.assign(new Error(j.error || 'request failed'), { approve: j.approve === true, unlock: j.unlock === true });
    return j;
  }

  async function askUnlock(apps) {
    if (!native) throw new Error(YOLO_FROM_PHONE);
    try {
      const { nonce, signature, seconds } = await native('shell.unlockYolo', { apps });
      return { proof: { nonce, signature }, until: Date.now() + seconds * 1000 };
    } catch (e) { throw /^unknown method/.test(e.message) ? new Error(SHELL_TOO_OLD) : e; }
  }

  async function postAsked(path, body, ask) {
    try { return await post(path, body); } catch (e) {
      if (!e.unlock) throw e;
      return post(path, { ...body, unlock: (await ask()).proof });
    }
  }

  async function mergeBuild(id) {
    try { await post(`/api/build/${encodeURIComponent(id)}/merge`); } catch (e) {
      if (!e.approve || !native) throw e;
      try { await native('shell.approveMerge', { id }); } catch (n) {
        if (unreached(n.message)) { reach.check(); throw lostError(); }
        throw /^unknown method/.test(n.message) ? e : n;
      }
    }
    noteMerge();
  }

  async function pull() {
    syncDue = false;
    let why = '';
    try { if (native) await native('shell.sync'); } catch (e) { syncDue = true; why = syncProblem(e.message); }
    if (why !== syncError) { syncError = why; paintBanner(); }
  }

  const drafting = () => postingAt !== null || unlocking || !!unlocked || unsaved.size > 0 || !!$('text').value.trim() || atts.length > 0 || !$('briefsheet').hidden;

  async function load() {
    clearTimeout(timer);
    timer = null;
    let fresh;
    try {
      const r = await hostFetch('/api/history');
      fresh = await held(r.json());
    } catch {
      clearTimeout(timer);
      timer = setTimeout(load, reach.kind() ? POLL * 3 : POLL);
      settled = true;
      paintHint();
      return;
    }
    settled = true;
    if (!Array.isArray(fresh)) return;
    const landed = newlyMerged(known ? history : null, fresh);
    history = fresh;
    known = true;
    current = !reach.kind();
    saveLog();
    try {
      const q = await held((await askHost('/api/queue')).json());
      if (q && Array.isArray(q.items)) queue = q;
    } catch {}
    if (landed.length) {
      if (landed.some((r) => (r.touched || []).includes('host'))) noteMerge();
      await pull();
      if (landed.some((r) => (r.apps || []).some((d) => !APPS.some((a) => a.dir === d)))) reloadDue = true;
      loadChecks();
    } else if (syncDue) {
      pull().then(() => { if (syncDue && !timer) timer = setTimeout(load, POLL * 3); });
    }
    if (reloadDue && !syncDue && !drafting()) { location.reload(); return; }
    render();
    paintMac();
    const every = pollEvery(history, queue, { overApp, syncDue });
    if (every) timer = setTimeout(load, POLL * every);
  }

  let savedText = '';
  let savedAt = 0;

  function saveLog() {
    if (!native) return;
    const text = JSON.stringify(history);
    if (text === savedText) return;
    savedText = text;
    prefSet('log.saved', logToSave(history, Date.now()));
  }

  function saveSeen() {
    if (native && reach.last()) prefSet('mac.seen', String(reach.last()));
  }

  async function useSaved() {
    if (known || history.length || !native) return;
    const log = savedLog(await prefGet('log.saved'));
    savedAt = Math.max(Number(await prefGet('mac.seen')) || 0, log ? log.at : 0);
    if (known || history.length) return;
    if (log) history = log.builds;
    render();
    paintMac();
  }

  const lastAt = () => Math.max(reach.last(), savedAt);
  const seenAt = () => (current ? null : lastAt());

  function macChanged(kind, was) {
    for (const w of [...waiting]) if (kind && (!w.keep || kind === 'refused' || kind === 'nokey')) w.drop(awayError());
    current = false;
    if (kind) {
      closeMenu();
      saveSeen();
      useSaved();
    } else {
      unsent = false;
      stopLog();
      syncPeeks([]);
      logKey = '';
      load();
      renderDeploy();
      loadReview();
      loadChecksHere();
      if (!$('macsheet').hidden) setTimeout(() => { if (!reach.kind() && !$('macsheet').hidden) closeSettings(); }, 1500);
    }
    if (!kind !== !was) {
      renderLog(false);
      startTick();
      updateComposer(route().dir);
      paintHint();
    }
    paintBanner();
    paintMac();
  }

  function paintLine(line, title, small, tap) {
    line.hidden = !title;
    line.disabled = !tap;
    line.classList.toggle('bad', !!tap);
    line.querySelector('b').textContent = title || '';
    line.querySelector('small').textContent = small || '';
  }

  function paintMac() {
    const away = MAC_AWAY[reach.kind()];
    const c = $('composer');
    document.body.classList.toggle('away', !!away);
    paintLine($('homeline'), away && (c.hidden || c.dataset.mode !== 'home') && away.title, '', true);
    const goingOut = postingAt !== null && postingAt === place;
    const doubt = unsure && !goingOut;
    if (away) paintLine($('cline'), away.title, doubt ? MAYBE_SENT[0] : unsent ? NOT_SENT : '', true);
    else if (slow && goingOut) paintLine($('cline'), STILL_SENDING);
    else if (doubt && current) paintLine($('cline'), ...MAYBE_SENT);
    else paintLine($('cline'));
    $('text').disabled = !!away;
    c.querySelector('.chips').toggleAttribute('inert', !!away);
    for (const n of document.querySelectorAll('#entries .acts > *, #logchecks .cfix')) {
      if (!n.classList.contains('solo')) n.toggleAttribute('inert', !current);
    }
    paintSend();
    paintLock();
    paintMacSheet();
  }

  function withCode(node, text) {
    text.split('`').forEach((part, i) => node.appendChild(i % 2 ? el('code', '', part) : document.createTextNode(part)));
    return node;
  }

  function paintMacSheet() {
    const away = MAC_AWAY[reach.kind()];
    $('mactitle').textContent = away ? away.title : MAC_BACK;
    $('macwhy').textContent = away ? [away.why, away.apps].filter(Boolean).join(' ') : '';
    $('macretry').hidden = !away;
    $('maclast').textContent = away ? lastAnswered(lastAt()) : '';
    const steps = $('macsteps');
    steps.textContent = '';
    (away ? away.steps : []).forEach(([head, more], i) => {
      const row = el('li');
      row.appendChild(el('b', '', String(i + 1)));
      const what = withCode(el('span'), head);
      if (more) what.appendChild(withCode(el('small'), more));
      row.appendChild(what);
      steps.appendChild(row);
    });
  }

  function openMac() {
    if (!reach.kind()) return;
    $('text').blur();
    paintMacSheet();
    $('macsheet').hidden = false;
    $('sscrim').hidden = false;
    $('mactitle').focus();
  }

  async function retryMac() {
    const b = $('macretry');
    b.disabled = true;
    b.textContent = 'Trying';
    await reach.check();
    b.disabled = false;
    b.textContent = 'Try again';
  }

  function bootMac() {
    $('homeline').onclick = openMac;
    $('cline').onclick = openMac;
    $('macretry').onclick = retryMac;
    $('text').addEventListener('focus', () => reach.check(REACH.quiet));
    window.addEventListener('pagehide', keepDraft);
    if (document.hidden) reach.pause();
    setTimeout(useSaved, 1000);
  }

  let place = null;
  let placed = false;
  let unsure = false;
  let unsent = false;
  let refusal = '';
  let slow = false;
  let postingAt = null;
  let draftTimer = null;
  const drafts = new Map();
  const unsaved = new Set();

  async function readDraft(key) {
    const saved = drafts.has(key) || !native ? null : savedDraft(await prefGet(key));
    return drafts.has(key) ? drafts.get(key) : saved;
  }

  async function writeDraft(key, draft) {
    drafts.set(key, draft);
    if (draft) unsaved.add(key);
    else unsaved.delete(key);
    if (!native) return;
    try {
      await native('prefs.set', { key, value: draft ? JSON.stringify({ text: draft.text, unsure: draft.unsure }) : null });
      if (drafts.get(key) === draft) unsaved.delete(key);
    } catch {}
  }

  function keepDraft() {
    clearTimeout(draftTimer);
    draftTimer = null;
    if (!placed) return null;
    const text = $('text').value;
    return writeDraft(place, text.trim() ? { text, unsure: unsure || postingAt === place, unsent, why: refusal } : null);
  }

  function draftTyped() {
    if (!$('text').value.trim()) unsure = false;
    refusal = '';
    clearTimeout(draftTimer);
    draftTimer = setTimeout(keepDraft, 300);
  }

  async function takePlace(key) {
    if (place === key) return;
    keepDraft();
    place = key;
    placed = false;
    const t = $('text');
    t.value = '';
    unsure = false;
    unsent = false;
    refusal = '';
    $('cerr').hidden = true;
    const draft = await readDraft(key);
    if (place !== key) return;
    placed = true;
    const early = t.value;
    if (draft) {
      t.value = early ? `${draft.text}\n${early}` : draft.text;
      unsure = draft.unsure;
      unsent = !!draft.unsent && !!reach.kind();
      refusal = draft.why || '';
      if (refusal) showErr(refusal);
      grow();
      paintMac();
    }
    if (early) keepDraft();
  }

  async function settleDraft(key, text, { sent, doubt, why }) {
    const left = { unsure: sent === 'maybe' || (sent === 'no' && doubt), unsent: sent === 'no' && !why, why };
    if (place === key && placed) {
      const t = $('text');
      t.value = textAfterSend(t.value, text, sent === 'yes');
      unsure = left.unsure;
      unsent = left.unsent && !!reach.kind();
      refusal = why;
      if (why) showErr(why);
      keepDraft();
      return;
    }
    const draft = await readDraft(key);
    const now = textAfterSend(draft ? draft.text : '', text, sent === 'yes');
    writeDraft(key, now ? { text: now, ...left } : null);
  }

  let loadDue = null;
  function loadSoon() {
    if (loadDue) return;
    loadDue = setTimeout(() => { loadDue = null; load(); }, 50);
  }

  async function prefGet(key) {
    if (native) {
      try { const r = await native('prefs.get', { key }); return typeof r.value === 'string' ? r.value : null; } catch {}
    }
    try { return localStorage.getItem(key); } catch { return null; }
  }

  async function prefSet(key, value) {
    if (native) {
      try { await native('prefs.set', { key, value }); return; } catch {}
    }
    try { localStorage.setItem(key, value); } catch {}
  }

  const prefKey = (kind) => (kind === 'create' ? 'build.new' : 'build.change');

  async function loadBuildPrefs() {
    bp.change = parsePick(await prefGet('build.change'));
    bp.create = parsePick(await prefGet('build.new'));
    bp.ask = await prefGet('build.ask');
  }

  async function loadAppPrefs(dir) {
    if (!dir || bp.loaded.has(dir)) return;
    bp.loaded.add(dir);
    bp.apps[dir] = parsePick(await prefGet(`build.app.${dir}`));
    bp.askApps[dir] = await prefGet(`build.ask.${dir}`);
  }

  function inEffect(kind, dir = null, list = agents) {
    return effective({ agents: list, kind, yolo: kind === 'create' ? bp.create : bp.change, app: kind === 'change' && dir ? bp.apps[dir] : null });
  }

  function pickFor(id, pick) {
    return sessionPick(history.find((r) => r.id === id), pick, configured);
  }

  const recAgent = (id) => sessionAgent(history.find((x) => x.id === id), configured);

  const askFor = (dir = null) => askOn(bp.ask, dir ? bp.askApps[dir] : null);
  const pickText = (p) => pickLabel(p, agents);

  function setYoloPick(kind, next) {
    bp[kind] = next;
    prefSet(prefKey(kind), JSON.stringify(next));
  }

  function setAppPick(dir, next) {
    const o = overrideFor(inEffect('change'), next);
    bp.apps[dir] = o;
    prefSet(`build.app.${dir}`, o ? JSON.stringify(o) : '');
  }

  function setAsk(dir, v) {
    if (!dir) { bp.ask = v; prefSet('build.ask', v); return; }
    const same = askOn(bp.ask, null) === (v === '1');
    bp.askApps[dir] = same ? '' : v;
    prefSet(`build.ask.${dir}`, same ? '' : v);
  }

  function openMenu(anchor, title, items, onPick) {
    const m = $('menu');
    m.textContent = '';
    if (title) m.appendChild(el('div', 'mt', title));
    for (const it of items) {
      if (it.group) { m.appendChild(el('div', 'mg', it.group)); continue; }
      const b = el('button');
      b.type = 'button';
      b.appendChild(el('span', '', it.label));
      b.appendChild(el('span', 'ck', it.on ? '✓' : ''));
      b.addEventListener('mousedown', (ev) => ev.preventDefault());
      if (it.soon) { b.className = 'soon'; b.setAttribute('aria-disabled', 'true'); }
      b.onclick = () => { closeMenu(); if (it.soon) toast(SOON); else onPick(it.value); };
      m.appendChild(b);
    }
    m.hidden = false;
    $('mscrim').hidden = false;
    menuAnchor = anchor;
    placeMenu();
  }

  let menuAnchor = null;
  function placeMenu() {
    const m = $('menu');
    if (m.hidden || !menuAnchor) return;
    const vv = window.visualViewport;
    const view = vv
      ? { left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height }
      : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    m.style.maxHeight = 'none';
    const p = menuPlace(menuAnchor.getBoundingClientRect(), { width: m.offsetWidth, height: m.offsetHeight }, view);
    m.style.maxHeight = `${p.maxHeight}px`;
    m.style.left = `${p.left}px`;
    m.style.top = `${p.top}px`;
  }
  window.visualViewport?.addEventListener('resize', placeMenu);
  window.visualViewport?.addEventListener('scroll', placeMenu);

  function closeMenu() {
    $('menu').hidden = true;
    $('mscrim').hidden = true;
    menuAnchor = null;
  }

  function composerKind() {
    const c = $('composer');
    return c.dataset.mode === 'home' ? { kind: 'create', dir: null } : { kind: 'change', dir: route().dir };
  }

  function composerAgents() {
    if ($('composer').dataset.mode === 'home') return agents;
    const a = logAction(route().dir);
    return a.kind === 'continue' || a.kind === 'hold' ? [recAgent(a.id)] : agents;
  }

  const valueItems = (values, current) => values.map((v) => ({ label: labelOf(v), value: v, on: v === current }));
  const modelItems = (list, cur) => modelChoices(list).map((c) => (c.group ? c : { label: c.label, value: c, on: c.agent === cur.agent && c.model === cur.model }));

  function sendPick() {
    const { kind, dir } = composerKind();
    const list = composerAgents();
    return withChoice(inEffect(kind, dir, list), once, kind, list);
  }

  function paintChips() {
    const p = sendPick();
    const cm = $('cmodel'), ce = $('ceffort');
    cm.firstChild.textContent = labelOf(p.model);
    ce.firstChild.textContent = labelOf(p.effort);
    cm.classList.toggle('set', !!once.model && once.model === p.model);
    ce.classList.toggle('set', !!once.effort && once.effort === p.effort);
    const ct = $('cto');
    ct.hidden = !inFlight();
    ct.firstChild.textContent = sendTo === 'queue' ? 'Queue next' : 'Add to run';
    ct.classList.toggle('set', sendTo === 'queue');
    const cr = $('creview');
    cr.hidden = !review.level || !startsBuild();
    cr.firstChild.textContent = `Review: ${reviewLabel(onceReview || review.level)}`;
    cr.classList.toggle('set', !!onceReview);
  }

  function startsBuild() {
    if ($('composer').dataset.mode === 'home') return true;
    const k = logAction(route().dir).kind;
    return k === 'start' || k === 'queue';
  }

  const reviewState = (j) => ({
    level: j.level,
    levels: j.levels.filter((l) => reviewLabel(l)),
    soon: (Array.isArray(j.soon) ? j.soon : []).filter((l) => reviewLabel(l) && !j.levels.includes(l)),
  });
  const SOON = 'Coming Soon';

  let toastTimer = 0;
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 1800);
  }

  async function loadReview() {
    try {
      const j = await (await askHost('/api/settings/review')).json();
      if (j && j.ok && typeof j.level === 'string' && Array.isArray(j.levels)) review = reviewState(j);
    } catch {}
    if (onceReview && !review.levels.includes(onceReview)) onceReview = null;
    paintReviewRow();
    paintChips();
  }

  const mergeState = (j) => ({ auto: j.auto, apps: j.apps && typeof j.apps === 'object' ? j.apps : {} });

  async function loadMerge() {
    const turn = ++mergeAsk;
    try {
      const j = await (await askHost('/api/settings/merge')).json();
      if (turn === mergeAsk && j && j.ok && typeof j.auto === 'boolean') autoMerging = mergeState(j);
    } catch {}
    paintMergeRows();
  }

  const onOff = (v) => (v === true ? '1' : v === false ? '0' : '');

  function paintMergeRows() {
    $('bmergerow').hidden = autoMerging.auto === null;
    paintSeg($('bmerge'), onOff(autoMerging.auto));
    $('aomergerow').hidden = autoMerging.auto === null || !APPS.some((a) => a.dir === optsDir);
    paintSeg($('aomerge'), onOff(autoMerging.apps[optsDir]));
  }

  async function setMerge(body) {
    const turn = ++mergeAsk;
    try {
      const j = await post('/api/settings/merge', body);
      if (turn === mergeAsk) autoMerging = mergeState(j);
    } catch (e) { toast(e.message); }
    paintMergeRows();
  }

  function paintReviewRow() {
    $('breviewrow').hidden = !review.level;
    for (const b of $('breview').children) {
      const soon = review.soon.includes(b.dataset.v);
      b.hidden = !soon && !review.levels.includes(b.dataset.v);
      b.classList.toggle('soon', soon);
      if (soon) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
    }
    paintSeg($('breview'), review.level);
  }

  const inFlight = () => $('composer').dataset.mode !== 'home' && rawAction(route().dir).kind === 'hold';

  function bootChips() {
    const cm = $('cmodel'), ce = $('ceffort'), ca = $('cattach'), ct = $('cto'), cr = $('creview');
    for (const b of [cm, ce, ca, ct, cr]) b.addEventListener('mousedown', (ev) => ev.preventDefault());
    cr.onclick = () => openMenu(cr, 'Review', [
      ...review.levels.map((l) => ({ label: reviewLabel(l), value: l, on: l === (onceReview || review.level) })),
      ...review.soon.map((l) => ({ label: reviewLabel(l), soon: true })),
    ], (v) => {
      onceReview = v;
      paintChips();
    });
    ct.onclick = () => openMenu(ct, 'Send', [
      { label: 'Add to this run', value: 'run', on: sendTo === 'run' },
      { label: 'Queue as the next change', value: 'queue', on: sendTo === 'queue' },
    ], (v) => {
      sendTo = v;
      once = { ...NO_CHOICE };
      onceReview = null;
      updateComposer(route().dir);
    });
    cm.onclick = () => openMenu(cm, 'Model', modelItems(composerAgents(), sendPick()), (c) => { once.agent = c.agent; once.model = c.model; paintChips(); });
    ce.onclick = () => {
      const p = sendPick();
      openMenu(ce, 'Effort', valueItems(providerOf(p.agent).efforts, p.effort), (v) => { once.effort = v; paintChips(); });
    };
    ca.onclick = attachTap;
    $('cfile').addEventListener('change', () => {
      const files = [...($('cfile').files || [])];
      $('cfile').value = '';
      addFiles(files);
    });
    $('mscrim').addEventListener('mousedown', (ev) => ev.preventDefault());
    $('mscrim').onclick = closeMenu;
  }

  const uploading = () => atts.some((a) => a.busy);
  const attachIds = () => atts.filter((a) => a.id).map((a) => a.id);

  function attachTap() {
    if (!(overApp && native && screenAttach)) { $('cfile').click(); return; }
    openMenu($('cattach'), null, [{ label: 'Photo', value: 'photo' }, { label: 'This screen', value: 'screen' }], (v) => {
      if (v === 'photo') $('cfile').click();
      else attachScreen();
    });
  }

  function addAtt() {
    if (atts.length >= ATTACH_MAX) { showErr(`${ATTACH_MAX} attachments at most`); return null; }
    const a = { url: '', id: null, busy: true, gone: false };
    atts.push(a);
    return a;
  }

  function dropAtt(a) {
    a.gone = true;
    if (a.url) URL.revokeObjectURL(a.url);
    atts = atts.filter((x) => x !== a);
    paintThumbs();
  }

  function clearAtts() {
    for (const a of atts) { a.gone = true; if (a.url) URL.revokeObjectURL(a.url); }
    atts = [];
    paintThumbs();
  }

  let uploads = Promise.resolve();
  function addFiles(files) {
    $('cerr').hidden = true;
    for (const f of files) {
      if (!attachable(f.type)) { showErr('Not a supported image'); continue; }
      if (f.size > ATTACH_BYTES) { showErr('Image too large'); continue; }
      const a = addAtt();
      if (!a) break;
      a.url = URL.createObjectURL(f);
      const up = uploads.then(() => { if (a.gone) throw new Error('removed'); return postRaw('/api/attach', f, f.type); });
      uploads = up.catch(() => {});
      up.then((j) => {
        if (a.gone) return;
        a.id = j.id;
        a.busy = false;
        paintThumbs();
      }, (e) => { if (!a.gone) { dropAtt(a); showErr(e.away ? 'Photo not added' : e.message); } });
    }
    paintThumbs();
  }

  async function attachScreen() {
    $('cerr').hidden = true;
    const a = addAtt();
    if (!a) return;
    paintThumbs();
    try {
      const r = await native('shell.attachScreen');
      if (a.gone) return;
      a.id = r.id;
    } catch (e) {
      if (/^(unknown|no such) method/.test(e.message || '')) screenAttach = false;
      if (!a.gone) { dropAtt(a); showErr(unreached(e.message) ? 'Photo not added' : e.message); }
      return;
    }
    try { const url = await attachUrl(a.id); if (a.gone) URL.revokeObjectURL(url); else a.url = url; } catch {}
    if (a.gone) return;
    a.busy = false;
    paintThumbs();
  }

  async function attachUrl(id) {
    if (!hostToken && native) {
      try { hostToken = (await native('shell.hostToken', { refresh: false })).token || ''; } catch {}
    }
    const headers = hostToken ? { Authorization: `Bearer ${hostToken}` } : {};
    const r = await hostFetch(`/api/attach/${encodeURIComponent(id)}`, { headers, cache: 'no-store' });
    if (!r.ok) throw new Error(`host answered ${r.status}`);
    return URL.createObjectURL(await r.blob());
  }

  function paintThumbs() {
    const row = $('cthumbs');
    row.textContent = '';
    for (const a of atts) {
      const th = el('div', `th${a.busy ? ' busy' : ''}`);
      if (a.url) {
        const img = el('img');
        img.alt = '';
        img.src = a.url;
        th.appendChild(img);
      }
      const x = el('button');
      x.type = 'button';
      x.setAttribute('aria-label', 'Remove');
      x.appendChild(el('span', '', '×'));
      x.addEventListener('mousedown', (ev) => ev.preventDefault());
      x.onclick = () => dropAtt(a);
      th.appendChild(x);
      row.appendChild(th);
    }
    row.hidden = !atts.length;
    paintSend();
  }

  function paintSend() {
    const send = $('send');
    send.disabled = (sending && (postingAt === null || postingAt === place)) || uploading() || !!reach.kind();
    send.classList.toggle('ready', !!$('text').value.trim());
  }

  function iconNode(app) {
    if (app.iconSvg) {
      const g = el('span', 'glyph');
      const url = iconMask(app.iconSvg);
      g.style.setProperty('-webkit-mask-image', url);
      g.style.setProperty('mask-image', url);
      return g;
    }
    if (/\.(png|jpe?g|svg|webp)$/i.test(app.icon || '')) {
      const img = el('img');
      img.alt = '';
      img.src = `/a/${app.dir}/${app.icon}`;
      return img;
    }
    return el('span', 'emoji', app.icon || '□');
  }

  function iconBox(app, cls = 'ic') {
    const b = el('div', cls);
    if (app.color) {
      b.style.setProperty('--cd', app.color);
      b.style.setProperty('--cl', accentLight(app.color));
    }
    b.appendChild(iconNode(app));
    return b;
  }

  function paintRing(r, build) {
    const at = seenAt();
    r.classList.toggle('still', at !== null);
    r.style.setProperty('--p', `${Math.round(progress(build, history, at || undefined) * 100)}%`);
  }

  function ringInto(box, build) {
    const r = el('div', 'ring');
    r.dataset.build = build.id;
    paintRing(r, build);
    box.appendChild(r);
    const c = el('div', 'clk', seenAt() === null ? ringText(build, history) : '');
    c.dataset.build = build.id;
    box.appendChild(c);
  }

  function badgeFor(build) {
    if (!build) return null;
    if (isActive(build)) { const b = el('div', 'badge b'); ringInto(b, build); return b; }
    if (isReady(build)) return el('div', 'badge', '✓');
    if (build.state === 'asking') return el('div', 'badge q', '?');
    return el('div', 'badge x', '!');
  }

  function render() {
    if (!edit) renderGrid();
    renderLog(false);
    startTick();
    paintHint();
  }

  function renderGrid() {
    const grid = $('grid');
    grid.textContent = '';
    const list = tiles(APPS, history, order);
    for (const t of list) {
      const tile = el('div', `tile ${t.kind}`);
      if (t.kind === 'app') {
        tile.dataset.dir = t.app.dir;
        const ic = iconBox(t.app);
        const badge = badgeFor(t.build);
        if (badge) ic.appendChild(badge);
        if (edit) {
          const rm = el('button', 'rm', '–');
          rm.type = 'button';
          rm.onclick = (ev) => { ev.stopPropagation(); removeApp(t.app, rm); };
          ic.appendChild(rm);
        }
        tile.appendChild(ic);
        tile.appendChild(el('div', 'lbl', t.app.name));
        tile.onclick = () => {
          if (edit) return;
          if (t.build) location.hash = `#log/${t.app.dir}/${t.build.id}`;
          else location.href = `/a/${t.app.dir}/`;
        };
        if (t.build && !edit) {
          const badge = ic.querySelector('.badge');
          if (badge) badge.onclick = (ev) => { ev.stopPropagation(); location.hash = `#log/${t.app.dir}/${t.build.id}`; };
          tile.onclick = () => { if (!edit) location.href = `/a/${t.app.dir}/`; };
        }
      } else {
        const ic = el('div', 'ic build');
        const b = t.build;
        if (isActive(b)) ringInto(ic, b);
        else ic.appendChild(badgeFor(b));
        tile.appendChild(ic);
        tile.appendChild(el('div', 'lbl', t.label));
        tile.onclick = () => { if (!edit) location.hash = `#log/${appKey(b)}/${b.id}`; };
      }
      grid.appendChild(tile);
    }
    if (!edit) {
      const plus = el('div', 'tile plus');
      const ic = el('div', 'ic plus', '+');
      plus.appendChild(ic);
      plus.appendChild(el('div', 'lbl', ' '));
      plus.onclick = () => (reach.kind() ? openMac() : openComposer('home'));
      grid.appendChild(plus);
    }
    grid.classList.toggle('edit', edit);
    $('done').hidden = !edit;
    $('empty').hidden = list.length > 0;
  }

  function paintClocks() {
    const at = seenAt();
    const each = (cls, paint) => {
      for (const n of document.querySelectorAll(`${cls}[data-build]`)) {
        const b = history.find((x) => x.id === n.dataset.build);
        if (b) paint(n, b);
      }
    };
    each('.ring', paintRing);
    each('.s', (s, b) => { s.textContent = withPhotos(stateLabel(b, history, Date.now(), at), s.dataset.photos); });
    each('.clk', (c, b) => { c.textContent = at === null ? ringText(b, history) : ''; });
  }

  function startTick() {
    clearInterval(tick);
    tick = null;
    paintClocks();
    if (current && history.some(isActive)) tick = setInterval(paintClocks, 1000);
  }

  let holdTimer = null;
  let dragging = null;

  function enterEdit() {
    if (edit) return;
    edit = true;
    closeComposer();
    if (native) native('haptics.impact', { style: 'medium' }).catch(() => {});
    renderGrid();
    paintHint();
  }

  function leaveEdit() {
    if (!edit) return;
    edit = false;
    renderGrid();
    startTick();
    paintHint();
  }

  function saveOrder() {
    order = [...$('grid').querySelectorAll('.tile.app')].map((t) => t.dataset.dir);
    prefSet('order', JSON.stringify(order));
  }

  function removeApp(app, btn) {
    if (!btn.classList.contains('armed')) {
      btn.classList.add('armed');
      setTimeout(() => btn.classList.remove('armed'), 4000);
      return;
    }
    btn.disabled = true;
    postAsked('/api/build', { request: `Remove the app ${app.name} (apps/${app.dir})`, app: app.dir, ...inEffect('change', app.dir), ask: askFor(app.dir) }, () => askUnlock(true))
      .then(() => { leaveEdit(); return load(); })
      .catch((e) => { btn.disabled = false; btn.classList.remove('armed'); if (e.message !== 'cancelled') toast(e.message); });
  }

  function gridTouch() {
    const grid = $('grid');
    grid.addEventListener('touchstart', (ev) => {
      const tile = ev.target.closest('.tile.app');
      clearTimeout(holdTimer);
      if (!tile || ev.touches.length !== 1) return;
      if (edit) { dragging = tile; tile.classList.add('drag'); return; }
      holdTimer = setTimeout(() => { enterEdit(); }, HOLD);
    }, { passive: true });
    grid.addEventListener('touchmove', (ev) => {
      if (!dragging) { clearTimeout(holdTimer); return; }
      ev.preventDefault();
      const t = ev.touches[0];
      const under = document.elementFromPoint(t.clientX, t.clientY);
      const over = under && under.closest('.tile.app');
      if (!over || over === dragging) return;
      const tiles = [...grid.querySelectorAll('.tile.app')];
      if (tiles.indexOf(over) > tiles.indexOf(dragging)) over.after(dragging);
      else over.before(dragging);
    }, { passive: false });
    const end = () => {
      clearTimeout(holdTimer);
      if (dragging) { dragging.classList.remove('drag'); dragging = null; saveOrder(); }
    };
    grid.addEventListener('touchend', end);
    grid.addEventListener('touchcancel', end);
    grid.addEventListener('mousedown', (ev) => {
      const tile = ev.target.closest('.tile.app');
      clearTimeout(holdTimer);
      if (tile && !edit) holdTimer = setTimeout(enterEdit, HOLD);
    });
    grid.addEventListener('mouseup', () => clearTimeout(holdTimer));
    grid.addEventListener('mouseleave', () => clearTimeout(holdTimer));
    $('done').onclick = leaveEdit;
  }

  function route() {
    const m = /^#log(?:\/([a-z0-9-]+))?(?:\/([a-z0-9-]+))?$/.exec(location.hash);
    if (!m) return { page: 'home' };
    return { page: 'log', dir: m[1] || null, build: m[2] || null };
  }

  function showPage(page, animate = true) {
    const log = $('log');
    log.classList.toggle('anim', animate);
    log.style.transform = '';
    log.classList.toggle('open', page === 'log');
    if (page === 'home') { closeComposer(); stopLog(); syncPeeks([]); }
    else { openComposer('log'); }
  }

  function renderLog(force = true) {
    const r = route();
    if (r.page !== 'log') return;
    const items = entries(history, r.dir);
    const waiting = queuedFor(queue, r.dir);
    const key = JSON.stringify([r.dir, items.map((it) => [it.id, it.rec.state, it.rec.note, reviewNote(it.rec), it.rec.session, it.rec.question && it.rec.question.at]), waiting.map((q) => [q.id, q.app, q.error, q.build, q.locked]), !items.length && [known, !!reach.kind()]]);
    if (!force && key === logKey) { updateComposer(r.dir); return; }
    logKey = key;
    const hdr = $('loghdr');
    const list = $('entries');
    hdr.textContent = '';
    list.textContent = '';
    const dir = r.dir;
    const app = dir ? APPS.find((a) => a.dir === dir) : null;

    const back = el('button', 'back');
    back.type = 'button';
    back.appendChild(el('b', '', '‹'));
    if (overApp) back.appendChild(el('span', '', app ? app.name : titleCase(dir)));
    back.onclick = goBack;
    hdr.appendChild(back);
    if (app) hdr.appendChild(iconBox(app));
    else if (dir) {
      const open = history.find((b) => attached(b, dir) && isOpen(b));
      const ic = el('div', 'ic build');
      if (open && isActive(open)) ringInto(ic, open);
      else if (open) ic.appendChild(badgeFor(open));
      hdr.appendChild(ic);
    }
    hdr.appendChild(el('div', 'nm', overApp ? 'Log' : dir ? (app ? app.name : titleCase(dir)) : 'Log'));
    if (!dir && !overApp) {
      const gear = el('button', 'gear');
      gear.type = 'button';
      gear.setAttribute('aria-label', 'Settings');
      const g = el('span', 'glyph');
      const url = iconMask('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/></svg>');
      g.style.setProperty('-webkit-mask-image', url);
      g.style.setProperty('mask-image', url);
      gear.appendChild(g);
      gear.onclick = openSettings;
      hdr.appendChild(gear);
    }
    if (dir) {
      const more = el('button', 'gear more', '⋯');
      more.type = 'button';
      more.setAttribute('aria-label', 'Options');
      more.onclick = () => openAppOpts(dir);
      hdr.appendChild(more);
    }

    const banner = $('logdeploy');
    banner.hidden = !!dir || banner.textContent === '';

    if (app) {
      const labels = (app.bridges || []).map((x) => AREA_LABEL[x] || x);
      list.appendChild(el('div', 'muted', labels.length ? `Uses: ${labels.join(', ')}` : 'No extra access'));
      if (app.hosts && app.hosts.length) list.appendChild(el('div', 'muted', `Network: ${app.hosts.join(', ')}`));
    }
    if (!items.length && !waiting.length) list.appendChild(el('div', 'muted', known ? (dir ? 'Nothing yet' : 'No builds yet') : reach.kind() ? NO_LOG_YET : ''));
    for (const q of waiting) list.appendChild(queuedNode(q, dir === null));
    const peekIds = [];
    for (const it of items) {
      list.appendChild(entryNode(it, dir === null));
      const rec = it.rec;
      if (peeking(it) && !peekIds.includes(rec.id)) peekIds.push(rec.id);
    }
    if (!list.querySelector('pre[data-log]')) stopLog();
    syncPeeks(peekIds);
    updateComposer(dir);
    paintMac();
    paintHint();
  }

  const expandedRec = () => (expanded ? expanded.slice(0, expanded.lastIndexOf(':')) : null);
  const peeking = (it) => it.rec.state === 'building' && it.id === latestEntryId(it.rec) && expandedRec() !== it.rec.id;

  let appearance = null;

  function paintAppearance() {
    $('appearance').hidden = !appearance;
    for (const b of $('appearance').children) b.setAttribute('aria-pressed', b.dataset.v === appearance);
  }

  function openSettings() {
    $('text').blur();
    $('settings').hidden = false;
    $('sscrim').hidden = false;
    paintAppearance();
    paintBuildRows();
    paintPair();
    paintVersion();
    loadReview();
    loadMerge();
  }

  async function paintPair() {
    let s = null;
    try { if (native) s = await native('shell.status'); } catch {}
    $('permrows').hidden = s?.asksPerApp !== true;
    const v = pairView(s);
    if (!v.row) return v;
    $('pairrows').hidden = false;
    $('pair').lastChild.textContent = v.value;
    const entry = $('pairhome');
    if (entry.hidden !== !v.home) {
      entry.hidden = !v.home;
      paintHint();
    }
    return v;
  }

  async function paintVersion() {
    if (typeof data.version !== 'string') return;
    $('version').lastChild.textContent = `v${data.version}`;
    $('versionrows').hidden = false;
    let have = null;
    try { if (native) have = (await native('device.info')).shellVersion; } catch {}
    const old = shellBehind(have, data.shellNeeds);
    $('shellold').hidden = !old;
    if (old) $('shellold').lastChild.textContent = old;
  }

  function askPair() {
    if (native) native('shell.pair').catch(() => {});
  }

  function closeSettings() {
    $('settings').hidden = true;
    $('briefsheet').hidden = true;
    $('macsheet').hidden = true;
    if (reloadDue && !drafting()) location.reload();
    $('appopts').hidden = true;
    $('sscrim').hidden = true;
    closeMenu();
    paintChips();
  }

  function paintSeg(seg, v) {
    for (const b of seg.children) b.setAttribute('aria-pressed', b.dataset.v === v);
  }

  function paintBuildRows() {
    $('bchange').lastChild.textContent = pickText(inEffect('change'));
    $('bnew').lastChild.textContent = pickText(inEffect('create'));
    paintSeg($('bask'), askFor() ? '1' : '0');
    paintReviewRow();
  }

  function pickRow(row, kind, cur, save, paint) {
    openMenu(row, 'Model', modelItems(agents, cur()), (c) => {
      save(pickModel(cur(), c.agent, c.model, kind));
      paint();
      openMenu(row, 'Effort', valueItems(providerOf(cur().agent).efforts, cur().effort), (e) => { save({ ...cur(), effort: e }); paint(); });
    });
  }

  let optsDir = null;

  async function openAppOpts(dir) {
    $('text').blur();
    optsDir = dir;
    await loadAppPrefs(dir);
    const app = APPS.find((a) => a.dir === dir);
    $('aoname').textContent = app ? app.name : titleCase(dir);
    $('appopts').hidden = false;
    $('sscrim').hidden = false;
    paintAppOpts();
    loadMerge();
  }

  function paintAppOpts() {
    if (!optsDir) return;
    const p = inEffect('change', optsDir);
    $('aomodel').lastChild.textContent = agents.length > 1 ? `${providerOf(p.agent).name} · ${labelOf(p.model)}` : labelOf(p.model);
    $('aoeffort').lastChild.textContent = labelOf(p.effort);
    paintSeg($('aoask'), askFor(optsDir) ? '1' : '0');
    paintMergeRows();
  }

  function bootSettings() {
    $('sscrim').onclick = closeSettings;
    for (const [id, kind] of [['bchange', 'change'], ['bnew', 'create']]) {
      $(id).onclick = () => pickRow($(id), kind, () => inEffect(kind), (next) => setYoloPick(kind, next), paintBuildRows);
    }
    for (const b of $('bask').children) b.onclick = () => { setAsk(null, b.dataset.v); paintBuildRows(); };
    for (const b of $('breview').children) {
      b.onclick = async () => {
        if (review.soon.includes(b.dataset.v)) return toast(SOON);
        if (b.dataset.v === review.level) return;
        try {
          const j = await post('/api/settings/review', { level: b.dataset.v });
          review = reviewState(j);
        } catch (e) { toast(e.message); }
        paintReviewRow();
        paintChips();
      };
    }
    for (const b of $('bmerge').children) b.onclick = () => setMerge({ auto: b.dataset.v === '1' });
    for (const b of $('aomerge').children) b.onclick = () => setMerge({ app: optsDir, auto: b.dataset.v ? b.dataset.v === '1' : null });
    const appCur = () => inEffect('change', optsDir);
    $('aomodel').onclick = () => openMenu($('aomodel'), 'Model', modelItems(agents, appCur()),
      (c) => { setAppPick(optsDir, pickModel(appCur(), c.agent, c.model, 'change')); paintAppOpts(); });
    $('aoeffort').onclick = () => openMenu($('aoeffort'), 'Effort', valueItems(providerOf(appCur().agent).efforts, appCur().effort),
      (e) => { setAppPick(optsDir, { ...appCur(), effort: e }); paintAppOpts(); });
    for (const b of $('aoask').children) b.onclick = () => { setAsk(optsDir, b.dataset.v); paintAppOpts(); };
    $('how').onclick = () => { seen = []; prefSet('hints', '[]'); closeSettings(); location.hash = ''; };
    if (!native) return;
    $('intro').hidden = false;
    $('intro').onclick = () => { closeSettings(); native('shell.welcome').catch(() => {}); };
    $('pair').onclick = () => { closeSettings(); askPair(); };
    $('pairhome').onclick = askPair;
    $('perms').onclick = () => { closeSettings(); native('shell.permissions').catch(() => {}); };
    paintPair();
    for (const b of $('appearance').children) {
      b.onclick = async () => {
        try { appearance = (await native('shell.setAppearance', { mode: b.dataset.v })).mode; } catch {}
        paintAppearance();
      };
    }
    native('shell.getAppearance').then((r) => { appearance = r.mode; paintAppearance(); }).catch(() => {});
  }

  const brief = { max: 4000, saved: '', hash: null, armed: null };
  const briefEditable = () => !!native && brief.hash !== null;

  function paintBrief() {
    const n = $('briefnotes').value.length;
    const can = briefEditable();
    $('briefcount').textContent = `${n} / ${brief.max}`;
    $('briefcount').classList.toggle('over', n > brief.max);
    $('briefnotes').disabled = !can;
    $('briefsave').disabled = !can || n > brief.max || $('briefnotes').value === brief.saved;
    $('briefreset').disabled = !can || (!brief.saved && !$('briefnotes').value);
  }

  function briefError(text) {
    $('brieferr').textContent = text || '';
    $('brieferr').hidden = !text;
  }

  function showBrief(j, keep = false) {
    brief.max = j.max || brief.max;
    brief.saved = j.owner || '';
    brief.hash = typeof j.hash === 'string' ? j.hash : null;
    $('briefnotes').maxLength = brief.max;
    $('briefcoretext').textContent = j.core || 'No rules file on the Mac.';
    if (!keep) $('briefnotes').value = brief.saved;
    paintBrief();
  }

  function disarmBrief() {
    clearTimeout(brief.armed);
    brief.armed = null;
    $('briefreset').textContent = 'Reset to default';
    $('briefreset').classList.remove('armed');
  }

  async function loadBrief() {
    brief.hash = null;
    paintBrief();
    try { showBrief(await postRaw('/api/brief', undefined, 'application/json', 0, 'GET')); } catch (e) { briefError(e.message); }
  }

  function openBrief() {
    $('text').blur();
    $('settings').hidden = true;
    $('briefsheet').hidden = false;
    $('sscrim').hidden = false;
    $('briefcore').open = false;
    $('briefro').hidden = !!native;
    $('briefsheet').querySelector('.bacts').hidden = !native;
    disarmBrief();
    briefError('');
    return loadBrief();
  }

  async function saveBrief(text, button, label) {
    if (!briefEditable()) return;
    briefError('');
    const base = brief.hash;
    brief.hash = null;
    paintBrief();
    button.textContent = 'Saving';
    try {
      const r = await native('shell.saveBrief', { owner: text, base });
      const j = r && r.body;
      if (r && r.status === 409 && j && typeof j.hash === 'string') {
        showBrief(j, true);
        briefError('Your notes changed elsewhere. Your text is kept; Save again to replace them.');
      } else if (r && r.status === 200 && j && j.ok) {
        showBrief(j);
      } else {
        brief.hash = base;
        briefError((j && j.error) || `host answered ${r ? r.status : 'nothing'}`);
      }
    } catch (e) {
      brief.hash = base;
      const lost = unreached(e.message);
      if (lost) await reach.check();
      briefError(lost ? lostError().message : e.message);
    }
    button.textContent = label;
    paintBrief();
  }

  function bootBrief() {
    $('brief').onclick = openBrief;
    $('briefnotes').addEventListener('input', paintBrief);
    $('briefsave').onclick = () => saveBrief($('briefnotes').value, $('briefsave'), 'Save');
    $('briefreset').onclick = () => {
      if (!brief.armed) {
        $('briefreset').textContent = 'Reset?';
        $('briefreset').classList.add('armed');
        brief.armed = setTimeout(disarmBrief, 5000);
        return;
      }
      disarmBrief();
      saveBrief('', $('briefreset'), 'Reset to default');
    };
    paintBrief();
  }

  function queuedNode(item, tagged) {
    const card = el('div', 'ent');
    const q = el('div', 'q');
    if (tagged) {
      const t = el('span', 'tag', item.app ? appName(APPS, item.app) : 'yolo');
      if (item.app) t.onclick = () => { expanded = null; location.hash = `#log/${item.app}`; };
      q.appendChild(t);
    }
    q.appendChild(document.createTextNode(item.text));
    card.appendChild(q);
    card.appendChild(el('div', 's', item.locked ? NEEDS_FACE_ID : item.build ? 'Held. Sent when this run ends.' : 'Queued. Starts when the one before it merges or is dropped.'));
    if (item.error) card.appendChild(el('div', 'note', item.error));
    const err = el('div', 'err');
    err.hidden = true;
    card.appendChild(err);
    const box = el('div', 'acts');
    if (item.locked) {
      const u = el('button', '', 'Unlock');
      u.type = 'button';
      u.onclick = async () => {
        u.disabled = true;
        err.hidden = true;
        try {
          const { proof } = await askUnlock(appsInside(history, queue, item.app, APPS));
          await post(`/api/queue/${encodeURIComponent(item.id)}/unlock`, { unlock: proof });
          await load();
        } catch (e) {
          u.disabled = false;
          if (e.message !== 'cancelled') { err.textContent = e.message; err.hidden = false; }
        }
      };
      box.appendChild(u);
    }
    const b = el('button', '', 'Remove');
    b.type = 'button';
    b.onclick = async () => {
      b.textContent = 'Removing';
      b.disabled = true;
      try { await post(`/api/queue/${encodeURIComponent(item.id)}/remove`); await load(); }
      catch (e) { b.textContent = 'Remove'; b.disabled = false; err.textContent = e.message; err.hidden = false; }
    };
    box.appendChild(b);
    card.appendChild(box);
    return card;
  }

  function entryNode(it, tagged) {
    const rec = it.rec;
    const card = el('div', `ent ${isOpen(rec) ? '' : 'old'}`);
    const q = el('div', 'q');
    if (tagged) {
      const tag = entryTag(rec, APPS);
      const t = el('span', 'tag', tag.name);
      if (tag.key) t.onclick = (ev) => { ev.stopPropagation(); expanded = null; location.hash = `#log/${tag.key}`; };
      q.appendChild(t);
    }
    if (it.first) q.appendChild(el('span', 'tag', 'First prompt'));
    if (rec.restore && it.id.endsWith(':req')) q.appendChild(el('span', 'tag', 'Restored'));
    q.appendChild(document.createTextNode(it.text));
    card.appendChild(q);
    const stopped = isStopped(rec);
    const cls = isActive(rec) || rec.state === 'asking' ? 'on' : isReady(rec) ? 'ok' : (rec.state === 'failed' && !stopped) || rec.state === 'needs-rebase' ? 'bad' : '';
    const s = el('div', `s ${cls}`, withPhotos(stateLabel(rec, history, Date.now(), seenAt()), it.attach));
    s.dataset.build = rec.id;
    s.dataset.photos = String(it.attach.length);
    card.appendChild(s);
    if ((rec.state === 'failed' || rec.state === 'needs-rebase') && rec.note && !stopped) card.appendChild(el('div', 'note', rec.note));
    if (reviewNote(rec)) card.appendChild(el('div', 'note', reviewNote(rec)));
    if (isOpen(rec) && Array.isArray(rec.asks) && rec.asks.length && it.id === latestEntryId(rec)) {
      card.appendChild(el('div', 'note', rec.asks.map(askText).join('\n')));
    }
    if (isOpen(rec) && Array.isArray(rec.allows) && rec.allows.length && it.id === latestEntryId(rec)) {
      card.appendChild(el('div', 'note', ['Passes app checks by exception:', ...rec.allows.map((a) => `${a.file}: ${a.text}`)].join('\n')));
    }
    if (peeking(it)) {
      const p = peeks.get(rec.id);
      const line = el('div', 'live', p ? p.text : '');
      line.dataset.live = rec.id;
      card.appendChild(line);
    }
    const err = el('div', 'err');
    err.hidden = true;
    const fail = (e) => { err.textContent = e.message; err.hidden = false; };
    if (rec.state === 'asking' && rec.question && it.id === latestEntryId(rec)) {
      card.appendChild(el('div', 'ask', rec.question.q || ''));
      const opts = Array.isArray(rec.question.options) ? rec.question.options : [];
      if (opts.length && rec.session) card.appendChild(optionButtons(rec, opts, fail));
    }
    card.appendChild(err);
    if (expanded === it.id) {
      let box = null;
      if (isOpen(rec)) card.appendChild(box = actions(rec, fail));
      const dir = route().dir;
      if (dir && it.id.endsWith(':req') && restoreTargets(history, dir).includes(rec.id)) card.appendChild(box = restoreActions(rec, dir, fail));
      const solo = sessionUrl(rec, SOLO);
      if (solo) {
        if (!box) card.appendChild(box = el('div', 'acts'));
        box.appendChild(sessionLink(solo));
      }
      const pre = el('pre');
      pre.dataset.log = rec.id;
      pre.textContent = '…';
      card.appendChild(pre);
      watchLog(rec, pre);
    }
    card.onclick = (ev) => {
      if (ev.target.closest('a,button,pre,.acts')) return;
      expanded = expanded === it.id ? null : it.id;
      renderLog();
    };
    return card;
  }

  function actions(rec, fail) {
    const box = el('div', 'acts');
    if (isReady(rec)) box.dataset.ready = '1';
    if (Array.isArray(rec.preview) && rec.preview.length) {
      const a = el('a', '', 'Preview');
      a.href = previewHref(origin, rec);
      box.appendChild(a);
    }
    const rebase = needsRebase(rec);
    const merging = isMerging(rec);
    const m = el('button', '', merging ? 'Merging' : rebase ? 'Rebase' : 'Merge');
    m.type = 'button';
    m.disabled = merging || (!rebase && !isReady(rec));
    let other = null;
    m.onclick = async () => {
      m.textContent = rebase ? 'Rebasing' : 'Merging';
      m.disabled = true;
      if (!rebase && other) other.block(true);
      try {
        if (rebase) {
          await post(`/api/build/${encodeURIComponent(rec.id)}/rebase`, pickFor(rec.id, inEffect('change', rec.app || null)));
          await load();
          return;
        }
        await mergeBuild(rec.id);
        await pull();
        if (syncError) { await load(); return; }
        await keepDraft();
        if (unsaved.size > 0 || postingAt !== null) { reloadDue = true; await load(); return; }
        location.reload();
      } catch (e) {
        if (!rebase && await mergeInFlight(rec.id, e)) { await load(); return; }
        m.textContent = rebase ? 'Rebase' : 'Merge';
        m.disabled = false;
        if (other) other.block(false);
        if (e.message === 'cancelled') return;
        fail(e);
        if (!rebase && needsRebase(await hostBuild(rec.id) || {})) await load();
      }
    };
    if (merging || rebase || isReady(rec)) box.appendChild(m);
    if (rec.state === 'failed' && !rebase) {
      const r = el('button', '', 'Retry');
      r.type = 'button';
      r.onclick = async () => {
        r.textContent = 'Retrying';
        r.disabled = true;
        if (other) other.block(true);
        try {
          await post(`/api/build/${encodeURIComponent(rec.id)}/retry`, pickFor(rec.id, inEffect('change', rec.app || null)));
          await load();
        } catch (e) {
          r.textContent = 'Retry';
          r.disabled = false;
          if (other) other.block(false);
          fail(e);
        }
      };
      box.appendChild(r);
    }
    if (rec.state === 'building') {
      box.appendChild(twoTap('Stop', 'Stopping', fail, async () => {
        await post(`/api/build/${encodeURIComponent(rec.id)}/stop`);
        await load();
      }));
    } else {
      other = twoTap('Drop', 'Dropping', fail, async () => {
        try { await post(`/api/build/${encodeURIComponent(rec.id)}/drop`); } catch (e) {
          if (!await mergeInFlight(rec.id, e)) throw e;
          await load();
          return;
        }
        expanded = null;
        await load();
      });
      other.block(merging);
      box.appendChild(other);
    }
    return box;
  }

  async function mergeInFlight(id, e) {
    if (e && e.message === 'merging') return true;
    return (await hostBuild(id))?.merging === true;
  }

  async function hostBuild(id) {
    try {
      const list = await (await askHost('/api/builds')).json();
      return (Array.isArray(list) && list.find((b) => b.id === id)) || null;
    } catch { return null; }
  }

  function twoTap(label, busy, fail, act) {
    const d = el('button', '', label);
    d.type = 'button';
    let armed = null;
    let acting = false;
    let blocked = false;
    const disarm = () => { clearTimeout(armed); armed = null; d.classList.remove('armed'); };
    d.onclick = async () => {
      if (!armed) {
        d.textContent = `${label}?`;
        d.classList.add('armed');
        armed = setTimeout(() => { armed = null; d.textContent = label; d.classList.remove('armed'); }, 5000);
        return;
      }
      disarm();
      d.textContent = busy;
      d.disabled = true;
      acting = true;
      try { await act(); }
      catch (e) { d.textContent = label; d.disabled = blocked; fail(e); }
      finally { acting = false; }
    };
    d.block = (on) => {
      blocked = on;
      if (acting) return;
      if (on) { disarm(); d.textContent = label; }
      d.disabled = on;
    };
    return d;
  }

  function optionButtons(rec, opts, fail) {
    const box = el('div', 'acts opts');
    for (const o of opts) {
      const b = el('button', '', o);
      b.type = 'button';
      b.onclick = async () => {
        for (const x of box.children) x.disabled = true;
        try {
          await post(`/api/build/${encodeURIComponent(rec.id)}/continue`, { text: o, ...pickFor(rec.id, inEffect('change', rec.app || null)) });
          await load();
        } catch (e) { for (const x of box.children) x.disabled = false; fail(e); }
      };
      box.appendChild(b);
    }
    return box;
  }

  function sessionLink(href) {
    const a = el('a', 'solo', 'Session \u203a');
    a.href = href;
    if (!native) { a.target = '_blank'; a.rel = 'noopener'; }
    return a;
  }

  function restoreActions(rec, dir, fail) {
    const box = el('div', 'acts');
    const b = el('button', '', 'Restore');
    b.type = 'button';
    let armed = null;
    b.onclick = async () => {
      if (!armed) {
        b.textContent = 'Restore?';
        b.classList.add('armed');
        armed = setTimeout(() => { armed = null; b.textContent = 'Restore'; b.classList.remove('armed'); }, 5000);
        return;
      }
      clearTimeout(armed);
      armed = null;
      b.textContent = 'Restoring';
      b.disabled = true;
      try {
        await post(`/api/build/${encodeURIComponent(rec.id)}/restore`, { app: dir });
        await pull();
        expanded = null;
        logKey = '';
        await load();
      } catch (e) { b.textContent = 'Restore'; b.classList.remove('armed'); b.disabled = false; fail(e); }
    };
    box.appendChild(b);
    return box;
  }

  async function readStream(id, signal, onFrame) {
    if (typeof ReadableStream === 'undefined' || typeof TextDecoder === 'undefined') throw new Error('no stream');
    const r = await askHost(`/api/build/${encodeURIComponent(id)}/stream`, { signal, cache: 'no-store' }, { keep: true });
    if (!r.ok || !r.body || !r.body.getReader) throw new Error(`stream answered ${r.status}`);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return false;
      const p = parseFrames(buf + dec.decode(value, { stream: true }));
      buf = p.rest;
      for (const f of p.frames) {
        if (f.t === 'end') { reader.cancel().catch(() => {}); return true; }
        onFrame(f);
      }
    }
  }

  function onStateFrame(id, f) {
    const cur = history.find((x) => x.id === id);
    if (cur && f.state && f.state !== cur.state) loadSoon();
  }

  function lineNode(line) {
    return el('div', line.kind === 'text' ? 't' : line.kind === 'result' ? (String(line.text).startsWith('Done') ? 'r' : 'f') : '', line.text);
  }

  function paintLive() {
    if (!live || !live.pre || !live.pre.isConnected) return;
    const pre = live.pre;
    const follow = !live.painted || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
    pre.textContent = '';
    if (!live.lines.length) { pre.textContent = live.failed ? 'Log unavailable' : live.done ? 'No log' : '…'; return; }
    groupTurns(live.lines).forEach((item, i) => {
      if (item.kind !== 'steps') { pre.appendChild(lineNode(item)); return; }
      const open = live.open.has(i);
      const b = el('button', `st${open ? ' open' : ''}`, stepsLabel(item));
      b.type = 'button';
      b.onclick = () => { if (open) live.open.delete(i); else live.open.add(i); paintLive(); };
      pre.appendChild(b);
      if (open) for (const t of item.lines) pre.appendChild(el('div', 'tl', t));
    });
    if (follow) pre.scrollTop = pre.scrollHeight;
    live.painted = true;
  }

  let paintDue = false;
  function paintLiveSoon() {
    if (paintDue) return;
    paintDue = true;
    requestAnimationFrame(() => { paintDue = false; paintLive(); });
  }

  async function fetchLog(id) {
    try {
      const r = await hostFetch(`/api/build/${encodeURIComponent(id)}/log?lines=80`);
      const j = await r.json();
      if (!live || live.id !== id) return;
      live.lines = Array.isArray(j.lines) ? j.lines : [];
      live.failed = false;
    } catch { if (live && live.id === id) live.failed = !live.lines.length; }
    if (live && live.id === id) { live.done = true; paintLive(); }
  }

  function pollLog(id) {
    fetchLog(id);
    const cur = history.find((x) => x.id === id);
    if (!cur || !isActive(cur)) return;
    live.poll = setInterval(() => {
      const c = history.find((x) => x.id === id);
      if (!live || live.id !== id || !c) return stopLog();
      fetchLog(id);
      if (!isActive(c)) { clearInterval(live.poll); live.poll = null; }
    }, POLL);
  }

  function watchLog(rec, pre) {
    if (live && live.id === rec.id && (live.ctrl || live.poll || !isActive(rec))) {
      live.pre = pre;
      live.painted = false;
      paintLive();
      return;
    }
    stopLog();
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    live = { id: rec.id, ctrl, lines: [], pre, open: new Set(), done: false, failed: false, painted: false, poll: null };
    const mine = live;
    readStream(rec.id, ctrl && ctrl.signal, (f) => {
      if (f.t === 'line') { mine.lines.push({ kind: f.kind, text: f.text }); paintLiveSoon(); }
      else if (f.t === 'state') onStateFrame(rec.id, f);
    }).then((ended) => {
      if (live !== mine) return;
      mine.ctrl = null;
      mine.done = true;
      paintLive();
      const cur = history.find((x) => x.id === rec.id);
      if (!ended && cur && isActive(cur)) pollLog(rec.id);
    }, () => {
      if (live !== mine || (ctrl && ctrl.signal.aborted)) return;
      mine.ctrl = null;
      pollLog(rec.id);
    });
  }

  function stopLog() {
    if (!live) return;
    if (live.ctrl) live.ctrl.abort();
    clearInterval(live.poll);
    live = null;
  }

  function syncPeeks(ids) {
    const want = ids.slice(0, PEEKS);
    for (const [id, p] of peeks) if (!want.includes(id)) { if (p.ctrl) p.ctrl.abort(); peeks.delete(id); }
    for (const id of want) if (!peeks.has(id)) startPeek(id);
  }

  function startPeek(id) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const p = { ctrl, text: '', due: false };
    peeks.set(id, p);
    const paint = () => {
      if (p.due) return;
      p.due = true;
      requestAnimationFrame(() => {
        p.due = false;
        for (const n of document.querySelectorAll('.live[data-live]')) if (n.dataset.live === id) n.textContent = p.text;
      });
    };
    readStream(id, ctrl && ctrl.signal, (f) => {
      if (f.t === 'line' && isLiveLine(f)) { p.text = f.text; paint(); }
      else if (f.t === 'state') onStateFrame(id, f);
    }).catch(() => {}).finally(() => { p.ctrl = null; });
  }

  async function goBack() {
    expanded = null;
    if (overApp && native) {
      try {
        const r = await native('shell.closeLog');
        if (r && r.closed) return;
      } catch {}
    }
    location.hash = '';
  }

  async function paintReload() {
    if (!overApp) return;
    let changed = false;
    try { changed = (await native('shell.appChanged')).changed === true; } catch {}
    $('appreload').hidden = !changed;
  }

  async function reloadApp() {
    $('appreload').disabled = true;
    try { await native('shell.reloadApp'); } catch {}
    $('appreload').disabled = false;
  }

  function paintBanner() {
    const rows = bannerRows(lastDeploy, { away: !!reach.kind(), sync: syncError });
    for (const box of [$('deploy'), $('logdeploy')]) {
      box.textContent = rows.map((r) => r[1]).join('\n');
      box.classList.toggle('bad', rows.some((r) => r[0] === 'bad'));
      box.hidden = !rows.length || (box.id === 'logdeploy' && !!route().dir);
    }
  }

  function renderDeploy() {
    clearTimeout(deployTimer);
    deployTimer = null;
    hostFetch('/api/deploy').then((r) => r.json()).then((d) => {
      lastDeploy = d;
      deployAt = Date.now();
      paintBanner();
      const i = d.install || {};
      if (i.state === 'running' || d.restart === 'waiting' || d.restart === 'restarting') deployTimer = setTimeout(renderDeploy, POLL);
    }, () => {
      clearTimeout(deployTimer);
      deployTimer = setTimeout(renderDeploy, reach.kind() ? POLL * 3 : POLL);
    }).catch(() => {});
  }

  let checks = null;
  function loadChecks() {
    hostFetch('/api/app-checks').then((r) => (r.ok ? r.json() : null)).then((b) => { checks = b; paintChecks(); }, paintChecks).catch(() => {});
  }

  function loadChecksHere() {
    const r = route();
    if (r.page === 'log' && !r.dir && !overApp) loadChecks();
  }

  function paintChecks() {
    const box = $('logchecks');
    const r = route();
    const card = r.page === 'log' && !r.dir && !overApp ? checksCard(checks, APPS) : null;
    box.textContent = '';
    box.hidden = !card;
    if (!card) return;
    box.appendChild(el('div', 'ct', card.title));
    for (const row of card.rows) {
      const line = el('div', 'crow');
      const what = el('div', 'cwhat');
      what.appendChild(el('b', '', row.name));
      if (row.summary) what.appendChild(el('span', '', row.summary));
      line.appendChild(what);
      const fix = el('button', 'cfix', 'Fix');
      fix.type = 'button';
      fix.dataset.app = row.app;
      fix.setAttribute('aria-label', `Fix ${row.name}`);
      fix.onclick = () => fixApp(row);
      fix.toggleAttribute('inert', !current);
      line.appendChild(fix);
      box.appendChild(line);
    }
  }

  async function fixApp(row) {
    const key = draftKey('log', row.app);
    const draft = await readDraft(key);
    if (!draft) writeDraft(key, { text: row.request, unsure: false });
    else if (draft.text.trim() !== row.request) toast('Send or clear what you have typed first');
    location.hash = `#log/${row.app}`;
  }

  function openComposer(mode) {
    const c = $('composer');
    c.dataset.mode = mode;
    c.hidden = false;
    $('scrim').hidden = mode !== 'home';
    const t = $('text');
    t.placeholder = mode === 'home' ? 'Describe your app' : 'Describe your change';
    takePlace(draftKey(mode, route().dir));
    grow();
    updateComposer(route().dir);
    paintMac();
    if (mode === 'home') t.focus();
    paintHint();
  }

  function closeComposer() {
    const c = $('composer');
    if (c.hidden) return;
    keepDraft();
    unlocked = null;
    c.hidden = true;
    $('scrim').hidden = true;
    $('cerr').hidden = true;
    paintMac();
    if (reloadDue && !drafting()) location.reload();
    paintHint();
  }

  const rawAction = (dir) => (dir ? composerAction(history, dir, queue) : yoloAction(history, queue));
  const logAction = (dir) => sendChoice(rawAction(dir), sendTo, dir);

  const isHome = () => $('composer').dataset.mode === 'home';
  const appsInYolo = () => (isHome() ? queue.appsLocked === true : appsInside(history, queue, route().dir, APPS));
  const isYolo = () => (isHome() ? queue.appsLocked === true : editsYolo(history, queue, route().dir, APPS, logAction(route().dir)));
  const isLocked = () => isYolo() && !(unlocked && unlocked.key === place);

  function paintLock() {
    const c = $('composer');
    const lock = $('lock');
    const on = !c.hidden && isLocked();
    const opened = !on && !lock.hidden;
    lock.hidden = !on;
    c.querySelector('form').hidden = on;
    c.querySelector('.chips').hidden = on;
    $('cthumbs').toggleAttribute('inert', on);
    if (opened) grow();
    if (!on) return;
    const text = $('text').value.trim();
    const what = lock.querySelector('.w');
    lock.disabled = !native || !!reach.kind();
    lock.querySelector('.go').hidden = lock.disabled;
    what.textContent = native ? text || placeholder(route().dir, true) : YOLO_FROM_PHONE;
    what.classList.toggle('old', !!text);
  }

  function relock() {
    unlocked = null;
    paintLock();
  }

  async function openLock() {
    if (unlocking || reach.kind()) return false;
    const key = place;
    let got = null;
    unlocking = true;
    $('cerr').hidden = true;
    try { got = await askUnlock(appsInYolo()); } catch (e) {
      if (e.message !== 'cancelled' && place === key) showErr(e.message);
    }
    unlocking = false;
    if (!got || place !== key) return false;
    unlocked = { key, ...got };
    updateComposer(route().dir);
    $('text').focus();
    return true;
  }

  function placeholder(dir, locked = false) {
    if (isHome()) return 'Describe your app';
    const a = logAction(dir);
    const yolo = isYolo() && !appsInYolo();
    if (a.kind === 'hold') return 'Add to this run';
    if (a.kind === 'continue' && history.some((r) => r.id === a.id && r.state === 'asking')) return 'Answer';
    if (dir ? a.kind === 'queue' : yoloWaits(history, queue)) return yolo ? 'Queue the next change to Yolo' : 'Queue the next change';
    if (yolo) return locked ? 'Make changes to Yolo' : 'Describe a change to Yolo';
    return 'Describe your change';
  }

  function updateComposer(dir) {
    const c = $('composer');
    if (c.hidden) return;
    $('text').placeholder = placeholder(dir);
    paintLock();
    paintSend();
    paintChips();
    if (dir && !bp.loaded.has(dir)) loadAppPrefs(dir).then(paintChips);
  }

  function grow() {
    const t = $('text');
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, window.innerHeight * 0.4)}px`;
  }

  function showErr(msg) {
    const e = $('cerr');
    e.textContent = msg;
    e.hidden = false;
  }

  async function submit(ev) {
    ev.preventDefault();
    const t = $('text');
    if (!t.value.trim() || uploading() || reach.kind() || isLocked()) return;
    if (sending) { toast(STILL_SENDING); return; }
    if (isYolo() && Date.now() >= unlocked.until && !(await openLock())) return;
    const text = t.value.trim();
    const from = place;
    let used = unlocked;
    const inApps = appsInYolo();
    const doubt = unsure;
    const home = $('composer').dataset.mode === 'home';
    const dir = route().dir;
    const { agent, model, effort } = sendPick();
    const pick = { agent, model, effort };
    const to = sendTo;
    const ask = askFor(dir);
    const level = onceReview ? { review: onceReview } : {};
    const ids = attachIds();
    const attach = ids.length ? { attach: ids } : {};
    sending = true;
    postingAt = from;
    refusal = '';
    keepDraft();
    $('cerr').hidden = true;
    let slowly = null;
    const watchSlow = (on) => {
      clearTimeout(slowly);
      slow = false;
      if (on) slowly = setTimeout(() => { slow = true; paintMac(); }, REACH.slow);
      paintMac();
    };
    const again = async () => {
      if (place !== from || $('composer').hidden) throw new Error(NEEDS_FACE_ID);
      watchSlow(false);
      const got = await askUnlock(inApps);
      used = { key: from, ...got };
      if (place === from) unlocked = used;
      watchSlow(true);
      return got;
    };
    const say = (path, body) => postAsked(path, used ? { ...body, unlock: used.proof } : body, again);
    watchSlow(true);
    let sent = 'yes';
    let failed = null;
    try {
      if (!current) await load();
      if (home) await say('/api/build', { request: text, agent, model, effort, ask, ...level, ...attach });
      else {
        const a = sendChoice(rawAction(dir), to, dir);
        const app = dir ? { app: dir } : {};
        if (a.kind === 'continue') await say(`/api/build/${encodeURIComponent(a.id)}/continue`, { text, ...pickFor(a.id, pick), ...attach });
        else if (a.kind === 'hold') await say('/api/queue', { text, ...app, build: a.id, ...pickFor(a.id, pick), ...attach });
        else await say('/api/queue', { text, ...app, agent, model, effort, ask, ...level, ...attach });
      }
    } catch (e) {
      failed = e;
      sent = e.sent || 'no';
    }
    clearTimeout(slowly);
    slow = false;
    postingAt = null;
    const here = place === from && !$('composer').hidden;
    const cancelled = !!failed && failed.message === 'cancelled';
    const why = failed && !failed.sent && !cancelled ? failed.message : '';
    if (sent !== 'no' && unlocked === used) unlocked = null;
    if (failed && !here && !cancelled) toast(why ? `${NOT_SENT}: ${why}` : failed.message);
    await settleDraft(from, text, { sent, doubt, why });
    if (sent === 'yes' && place === from) {
      once = { ...NO_CHOICE };
      onceReview = null;
      sendTo = 'run';
      clearAtts();
    }
    grow();
    if (sent === 'yes' && home && here) closeComposer();
    paintMac();
    if (sent !== 'no') await load();
    sending = false;
    updateComposer(route().dir);
    paintMac();
  }

  function edgeSwipe() {
    const log = $('log');
    let start = null;
    document.addEventListener('touchstart', (ev) => {
      if (ev.touches.length !== 1 || edit || overApp) return;
      const t = ev.touches[0];
      if (ev.target.closest('#composer,#settings,#sscrim,#appopts,#menu,#mscrim,#briefsheet,#macsheet')) return;
      const page = route().page;
      if (!atSwipeEdge(page, t.clientX, window.innerWidth, EDGE)) return;
      const onLog = page === 'log';
      start = { x: t.clientX, y: t.clientY, onLog, moved: false, dx: 0 };
    }, { passive: true });
    document.addEventListener('touchmove', (ev) => {
      if (!start) return;
      const t = ev.touches[0];
      const dx = start.onLog ? t.clientX - start.x : start.x - t.clientX;
      const dy = Math.abs(t.clientY - start.y);
      if (!start.moved) {
        if (dy > 12 && dy > dx) { start = null; return; }
        if (dx < 8) return;
        start.moved = true;
        log.classList.remove('anim');
        if (!start.onLog) log.classList.add('open');
      }
      ev.preventDefault();
      start.dx = dx;
      log.style.transform = start.onLog
        ? `translateX(${Math.max(0, dx)}px)`
        : `translateX(${Math.max(0, window.innerWidth - dx)}px)`;
    }, { passive: false });
    const end = () => {
      if (!start) return;
      const s = start;
      start = null;
      if (!s.moved) return;
      log.classList.add('anim');
      if (s.onLog && s.dx >= SWIPE) { expanded = null; location.hash = ''; return; }
      log.style.transform = '';
      if (s.onLog) return;
      if (s.dx >= SWIPE) {
        location.hash = '#log';
      } else {
        log.classList.remove('open');
      }
    };
    document.addEventListener('touchend', end);
    document.addEventListener('touchcancel', end);
  }

  const readyActs = () => document.querySelector('#entries .acts[data-ready]');

  function hintNow() {
    if (!settled) return null;
    const c = $('composer');
    return nextHint({
      seen, page: route().page, apps: APPS, history, edit, away: !!reach.kind(),
      composing: !c.hidden && c.dataset.mode === 'home', acts: !!readyActs(), shell: !!native,
    });
  }

  function hintAnchor(id) {
    if (id === 'plus') return document.querySelector('#grid .tile.plus .ic');
    if (id === 'build') return document.querySelector('#grid .ring');
    if (id === 'ready') return readyActs();
    return null;
  }

  function placeHint(id) {
    const tip = $('hint');
    $('around').hidden = id !== 'around';
    if (id === 'around') { tip.hidden = true; return true; }
    const a = hintAnchor(id);
    if (!a) { tip.hidden = true; return false; }
    tip.textContent = HINTS[id];
    tip.hidden = false;
    const r = a.getBoundingClientRect();
    const mid = r.left + r.width / 2;
    if (mid < 0 || mid > window.innerWidth || r.top < 0 || r.bottom + 60 > window.innerHeight) { tip.hidden = true; return false; }
    const left = Math.max(12, Math.min(mid - 28, window.innerWidth - tip.offsetWidth - 12));
    tip.style.left = `${left}px`;
    tip.style.top = `${r.bottom + 12}px`;
    tip.style.setProperty('--ax', `${Math.max(10, Math.min(mid - left - 6, tip.offsetWidth - 22))}px`);
    return true;
  }

  function paintHint() {
    clearTimeout(hintTimer);
    hintTimer = null;
    const id = hintNow();
    if (id && id === shown && placeHint(id)) return;
    shown = null;
    $('hint').hidden = true;
    $('around').hidden = true;
    if (id) hintTimer = setTimeout(() => { const now = hintNow(); if (now && placeHint(now)) shown = now; }, 350);
  }

  function dismissHint(ev) {
    if (!shown) return;
    if (ev && ev.type === 'pointerdown' && ev.target.closest && ev.target.closest('#around')) return;
    const id = shown;
    seen.push(id);
    shown = null;
    $('hint').hidden = true;
    $('around').hidden = true;
    prefGet('hints').then((v) => {
      let stored = [];
      try { stored = JSON.parse(v || '[]'); } catch {}
      if (!Array.isArray(stored)) stored = [];
      seen = [...new Set([...stored, ...seen])];
      prefSet('hints', JSON.stringify(seen));
    });
  }

  function onRoute(animate = true) {
    const r = route();
    $('home').setAttribute('aria-hidden', r.page === 'log');
    expanded = r.page === 'log' && r.build ? `${r.build}:req` : null;
    once = { ...NO_CHOICE };
    onceReview = null;
    sendTo = 'run';
    unlocked = null;
    clearAtts();
    closeSettings();
    showPage(r.page, animate);
    renderLog();
    renderDeploy();
    paintChecks();
    loadChecksHere();
  }

  async function boot() {
    await resolveOrigin();
    try { order = JSON.parse((await prefGet('order')) || '[]'); if (!Array.isArray(order)) order = []; } catch { order = []; }
    try { seen = JSON.parse((await prefGet('hints')) || '[]'); if (!Array.isArray(seen)) seen = []; } catch { seen = []; }
    await loadBuildPrefs();
    await Promise.all(APPS.map((a) => loadAppPrefs(a.dir)));
    bootChips();
    document.addEventListener('pointerdown', dismissHint, true);
    $('around').querySelector('button').onclick = dismissHint;
    gridTouch();
    edgeSwipe();
    $('text').addEventListener('input', () => { grow(); draftTyped(); updateComposer(route().dir); });
    $('text').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); $('composer').querySelector('form').requestSubmit(); }
    });
    $('composer').addEventListener('submit', submit);
    $('lock').onclick = openLock;
    $('scrim').onclick = closeComposer;
    bootSettings();
    loadReview();
    loadMerge();
    bootBrief();
    bootMac();
    window.addEventListener('hashchange', () => onRoute(true));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { keepDraft(); saveSeen(); reach.pause(); return; }
      reach.resume();
      load();
      loadReview();
      paintPair();
    });
    window.addEventListener('yolo:updated', () => load());
    window.addEventListener('yolo:left', relock);
    window.addEventListener('yolo:app', paintReload);
    window.addEventListener('yolo:refused', (ev) => reach.refused(ev.detail.error));
    window.addEventListener('yolo:synced', (ev) => { if (drafting()) { ev.preventDefault(); reloadDue = true; } });
    $('appreload').onclick = reloadApp;
    paintReload();
    renderGrid();
    onRoute(false);
    await load();
  }

  boot();
})();
