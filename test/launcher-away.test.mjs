import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, fakeMac, openLauncher } from './launcher-page.mjs';

const AWAY = "Can't reach your Mac";
const LIMIT = 6000;
const APPS = [{ dir: 'tuner', name: 'Tuner' }, { dir: 'timer', name: 'Timer' }];
const NOON = new Date(2026, 0, 15, 12).getTime();
const AT = new Date(NOON).toISOString();
const build = (o = {}) => ({ id: 'dial-1a2b', slug: 'dial', app: 'tuner', apps: ['tuner'], request: 'a dial', state: 'pending', by: 'solo', at: AT, changes: [], touched: ['host'], preview: ['/preview/dial-1a2b/a/tuner/'], ...o });

function setup({ mac: macOpts, ...page } = {}) {
  const time = clock(NOON);
  const mac = fakeMac({ ...macOpts, clock: time });
  return { mac, time, wait: time.wait, until: time.until, open: (more = {}) => openLauncher(mac, { apps: APPS, ...page, ...more }) };
}

test('home: the line shows after 6 seconds of silence, opens the steps, and goes by itself', async () => {
  const { mac, open, wait, until } = setup();
  mac.mode = 'silent';
  const l = open();
  await wait(LIMIT - 100);
  assert.equal(l.line(), null, 'not yet');
  await wait(200);
  assert.equal(l.line(), AWAY);
  assert.ok(l.doc.body.classList.contains('away'));
  l.doc.querySelector('#grid .plus').click();
  assert.equal(l.$('composer').hidden, true, '+ opens no text box');
  assert.equal(l.$('macsheet').hidden, false, '+ opens the steps');
  assert.equal(l.$('mactitle').textContent, AWAY);
  assert.deepEqual(l.$('macsteps').children.map((li) => li.querySelector('b').textContent), ['1', '2', '3']);
  assert.equal(l.$('macretry').hidden, false);
  l.doc.querySelector('#grid .app').click();
  assert.deepEqual(l.loads, ['/a/timer/'], 'apps still open');
  mac.mode = 'up';
  await until(() => !l.line());
  assert.equal(l.$('mactitle').textContent, 'Your Mac is back');
  await until(() => l.$('macsheet').hidden);
  assert.ok(!l.doc.body.classList.contains('away'));
});

test('a slow connection shows no line', async () => {
  const { mac, time, open, wait, until } = setup({ mac: { history: [build()] } });
  mac.delay = 4000;
  const l = open({ hash: '#log' });
  let shown = 0;
  time.set(() => { if (l.note() || l.line()) shown++; }, 50, 50);
  await until(() => l.entries().includes('a dial'));
  await wait(LIMIT * 2);
  assert.equal(shown, 0);
});

test('a log: the line sits by the text box, which is off with its text kept, and works again after', async () => {
  const { mac, open, until } = setup({ mac: { history: [build()] } });
  for (const hash of ['#log', '#log/tuner', '#log/tuner/dial-1a2b']) {
    mac.mode = 'up';
    const l = open({ hash });
    await until(() => l.entries().includes('a dial'));
    if (hash === '#log') await l.unlock();
    l.type('bigger numbers');
    assert.equal(l.$('text').disabled, false);
    mac.mode = 'silent';
    l.show(false);
    l.show(true);
    await until(() => l.note());
    assert.equal(l.note(), AWAY);
    assert.equal(l.$('text').disabled, true);
    assert.equal(l.$('text').value, 'bigger numbers');
    assert.ok(l.$('send').disabled && l.$('cmodel').off && l.$('cattach').off);
    l.send();
    l.$('cline').click();
    assert.equal(l.$('macsheet').hidden, false);
    mac.mode = 'up';
    await until(() => !l.note());
    assert.equal(l.$('text').disabled, false);
    assert.equal(l.$('text').value, 'bigger numbers');
    assert.ok(!l.$('send').disabled && !l.$('cmodel').off);
    l.close();
  }
  assert.deepEqual(mac.sent, []);
});

