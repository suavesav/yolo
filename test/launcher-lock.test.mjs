import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, fakeMac, openLauncher } from './launcher-page.mjs';
import { appsInside, composerAction, editsYolo, yoloAction, yoloWaits } from '../host/launcher/model.js';

const NOON = new Date(2026, 0, 15, 12).getTime();
const AT = new Date(NOON).toISOString();
const APPS = [{ dir: 'tuner', name: 'Tuner' }];
const PROOF = { nonce: 'n', signature: 's' };
const NEEDS = { ok: false, error: 'Not sent. This needs Face ID now. Reopen Yolo and try again.', unlock: true };
const own = (o = {}) => ({ id: 'cam-1a2b', slug: 'cam', app: null, apps: [], request: 'use the camera', state: 'building', by: 'launcher', at: AT, started: AT, changes: [], touched: ['host'], inYolo: true, session: 's', ...o });
const dial = (o = {}) => ({ ...own(), id: 'dial-3c4d', slug: 'dial', app: 'tuner', apps: ['tuner'], request: 'a dial', state: 'merged', inYolo: undefined, ...o });

function setup({ history = [dial()], queue = {}, ...page } = {}) {
  const time = clock(NOON);
  const mac = fakeMac({ history, queue: { items: [], yolo: null, appsLocked: false, ...queue }, clock: time });
  const open = async (hash = '#log', more = {}) => {
    const l = openLauncher(mac, { apps: APPS, hash, ...page, ...more });
    await time.until(() => mac.got.includes('GET /api/queue'));
    await time.wait(50);
    return l;
  };
  return { mac, open, wait: time.wait, until: time.until };
}

const says = (l) => (l.$('lock').hidden ? null : [l.$('lock').querySelector('.w'), l.$('lock').querySelector('.go')].filter((n) => !n.hidden).map((n) => n.textContent).join(' / '));
const asks = (l) => l.calls.filter(([m]) => m === 'shell.unlockYolo').map(([, p]) => p);
const sends = (mac) => mac.sent.filter((s) => !s.url.endsWith('/attach'));

test('the box in the log of Yolo is locked, and an app has the box as before', async () => {
  const { open } = setup();
  const l = await open();
  assert.equal(says(l), 'Make changes to Yolo / Unlock');
  assert.ok(l.$('text').off && l.$('cmodel').off && l.$('cattach').off && l.$('send').off);
  await l.go('#log/tuner');
  assert.equal(says(l), null);
  assert.equal(l.$('text').off, false);
  assert.equal(l.$('text').placeholder, 'Describe your change');
  await l.go('');
  l.doc.querySelector('#grid .plus').click();
  assert.equal(says(l), null);
  assert.ok(l.doc.activeElement === l.$('text'), 'the keyboard');
  assert.deepEqual(asks(l), []);
});

test('an unlock opens the box with the keyboard, goes with one message, and the box locks', async () => {
  const { mac, open, until } = setup();
  const l = await open();
  await l.unlock();
  assert.deepEqual(asks(l), [{ apps: false }]);
  assert.ok(l.doc.activeElement === l.$('text'), 'the keyboard');
  assert.equal(l.$('text').placeholder, 'Describe a change to Yolo');
  assert.ok(!l.$('cmodel').off);
  l.type('use the camera');
  l.send();
  await until(() => says(l));
  assert.equal(says(l), 'Make changes to Yolo / Unlock');
  assert.equal(l.$('text').value, '');
  assert.equal(sends(mac).length, 1);
  assert.equal(sends(mac)[0].url, '/api/queue');
  assert.deepEqual(sends(mac)[0].body.unlock, PROOF);
  l.send();
  await l.unlock();
  assert.equal(asks(l).length, 2, 'the next message takes another one');
});

test('the locked box says what it would do', async () => {
  const waits = { items: [{ id: 'q-1', app: null, text: 'later', build: null, locked: false }] };
  for (const [state, queue, label] of [
    ['building', { yolo: 'cam-1a2b' }, 'Add to this run'],
    ['asking', { yolo: 'cam-1a2b' }, 'Answer'],
    ['pending', { yolo: 'cam-1a2b' }, 'Queue the next change to Yolo'],
    ['merged', waits, 'Queue the next change to Yolo'],
    ['merged', { items: [{ ...waits.items[0], locked: true }] }, 'Make changes to Yolo'],
  ]) {
    const { open } = setup({ history: [own({ state, question: { q: 'Which?', options: ['A'] } })], queue });
    const l = await open();
    assert.equal(says(l), `${label} / Unlock`, state);
    l.close();
  }
});