test('a page left open and not touched finds out by itself that the Mac is gone, and that it is back', async () => {
  for (const hash of ['', '#log', '#log/tuner/dial-1a2b']) {
    const { mac, open, wait, until } = setup({ mac: { history: [build()] } });
    const l = open({ hash });
    const said = () => l.line() || l.note();
    await until(() => mac.got.includes('GET /api/history'));
    if (hash) await until(() => l.entries().includes('a dial'));
    if (hash === '#log') await l.unlock();
    if (hash) l.type('bigger numbers');
    await wait(60000);
    assert.equal(said(), null);
    mac.mode = 'silent';
    await wait(17000);
    assert.equal(said(), AWAY, hash || 'home');
    if (hash) {
      assert.equal(l.$('text').disabled, true);
      assert.equal(l.$('text').value, 'bigger numbers');
      if (hash.endsWith('1a2b')) assert.ok(l.button('Drop').off, 'Drop is off');
    }
    mac.mode = 'up';
    await wait(6000);
    assert.equal(said(), null);
    l.close();
  }
});

test('a page nobody touches asks the Mac one small question every 10 seconds, and none while hidden', async () => {
  const { mac, open, wait } = setup({ mac: { history: [build()] } });
  const l = open({ hash: '#log' });
  await wait(1000);
  mac.got.length = 0;
  await wait(60000);
  assert.deepEqual(mac.got, Array(6).fill('HEAD /api/apps'));
  l.show(false);
  mac.got.length = 0;
  await wait(600000);
  assert.deepEqual(mac.got, []);
  l.show(true);
  await wait(1000);
  mac.got.length = 0;
  await wait(60000);
  assert.deepEqual(mac.got, Array(6).fill('HEAD /api/apps'), 'and again once it is back');
});

test('a connection that drops for 3 seconds shows no line on a page nobody touches', async () => {
  const { mac, time, open, wait, until } = setup({ mac: { history: [build()] } });
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('a dial'));
  let shown = 0;
  time.set(() => { if (l.note()) shown++; }, 50, 50);
  for (let i = 0; i < 40; i++) {
    await wait(10250);
    mac.mode = 'silent';
    await wait(3000);
    mac.mode = 'up';
  }
  await wait(10000);
  assert.equal(shown, 0);
});

test('the log of an app that is open has the line too', async () => {
  const { mac, open, until } = setup();
  mac.mode = 'silent';
  const l = open({ hash: '#log/tuner', over: true });
  await until(() => l.note());
  assert.equal(l.note(), AWAY);
  assert.ok(l.entries().includes("Can't show builds until your Mac answers"));
  assert.ok(!l.entries().includes('Nothing yet'));
});