test('a suggested answer needs no unlock, and typing one does', async () => {
  const { mac, open, until } = setup({ history: [own({ state: 'asking', question: { q: 'Which?', options: ['Photos only'] } })], queue: { yolo: 'cam-1a2b' } });
  const l = await open();
  l.button('Photos only').click();
  await until(() => sends(mac).length);
  assert.equal(sends(mac)[0].url, '/api/build/cam-1a2b/continue');
  assert.equal('unlock' in sends(mac)[0].body, false);
  assert.deepEqual(asks(l), []);
  await l.unlock();
  l.type('both');
  l.send();
  await until(() => sends(mac).length === 2);
  assert.deepEqual([sends(mac)[1].body.text, sends(mac)[1].body.unlock], ['both', PROOF]);
});

test('leaving Yolo or its log locks the box and keeps the text', async () => {
  const { mac, open, wait, until } = setup();
  const l = await open();
  const leave = [
    () => l.say('yolo:left'),
    async () => { await l.go(''); await l.go('#log'); },
    async () => { await l.go('#log/tuner'); await l.go('#log'); },
  ];
  await l.unlock();
  l.type('use the camera');
  for (const go of leave) {
    await go();
    await until(() => says(l)?.startsWith('use the camera'));
    assert.equal(says(l), 'use the camera / Unlock');
    assert.ok(l.$('lock').querySelector('.w').classList.contains('old'));
    l.send();
    await wait(20);
    assert.deepEqual(sends(mac), []);
    await l.unlock();
    assert.equal(l.$('text').value, 'use the camera');
  }
  l.say('yolo:left');
  l.close();
  const again = await open('#log', { prefs: l.prefs });
  await until(() => says(again) === 'use the camera / Unlock');
});

test('the page being covered, as by the camera or the photo picker, leaves the box open', async () => {
  const { open } = setup();
  const l = await open();
  await l.unlock();
  l.type('use the camera');
  l.show(false);
  l.show(true);
  assert.equal(says(l), null);
  assert.equal(l.$('text').value, 'use the camera');
});

test('a cancelled question leaves the box locked and says nothing, a failed one says why', async () => {
  for (const [message, note] of [
    ['cancelled', null],
    ['Set up Face ID, then pair this phone again', 'Set up Face ID, then pair this phone again'],
    ['unknown method shell.unlockYolo', 'Install Yolo on your phone again first'],
  ]) {
    const { open, wait } = setup({ unlock: () => { throw new Error(message); } });
    const l = await open();
    l.$('lock').click();
    await wait(20);
    assert.equal(says(l), 'Make changes to Yolo / Unlock');
    assert.equal(l.$('cerr').hidden ? null : l.$('cerr').textContent, note);
    l.close();
  }
});

test('one tap asks one question', async () => {
  let answer = null;
  const { open, wait } = setup({ unlock: () => new Promise((r) => { answer = r; }) });
  const l = await open();
  l.$('lock').click();
  l.$('lock').click();
  await wait(20);
  assert.equal(asks(l).length, 1);
  answer({ ...PROOF, seconds: 600 });
  await wait(20);
  assert.equal(says(l), null);
});

test('after 10 minutes the box stays open and Send asks once more', async () => {
  let refuse = false;
  let n = 0;
  const { mac, open, wait, until } = setup({ unlock: () => { if (refuse) throw new Error('cancelled'); return { nonce: `n${++n}`, signature: 's', seconds: 600 }; } });
  const l = await open();
  await l.unlock();
  l.type('use the camera');
  await wait(601000);
  assert.equal(says(l), null);
  refuse = true;
  l.send();
  await wait(50);
  assert.deepEqual(sends(mac), []);
  assert.equal(says(l), null, 'still open');
  assert.equal(l.$('text').value, 'use the camera');
  refuse = false;
  l.send();
  await until(() => sends(mac).length);
  assert.equal(sends(mac)[0].body.unlock.nonce, 'n2');
  await until(() => says(l));
});

test('an unlock the Mac no longer knows is asked for again, and the message goes once', async () => {
  let n = 0;
  const { mac, open, until } = setup({ unlock: () => ({ nonce: `n${++n}`, signature: 's', seconds: 600 }) });
  mac.answer = (path, body) => (body.unlock?.nonce === 'n2' ? { ok: true } : NEEDS);
  const l = await open();
  await l.unlock();
  l.type('use the camera');
  l.send();
  await until(() => says(l));
  assert.deepEqual(sends(mac).map((s) => s.body.unlock.nonce), ['n1', 'n2']);
  assert.equal(l.$('text').value, '');
  assert.equal(l.$('cerr').hidden, true);
});

test('saying no to that second question keeps the text and shows no error', async () => {
  let n = 0;
  const { mac, open, wait, until } = setup({ unlock: () => { if (n++) throw new Error('cancelled'); return { ...PROOF, seconds: 600 }; } });
  mac.answer = NEEDS;
  const l = await open();
  await l.unlock();
  l.type('use the camera');
  l.send();
  await until(() => asks(l).length === 2);
  await wait(50);
  assert.equal(l.$('text').value, 'use the camera');
  assert.equal(l.$('cerr').hidden, true);
  assert.equal(says(l), null);
  assert.ok(!l.$('send').disabled);
});

test('a message the Mac refuses stays in the open box, and the same unlock goes with the next try', async () => {
  const { mac, open, until } = setup();
  mac.answer = { ok: false, error: 'queue full' };
  const l = await open();
  await l.unlock();
  l.type('use the camera');
  l.send();
  await until(() => !l.$('cerr').hidden);
  assert.equal(l.$('cerr').textContent, 'queue full');
  assert.equal(says(l), null);
  mac.answer = null;
  l.send();
  await until(() => says(l));
  assert.equal(asks(l).length, 1);
  assert.deepEqual(sends(mac).map((s) => s.body.unlock), [PROOF, PROOF]);
});

test('a message that did not go out keeps the box open, one that may have gone locks it', async () => {
  for (const [mode, locked] of [['silent', false], ['dies on send', true]]) {
    const { mac, open, wait, until } = setup();
    const l = await open();
    await l.unlock();
    l.type('use the camera');
    await wait(65000);
    mac.mode = mode;
    l.send();
    await until(() => l.note()?.startsWith("Can't reach your Mac"));
    mac.mode = 'up';
    await until(() => !l.note()?.startsWith("Can't reach your Mac"));
    assert.equal(says(l), locked ? 'use the camera / Unlock' : null, mode);
    assert.equal(l.$('text').value, 'use the camera');
    l.close();
  }
});

test('with the Mac away the locked box is off', async () => {
  const { mac, open, until } = setup();
  const l = await open();
  mac.mode = 'silent';
  await until(() => l.note());
  assert.equal(says(l), 'Make changes to Yolo');
  assert.equal(l.$('lock').click(), false);
  mac.mode = 'up';
  await until(() => !l.note());
  assert.equal(says(l), 'Make changes to Yolo / Unlock');
});

test('a browser on the Mac cannot open the box', async () => {
  const { open } = setup({ desktop: true });
  const l = await open();
  assert.equal(says(l), 'Change Yolo from your phone');
  assert.equal(l.$('lock').click(), false);
  await l.go('#log/tuner');
  assert.equal(says(l), null);
});

test('while the apps are inside Yolo every box is locked, and removing an app asks too', async () => {
  const { mac, open, until } = setup({ queue: { appsLocked: true } });
  mac.answer = (path, body) => (body.unlock ? { ok: true } : NEEDS);
  const l = await open('#log/tuner');
  assert.equal(says(l), 'Describe your change / Unlock');
  await l.unlock();
  l.type('a bigger dial');
  l.send();
  await until(() => says(l));
  assert.deepEqual([sends(mac)[0].body.app, sends(mac)[0].body.unlock], ['tuner', PROOF]);
  await l.go('');
  l.doc.querySelector('#grid .plus').click();
  assert.equal(says(l), 'Describe your app / Unlock');
  await l.unlock();
  l.$('scrim').click();
  l.doc.querySelector('#grid .plus').click();
  assert.equal(says(l), 'Describe your app / Unlock', 'closing it locks it');
  await l.unlock();
  l.type('a timer');
  l.send();
  await until(() => sends(mac).some((s) => s.url === '/api/build'));
  await l.go('#log');
  await l.unlock();
  assert.deepEqual(asks(l), [{ apps: true }, { apps: true }, { apps: true }, { apps: false }]);
});

test('while the apps are inside Yolo, a new app counts as an app before it is merged, and a change to Yolo does not', async () => {
  const app = own({ id: 'timer-5e6f', slug: 'timer', apps: ['timer'], touched: ['apps'], state: 'pending', inYolo: undefined });
  const change = own({ state: 'pending', inYolo: undefined });
  const items = ['timer', 'cam'].map((dir, i) => ({ id: `q-${i}`, app: dir, text: `for ${dir}`, build: null, locked: true }));
  const { mac, open, until } = setup({ history: [app, change], queue: { appsLocked: true, items } });
  const l = await open('#log/timer');
  assert.equal(says(l), 'Describe your change / Unlock');
  await l.unlock();
  await l.go('#log/cam');
  assert.equal(says(l), 'Make changes to Yolo / Unlock');
  await l.unlock();
  assert.deepEqual(asks(l), [{ apps: true }, { apps: false }]);
  for (const [i, apps] of [[0, true], [1, false]]) {
    await l.go(`#log/${items[i].app}`);
    l.doc.querySelectorAll('#entries .acts > button').find((b) => b.textContent === 'Unlock').click();
    await until(() => sends(mac).some((s) => s.url === `/api/queue/q-${i}/unlock`));
    assert.deepEqual(asks(l).at(-1), { apps });
  }
});