test('a send with the Mac gone never leaves the phone, says so, and the text goes when it is sent again', async () => {
  const { mac, open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  l.type('bigger numbers');
  await wait(65000);
  mac.mode = 'silent';
  l.send();
  await until(() => l.note() === 'Still sending');
  await until(() => l.note() === `${AWAY} / Not sent`);
  assert.equal(l.$('text').value, 'bigger numbers');
  assert.equal(l.$('cerr').hidden, true, 'said once');
  assert.deepEqual(mac.got.filter((g) => g.startsWith('POST')), []);
  assert.deepEqual(JSON.parse(l.prefs['draft.app.tuner']), { text: 'bigger numbers', unsure: false });
  mac.mode = 'up';
  await until(() => !l.note());
  l.send();
  await until(() => mac.sent.length);
  assert.equal(mac.sent[0].body.text, 'bigger numbers');
  await until(() => l.$('text').value === '');
  await until(() => !('draft.app.tuner' in l.prefs));
  assert.equal(l.note(), null);
});

test('a send the Mac took without answering may have been sent, also after Yolo was closed', async () => {
  const { mac, open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  mac.mode = 'dies on send';
  l.type('bigger numbers');
  l.send();
  await until(() => l.note() === `${AWAY} / This may not have been sent`);
  assert.equal(mac.sent.length, 1);
  l.close();
  mac.mode = 'up';
  const again = open({ hash: '#log/tuner', prefs: l.prefs });
  await until(() => again.note());
  assert.equal(again.note(), 'This may not have been sent / Check the log before you send it again.');
  assert.equal(again.$('text').value, 'bigger numbers');
  again.type('');
  again.send();
  await wait(10);
  assert.equal(mac.sent.length, 1);
});

test('an answer from the Mac that says no is shown as before', async () => {
  const { mac, open, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  mac.answer = { ok: false, error: 'the queue is full' };
  l.type('bigger numbers');
  l.send();
  await until(() => !l.$('cerr').hidden);
  assert.equal(l.$('cerr').textContent, 'the queue is full');
  assert.equal(l.$('text').value, 'bigger numbers');
  assert.equal(l.note(), null);
});

test('typed text stays with its place through a reload and a visit elsewhere', async () => {
  const { open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  l.type('for the tuner');
  await l.go('#log/timer');
  assert.equal(l.$('text').value, '');
  l.type('for the timer');
  await l.go('#log');
  assert.equal(l.$('text').value, '');
  await l.go('');
  l.doc.querySelector('#grid .plus').click();
  await wait(5);
  assert.equal(l.$('text').value, '');
  l.type('a new app');
  l.say('pagehide');
  l.close();
  const again = open({ prefs: l.prefs });
  await until(() => again.doc.querySelector('#grid .plus'));
  again.doc.querySelector('#grid .plus').click();
  await until(() => again.$('text').value === 'a new app');
  await again.go('#log/tuner');
  await until(() => again.$('text').value === 'for the tuner');
  await again.go('#log/timer');
  await until(() => again.$('text').value === 'for the timer');
  again.type('');
  await again.go('#log');
  assert.ok(!('draft.app.timer' in again.prefs));
});

test('the last log is on the phone: shown with its time when the Mac is away, its buttons off', async () => {
  const history = [build(), build({ id: 'ring-3c4d', slug: 'ring', app: 'timer', apps: ['timer'], request: 'a ring', state: 'building', started: AT }), build({ id: 'old-5e6f', slug: 'old', state: 'merged', request: 'an old one' })];
  const { mac, open, until } = setup({ mac: { history } });
  const first = open({ hash: '#log' });
  await until(() => first.prefs['log.saved']);
  first.close();
  mac.mode = 'silent';
  const l = open({ hash: '#log/tuner/dial-1a2b', prefs: first.prefs });
  await until(() => l.entries().includes('an old one'));
  assert.ok(l.button('Merge').off && l.button('Drop').off, 'off before the Mac has answered');
  await until(() => l.note());
  assert.ok(l.doc.querySelector('#entries .acts a').off, 'Preview');
  assert.equal(l.button('Merge').click(), false);
  assert.match(l.$('maclast').textContent, /^Last answered today at /);
  await l.go('#log');
  assert.match(l.entries(), /Building when last seen at /);
  await l.go('');
  const ring = l.doc.querySelector('#grid .ring');
  assert.ok(ring.classList.contains('still'));
  assert.equal(l.doc.querySelector('#grid .clk').textContent, '');
  mac.mode = 'up';
  await until(() => !l.line());
  await until(() => /^\d+:\d\d$/.test(l.doc.querySelector('#grid .clk').textContent));
  assert.ok(!l.doc.querySelector('#grid .ring').classList.contains('still'));
  await l.go('#log/tuner/dial-1a2b');
  assert.ok(!l.button('Merge').off);
});

test('a button tapped as the Mac goes away says what happened to the tap', async () => {
  const { mac, open, wait, until } = setup({ mac: { history: [build()] } });
  const l = open({ hash: '#log/tuner/dial-1a2b' });
  const drop = async () => {
    await until(() => l.button('Drop') && !l.button('Drop').off);
    l.button('Drop').click();
    l.button('Drop?').click();
    await until(() => l.note() === AWAY);
    return until(() => l.doc.querySelectorAll('#entries .err').map((e) => e.textContent).join(''));
  };
  mac.mode = 'dies on send';
  assert.equal(await drop(), `This may not have gone through. ${AWAY}.`);
  mac.mode = 'up';
  await until(() => !l.note());
  await wait(5000);
  mac.mode = 'silent';
  assert.equal(await drop(), `Didn't go through. ${AWAY}.`);
  assert.equal(mac.sent.length, 1);
});

test('a stopped host is named, except in the minute after a merge', async () => {
  const { mac, time, open, wait, until } = setup();
  mac.stop();
  const l = open();
  await until(() => l.line());
  assert.equal(l.line(), "Yolo isn't running on your Mac");
  l.close();
  mac.start();
  const m = open({ hash: '#log' });
  await until(() => m.entries().includes('No builds yet'));
  m.store.set('merged', String(time.now()));
  mac.stop();
  m.show(false);
  m.show(true);
  await wait(LIMIT * 2);
  assert.equal(m.note(), null, 'the restart is under way');
  mac.start();
  await wait(LIMIT);
  assert.equal(m.note(), null);
});

test('the wrong key ends every request at once and shows on the line', async () => {
  const { mac, open, wait, until } = setup({ sync: async () => { throw new Error('This is not your Mac'); } });
  mac.mode = 'silent';
  const l = open({ hash: '#log/tuner' });
  await until(() => mac.got.length);
  l.say('yolo:refused', { error: 'This is not your Mac' });
  assert.equal(l.note(), 'This is not your Mac');
  l.$('cline').click();
  assert.match(l.$('macsteps').textContent, /npm run install-phone/);
  assert.equal(l.$('macsteps').querySelectorAll('code').length, 1);
  const asked = mac.got.length;
  await until(() => mac.got.length > asked);
  l.say('yolo:refused', { error: 'This is not your Mac' });
  await wait(LIMIT);
  assert.equal(l.note(), 'This is not your Mac', 'asking again does not turn it into silence');
});

test('Fix fills the text box of that app only, and does not replace what is there', async () => {
  const { mac, open, until } = setup();
  mac.checks = { apps: APPS.map((a) => ({ app: a.dir, summary: '1 rule', request: `Bring ${a.dir} up to the current app rules` })) };
  const l = open({ hash: '#log', prefs: { 'draft.app.timer': '{"text":"mine"}' } });
  const fix = (dir) => until(() => l.doc.querySelectorAll('.cfix').find((b) => b.dataset.app === dir && !b.off));
  const tuner = await fix('tuner');
  await l.unlock();
  l.type('for yolo');
  tuner.click();
  await until(() => l.$('text').value === 'Bring tuner up to the current app rules');
  assert.equal(l.place.hash, '#log/tuner');
  await l.go('#log');
  await until(() => l.$('text').value === 'for yolo');
  (await fix('timer')).click();
  await until(() => l.$('text').value === 'mine');
  assert.equal(l.$('toast').textContent, 'Send or clear what you have typed first');
  assert.deepEqual(mac.sent, []);
});

const MAYBE = 'This may not have been sent / Check the log before you send it again.';
const running = () => build({ state: 'building', started: AT });

test('a second try that does not go out leaves the warning about the first', async () => {
  const { mac, open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  l.type('bigger numbers');
  mac.mode = 'dies on send';
  l.send();
  await until(() => l.note()?.startsWith(AWAY));
  mac.mode = 'up';
  await until(() => l.note() === MAYBE);
  await wait(5000);
  mac.mode = 'silent';
  l.send();
  await until(() => l.note()?.startsWith(AWAY));
  assert.equal(l.note(), `${AWAY} / This may not have been sent`);
  assert.equal(mac.got.filter((g) => g.startsWith('POST')).length, 1, 'the second try did not go out');
  mac.mode = 'up';
  await until(() => l.note() === MAYBE);
  mac.answer = { ok: false, error: 'the queue is full' };
  l.send();
  await until(() => !l.$('cerr').hidden);
  assert.equal(l.note(), MAYBE);
  assert.equal(JSON.parse(l.prefs['draft.app.tuner']).unsure, true);
  mac.answer = null;
  l.send();
  await until(() => l.$('text').value === '');
  await wait(100);
  assert.equal(l.note(), null);
});

test('a send while the log loads goes out as it was tapped, wherever the owner goes next', async () => {
  for (const to of ['', '#log/timer', '#log/tuner']) {
    const { mac, open, wait, until } = setup({ mac: { history: [running()] } });
    const l = open({ hash: '#log/tuner' });
    await until(() => l.entries().includes('a dial'));
    mac.mode = 'silent';
    l.show(false);
    l.show(true);
    await until(() => l.note());
    mac.mode = 'up';
    await until(() => { mac.delay = l.note() ? 0 : 3000; return !l.note(); });
    const pick = (chip, label) => { l.$(chip).click(); l.$('menu').querySelectorAll('button').find((b) => b.textContent === label).click(); };
    pick('cto', 'Queue as the next change');
    pick('ceffort', 'Low');
    l.type('bigger numbers');
    l.send();
    await l.go(to);
    await until(() => mac.sent.length);
    assert.equal(mac.sent[0].url, '/api/queue');
    const { text, app, build: into, effort } = mac.sent[0].body;
    assert.deepEqual({ text, app, into, effort }, { text: 'bigger numbers', app: 'tuner', into: undefined, effort: 'low' }, to);
    await wait(10000);
    assert.equal(mac.sent.length, 1);
    assert.ok(!('draft.app.tuner' in l.prefs));
  }
});

test('a send that fails after the owner left its log is said, and the reason is there on return', async () => {
  const { mac, open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  for (const to of ['#log/timer', '']) {
    mac.answer = { ok: false, error: 'the queue is full' };
    mac.delay = 2000;
    l.type('bigger numbers');
    l.send();
    await l.go(to);
    await until(() => !l.$('toast').hidden);
    assert.equal(l.$('toast').textContent, 'Not sent: the queue is full');
    await wait(3000);
    await l.go('#log/tuner');
    await until(() => l.$('text').value === 'bigger numbers');
    assert.equal(l.$('cerr').hidden, false);
    assert.equal(l.$('cerr').textContent, 'the queue is full');
  }
  mac.delay = 0;
  await wait(5000);
  const asked = mac.got.length;
  mac.mode = 'silent';
  l.send();
  await l.go('#log/timer');
  await until(() => !l.$('toast').hidden);
  assert.ok(!mac.got.slice(asked).some((g) => g.startsWith('POST')));
  assert.equal(l.$('toast').textContent, `Didn't go through. ${AWAY}.`);
  assert.equal(l.note(), AWAY);
  await l.go('#log/tuner');
  await until(() => l.$('text').value === 'bigger numbers');
  assert.equal(l.note(), `${AWAY} / Not sent`);
});

test('only the log a send came from speaks of it', async () => {
  const { mac, open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  mac.delay = 5000;
  l.type('bigger numbers');
  l.send();
  await until(() => l.note() === 'Still sending');
  await l.go('#log/timer');
  l.type('for the timer');
  assert.equal(l.note(), null);
  await l.go('#log/tuner');
  assert.equal(l.note(), 'Still sending');
  await until(() => l.$('text').value === '');
  await l.go('#log/timer');
  await wait(100);
  assert.equal(l.$('text').value, 'for the timer');
  assert.equal(l.note(), null);
  assert.equal(JSON.parse(l.prefs['draft.app.timer']).unsure, false);
});

test('text the phone will not save stays while Yolo is open, and holds back a reload', async () => {
  const prefs = new Proxy({ 'draft.app.tuner': '{"text":"older"}' }, { set() { throw new Error('too long'); } });
  const { open, wait, until } = setup();
  const l = open({ hash: '#log/tuner', prefs });
  await until(() => l.$('text').value === 'older');
  l.type('older and much longer');
  await l.go('#log/timer');
  l.say('yolo:synced');
  await wait(20000);
  assert.deepEqual(l.loads, []);
  await l.go('#log/tuner');
  assert.equal(l.$('text').value, 'older and much longer');
});

test('a desktop browser does not reload over text typed in another log', async () => {
  const { mac, open, wait, until } = setup({ mac: { history: [running()] } });
  const l = open({ hash: '#log/tuner', desktop: true });
  await until(() => l.entries().includes('a dial'));
  l.type('for the tuner');
  await l.go('#log/timer');
  mac.history = [build({ state: 'merged', apps: ['tuner', 'new-one'] })];
  await wait(20000);
  assert.deepEqual(l.loads, []);
  await l.go('#log/tuner');
  await until(() => l.$('text').value === 'for the tuner');
  l.type('');
  await wait(1000);
  l.show(false);
  l.show(true);
  await until(() => l.loads.length);
  assert.deepEqual(l.loads, ['reload']);
});

test('the app rules card and its Fix outlast an outage, and Fix keeps a warning', async () => {
  const { mac, open, until } = setup();
  mac.checks = { apps: [{ app: 'tuner', summary: '1 rule', request: 'Bring tuner up to the current app rules' }] };
  const l = open({ hash: '#log' });
  const fix = () => l.doc.querySelector('.cfix');
  await until(() => fix() && !fix().off);
  fix().click();
  await until(() => l.$('text').value);
  mac.mode = 'dies on send';
  l.send();
  await until(() => l.note()?.startsWith(AWAY));
  await l.go('#log');
  await until(() => fix());
  assert.ok(fix().off);
  mac.mode = 'up';
  await until(() => fix() && !fix().off);
  fix().click();
  await until(() => l.note() === MAYBE);
  l.close();
  mac.mode = 'silent';
  const late = open({ hash: '#log' });
  await until(() => late.note());
  assert.equal(late.doc.querySelector('.cfix'), null);
  mac.mode = 'up';
  await until(() => late.doc.querySelector('.cfix'));
});

test('a tap between the buttons of a build does not close it', async () => {
  const { open, until } = setup({ mac: { history: [build()] } });
  const l = open({ hash: '#log/tuner/dial-1a2b' });
  await until(() => l.button('Merge'));
  l.doc.querySelector('#entries .acts').click();
  assert.ok(l.button('Merge'));
});

test('text changed while a send is on its way: a failed send comes back, a good one takes only its own part', async () => {
  for (const [next, back] of [['', 'first text'], ['second text', 'first text\nsecond text']]) {
    for (const [mode, says] of [['silent', 'Not sent'], ['dies on send', 'This may not have been sent']]) {
      const { mac, open, wait, until } = setup();
      const l = open({ hash: '#log/tuner' });
      await until(() => l.entries().includes('Nothing yet'));
      if (mode === 'silent') await wait(5000);
      mac.mode = mode;
      l.type('first text');
      l.send();
      await wait(1000);
      l.type(next);
      await until(() => l.note()?.startsWith(AWAY));
      assert.equal(l.note(), `${AWAY} / ${says}`);
      assert.equal(l.$('text').value, back);
      assert.equal(JSON.parse(l.prefs['draft.app.tuner']).text, back);
    }
  }
  const { mac, open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  mac.delay = 2000;
  l.type('bigger numbers');
  l.send();
  await wait(500);
  l.type('bigger numbers and red');
  await until(() => l.$('text').value === 'and red');
  assert.equal(l.note(), null);
});

test('send in another log says that one is still on its way', async () => {
  const { mac, open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  mac.delay = 5000;
  l.type('bigger numbers');
  l.send();
  assert.equal(l.$('send').disabled, true);
  await l.go('#log/timer');
  l.type('for the timer');
  assert.equal(l.$('send').disabled, false);
  l.send();
  assert.equal(l.$('toast').textContent, 'Still sending');
  await until(() => mac.sent.length && !('draft.app.tuner' in l.prefs));
  await until(() => !l.$('send').disabled);
  assert.equal(l.$('text').value, 'for the timer');
  l.send();
  await until(() => mac.sent.length === 2);
  assert.equal(mac.sent[1].body.text, 'for the timer');
});

test('the reason a send was refused outlasts home and another log, until the text changes', async () => {
  const { mac, open, wait, until } = setup();
  const l = open({ hash: '#log/tuner' });
  await until(() => l.entries().includes('Nothing yet'));
  mac.answer = { ok: false, error: 'the queue is full' };
  mac.delay = 1000;
  l.type('bigger numbers');
  l.send();
  await l.go('');
  await until(() => !l.$('toast').hidden);
  await l.go('#log/timer');
  assert.equal(l.$('cerr').hidden, true);
  await l.go('#log/tuner');
  assert.equal(l.$('cerr').hidden, false);
  assert.equal(l.$('cerr').textContent, 'the queue is full');
  l.type('smaller numbers');
  await wait(1000);
  await l.go('#log/timer');
  await l.go('#log/tuner');
  assert.equal(l.$('text').value, 'smaller numbers');
  assert.equal(l.$('cerr').hidden, true);
});

test('a merge reloads the page, but not over text that is not saved', async () => {
  for (const desktop of [false, true]) {
    const { mac, open, wait, until } = setup({ mac: { history: [build()] } });
    const l = open({ hash: '#log/timer', desktop });
    await wait(100);
    l.type('for the timer');
    await l.go('#log/tuner/dial-1a2b');
    await until(() => l.button('Merge') && !l.button('Merge').off);
    l.button('Merge').click();
    mac.history = [build({ state: 'merged' })];
    await wait(5000);
    assert.deepEqual(l.loads, desktop ? [] : ['reload']);
    if (desktop) {
      await l.go('#log/timer');
      assert.equal(l.$('text').value, 'for the timer');
    } else assert.equal(JSON.parse(l.prefs['draft.app.timer']).text, 'for the timer');
  }
});