test('which logs belong to an app inside Yolo', () => {
  const inside = { items: [], yolo: 'cam-1a2b', appsLocked: true };
  const running = own({ touched: [] });
  const other = own({ id: 'timer-5e6f', slug: 'timer', touched: [] });
  assert.equal(appsInside([], { ...inside, appsLocked: false }, 'tuner', APPS), false, 'the apps have their own repo');
  assert.equal(appsInside([], inside, null, APPS), false, 'the log of Yolo');
  assert.equal(appsInside([], inside, 'tuner', APPS), true);
  assert.equal(appsInside([{ ...other, apps: ['timer'], touched: ['apps'] }], inside, 'timer', APPS), true, 'not merged yet');
  assert.equal(appsInside([other], inside, 'timer', APPS), true, 'its first run is not over');
  assert.equal(appsInside([running], inside, 'cam', APPS), false, 'the change Yolo is working on');
  assert.equal(appsInside([own()], { ...inside, yolo: null }, 'cam', APPS), false, 'an earlier change to Yolo');
});

test('a change waiting without an unlock says so, and is unlocked or removed', async () => {
  const items = [{ id: 'q-1', app: null, text: 'from before', build: null, locked: true }, { id: 'q-2', app: 'tuner', text: 'a dial', build: null, locked: false }];
  let refuse = true;
  const { mac, open, wait, until } = setup({ queue: { items }, unlock: () => { if (refuse) throw new Error('cancelled'); return { ...PROOF, seconds: 600 }; } });
  const l = await open();
  assert.equal(l.entries().split('Needs Face ID').length, 2, 'one card');
  const unlock = () => l.doc.querySelectorAll('#entries .acts > button').filter((b) => b.textContent === 'Unlock');
  assert.equal(unlock().length, 1);
  unlock()[0].click();
  await wait(20);
  assert.deepEqual(sends(mac), []);
  assert.equal(unlock()[0].off, false);
  refuse = false;
  unlock()[0].click();
  await until(() => sends(mac).length);
  assert.deepEqual(sends(mac)[0], { url: '/api/queue/q-1/unlock', body: { unlock: PROOF } });
  mac.queue = { ...mac.queue, items: [{ ...items[0], locked: false }, items[1]] };
  l.show(false);
  l.show(true);
  await until(() => !unlock().length);
});

test('an open box holds back a reload, also while it is empty', async () => {
  const { mac, open, wait, until } = setup();
  const l = await open();
  await l.unlock();
  l.say('yolo:synced');
  mac.history = [dial(), own({ state: 'merged' })];
  l.show(false);
  l.show(true);
  await wait(1000);
  assert.deepEqual(l.loads, []);
  l.say('yolo:left');
  l.show(false);
  l.show(true);
  await until(() => l.loads.length);
});

test('which logs are Yolo\'s own', () => {
  const y = own();
  const none = { items: [], yolo: null, appsLocked: false };
  assert.equal(editsYolo([], none, null, APPS), true);
  assert.equal(editsYolo([dial()], none, 'tuner', APPS), false);
  assert.equal(editsYolo([], none, 'new-one', APPS), false);
  assert.equal(editsYolo([], { ...none, appsLocked: true }, 'tuner', APPS), true);
  assert.equal(editsYolo([y], none, 'cam', APPS, composerAction([y], 'cam', none)), true, 'its page takes text for the build itself');
  const done = own({ state: 'merged' });
  assert.equal(editsYolo([done], none, 'cam', APPS, composerAction([done], 'cam', none)), true);
  assert.equal(editsYolo([{ ...done, inYolo: undefined }], none, 'cam', APPS), false);
  assert.equal(editsYolo([own({ slug: 'tuner', state: 'merged' })], none, 'tuner', APPS), false, 'an app of that name comes first');
  const old = dial({ id: 'old-5e6f', inYolo: true, state: 'pending' });
  assert.equal(editsYolo([old], none, 'tuner', APPS, composerAction([old], 'tuner', none)), true, 'an open build left in Yolo\'s repo');
});

test('a change without an unlock does not hold up the next one', () => {
  const b = own();
  const queue = { items: [{ id: 'q-1', app: null, text: 't', build: null, locked: true }], yolo: b.id };
  assert.deepEqual(yoloAction([b], queue), { kind: 'hold', id: b.id });
  assert.equal(yoloWaits([], { ...queue, yolo: null }), false);
  const app = { items: [{ id: 'q-1', app: 'tuner', text: 't', build: null, locked: true }], yolo: null };
  assert.deepEqual(composerAction([dial({ state: 'building' })], 'tuner', app), { kind: 'hold', id: 'dial-3c4d' });
  assert.deepEqual(composerAction([], 'tuner', app), { kind: 'start', app: 'tuner' });
});
