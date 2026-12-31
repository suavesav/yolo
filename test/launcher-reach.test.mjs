import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import {
  macReach, REACH, MAC_AWAY, awayKind, unreached, notThrough, maybeThrough, MAYBE_SENT, NOT_SENT, STILL_SENDING, NO_LOG_YET, MAC_BACK,
  lastSeen, lastAnswered, logToSave, savedLog, SAVED_MAX, savedDraft, textAfterSend, draftKey, stateLabel, bannerRows, nextHint,
} from '../host/launcher/model.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TIMES = Object.fromEntries(Object.entries(REACH).map(([k, v]) => [k, v / 10]));

function clock({ ask = () => new Promise(() => {}), why = async () => 'timeout', ...more } = {}) {
  let time = 1000000;
  let seq = 0;
  const timers = new Map();
  const said = [];
  const asked = [];
  const reach = macReach({
    ask: (onStop) => { asked.push(time); return ask(onStop); }, why,
    changed: (kind, was) => said.push([kind, was]), now: () => time,
    after: (fn, ms) => { timers.set(++seq, { at: time + ms, fn }); return seq; },
    cancel: (id) => timers.delete(id), ...more,
  });
  const settle = async () => { for (let i = 0; i < 20; i++) await null; };
  async function pass(ms) {
    const end = time + ms;
    await settle();
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      time = Math.max(time, next[1].at);
      next[1].fn();
      await settle();
    }
    time = end;
  }
  return { reach, said, asked, pass, jump: (ms) => { time += ms; }, start: () => time };
}

async function listen(server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server.address().port;
}

function overHttp(port, said) {
  return macReach({
    ask(onStop) {
      const ctrl = new AbortController();
      onStop(() => ctrl.abort());
      return fetch(`http://127.0.0.1:${port}/api/apps`, { method: 'HEAD', signal: ctrl.signal });
    },
    why: async () => {
      try { await fetch(`http://127.0.0.1:${port}/`); return null; } catch (e) { return e.cause?.code === 'ECONNREFUSED' ? 'down' : 'timeout'; }
    },
    changed: (kind) => said.push(kind),
    times: TIMES,
  });
}

test('a Mac that never answers is away after 6 seconds, not before, and is asked every 5 seconds from then', async () => {
  const c = clock();
  const done = c.reach.follow();
  await c.pass(5999);
  assert.deepEqual(c.said, []);
  await c.pass(1);
  assert.deepEqual(c.said, [['timeout', null]]);
  done();
  assert.equal(c.asked.length, 2, 'one question and one beside it');
  await c.pass(5000);
  assert.equal(c.asked.length, 3);
  await c.pass(11000);
  assert.equal(c.asked.length, 4, 'one at a time while the line shows');
  assert.deepEqual(c.said, [['timeout', null]], 'said once');
});

test('after 3 seconds of silence a second question goes out, and an answer to either counts', async () => {
  for (const good of [0, 1]) {
    const answers = [];
    const stopped = [];
    const c = clock({ ask: (onStop) => new Promise((done) => { const n = answers.push(done) - 1; onStop(() => stopped.push(n)); }) });
    c.reach.check();
    await c.pass(REACH.beside - 1);
    assert.equal(c.asked.length, 1);
    await c.pass(1);
    assert.equal(c.asked.length, 2);
    await c.pass(REACH.limit - REACH.beside - 1);
    assert.equal(c.asked.length, 2, 'two at most');
    answers[good]();
    await c.pass(REACH.limit);
    assert.deepEqual(c.said, []);
    assert.deepEqual(stopped, [0, 1], 'neither is left open');
    c.reach.pause();
  }
});

test('a question that was stopped and answers all the same counts for nothing', async () => {
  const answers = [];
  const c = clock({ ask: () => new Promise((done) => answers.push(done)) });
  c.reach.check();
  await c.pass(REACH.beside);
  c.reach.pause();
  assert.equal(answers.length, 2);
  for (const answer of answers) answer();
  await c.pass(0);
  assert.equal(c.reach.last(), 0);
});

test('any answer in that time keeps the line away, and one clears it later', async () => {
  const c = clock();
  c.reach.follow();
  await c.pass(5900);
  c.reach.answered();
  await c.pass(1900);
  assert.deepEqual(c.said, []);
  await c.pass(20000);
  assert.deepEqual(c.said, [['timeout', null]]);
  c.reach.answered();
  assert.deepEqual(c.said, [['timeout', null], [null, 'timeout']]);
  assert.equal(c.reach.kind(), null);
});

test('a refused connection or an unknown name is asked again after 2 seconds; an offline phone is said at once', async () => {
  for (const kind of ['down', 'tailscale']) {
    const c = clock({ ask: async () => { throw new Error('no'); }, why: async () => kind });
    c.reach.check();
    await c.pass(1999);
    assert.deepEqual(c.said, [], kind);
    await c.pass(1);
    assert.deepEqual(c.said, [[kind, null]]);
  }
  const off = clock({ ask: async () => { throw new Error('no'); }, why: async () => 'offline' });
  off.reach.check();
  await off.pass(0);
  assert.deepEqual(off.said, [['offline', null]]);
});

test('one refused connection that works 2 seconds later says nothing', async () => {
  let up = false;
  const c = clock({ ask: async () => { if (!up) throw new Error('no'); }, why: async () => 'down' });
  const ok = c.reach.check();
  await c.pass(1000);
  up = true;
  await c.pass(1000);
  assert.equal(await ok, true);
  assert.deepEqual(c.said, []);
});

test('a host that restarts after a merge is not said to be stopped until the restart is overdue', async () => {
  let restarting = true;
  const c = clock({ ask: async () => { throw new Error('no'); }, why: async () => 'down', restarting: () => restarting });
  c.reach.check();
  await c.pass(30000);
  assert.deepEqual(c.said, []);
  restarting = false;
  await c.pass(4000);
  assert.deepEqual(c.said, [['down', null]]);
});

test('the wrong key is said at once, stays while it is asked again, and the cause can change', async () => {
  let why = 'offline';
  const c = clock({ ask: async () => { throw new Error('no'); }, why: async () => why });
  c.reach.refused('This is not your Mac');
  assert.deepEqual(c.said, [['refused', null]]);
  await c.pass(5000);
  assert.deepEqual(c.said.at(-1), ['offline', 'refused']);
  why = null;
  await c.pass(5000);
  assert.deepEqual(c.said.at(-1), [null, 'offline'], 'the shell reached the Mac');
  c.reach.refused('This app has no key for your Mac');
  assert.equal(c.reach.kind(), 'nokey');
});

test('check: true without asking when the Mac answered lately, one question for several askers, false once it is away', async () => {
  let answer;
  const c = clock({ ask: () => new Promise((r) => { answer = r; }) });
  c.reach.answered();
  assert.equal(await c.reach.check(REACH.send), true);
  assert.equal(c.asked.length, 0);
  c.jump(REACH.send);
  const both = [c.reach.check(REACH.send), c.reach.check(REACH.quiet), c.reach.check()];
  assert.equal(await both[1], true, '10 seconds is still lately for the text box');
  await c.pass(100);
  assert.equal(c.asked.length, 1);
  answer();
  assert.deepEqual(await Promise.all(both), [true, true, true]);
  c.jump(REACH.quiet);
  const lost = c.reach.check(REACH.send);
  await c.pass(6000);
  assert.equal(await lost, false);
});

test('a request that waits gets the Mac asked: at once after a quiet time, else after 2 seconds', async () => {
  const c = clock();
  c.reach.answered();
  const done = c.reach.follow();
  await c.pass(1999);
  assert.equal(c.asked.length, 0);
  await c.pass(1);
  assert.equal(c.asked.length, 1);
  c.reach.answered();
  done();
  await c.pass(REACH.idle - 1);
  assert.equal(c.asked.length, 1, 'nothing asks at once when the request is over');
  c.reach.pause();
  c.jump(REACH.quiet);
  c.reach.resume();
  c.reach.follow()();
  assert.equal(c.asked.length, 2);
});

test('a Mac that has said nothing for 10 seconds is asked, unless the page is hidden', async () => {
  const c = clock({ ask: async () => {} });
  c.reach.answered();
  await c.pass(REACH.idle - 1);
  assert.equal(c.asked.length, 0);
  c.reach.answered();
  await c.pass(REACH.idle - 1);
  assert.equal(c.asked.length, 0, 'an answer to anything puts it off');
  await c.pass(1);
  assert.equal(c.asked.length, 1);
  await c.pass(REACH.idle * 3);
  assert.equal(c.asked.length, 4);
  c.reach.pause();
  c.reach.answered();
  await c.pass(REACH.idle * 10);
  assert.equal(c.asked.length, 4, 'a hidden page asks nothing, also after a late answer');
  c.reach.resume();
  await c.pass(REACH.idle);
  assert.equal(c.asked.length, 5);
  assert.deepEqual(c.said, []);
});

test('a phone that slept starts the count again, and a hidden page asks nothing', async () => {
  const c = clock();
  c.reach.check();
  await c.pass(1000);
  c.jump(600000);
  await c.pass(0);
  assert.deepEqual(c.said, [], 'the time asleep is not silence');
  await c.pass(5999);
  assert.deepEqual(c.said, []);
  await c.pass(1);
  assert.deepEqual(c.said, [['timeout', null]]);
  c.reach.pause();
  const asked = c.asked.length;
  await c.pass(60000);
  assert.equal(c.asked.length, asked);
  c.reach.resume();
  assert.equal(c.asked.length, asked + 1, 'at once on coming back');
  const h = clock();
  const ok = h.reach.check();
  h.reach.pause();
  await h.pass(60000);
  assert.deepEqual(h.said, []);
  h.reach.resume();
  await h.pass(6000);
  assert.equal(await ok, false);
});

test('photos on their way get the Mac 20 seconds', async () => {
  const c = clock({ busy: () => true });
  c.reach.check();
  await c.pass(19999);
  assert.deepEqual(c.said, []);
  await c.pass(1);
  assert.deepEqual(c.said, [['timeout', null]]);
});

test('over a real connection: silent is away, late is not, closed is down, and back clears it', async () => {
  const held = new Set();
  const silent = net.createServer((s) => { held.add(s); s.on('error', () => {}); });
  const said = [];
  const port = await listen(silent);
  const reach = overHttp(port, said);
  const began = Date.now();
  assert.equal(await reach.check(), false);
  assert.ok(Date.now() - began >= TIMES.limit - 5);
  assert.deepEqual(said, ['timeout']);
  silent.close();
  for (const s of held) s.destroy();
  while (reach.kind() !== 'down') await wait(20);
  const back = http.createServer((req, res) => res.end());
  await new Promise((r) => back.listen(port, '127.0.0.1', r));
  while (reach.kind()) await wait(20);
  assert.deepEqual(said, ['timeout', 'down', null]);
  reach.pause();
  back.close();
  back.closeAllConnections();

  const slow = http.createServer((req, res) => setTimeout(() => res.end(), TIMES.limit / 6));
  const quiet = [];
  const late = overHttp(await listen(slow), quiet);
  assert.equal(await late.check(), true);
  assert.deepEqual(quiet, []);
  late.pause();
  slow.close();
  slow.closeAllConnections();
});

test('awayKind: the code at the end of the shell\'s message names the case', () => {
  assert.equal(awayKind('server unreachable: The request timed out. (-1001)'), 'timeout');
  assert.equal(awayKind('server unreachable: The network connection was lost. (-1005)'), 'timeout');
  assert.equal(awayKind('server unreachable: Could not connect to the server. (-1004)'), 'down');
  assert.equal(awayKind('x (-1003)'), 'tailscale');
  assert.equal(awayKind('x (-1006)'), 'tailscale');
  assert.equal(awayKind('x (-1009)'), 'offline');
  assert.equal(awayKind('x (-1020)'), 'offline');
  assert.equal(awayKind('This is not your Mac'), 'refused');
  assert.equal(awayKind('This app has no key for your Mac'), 'nokey');
  for (const said of ['', undefined, 'manifest: HTTP 404', 'x (12)']) assert.equal(awayKind(said), 'timeout');
  assert.ok(unreached('server unreachable: x (-1001)') && !unreached('manifest: HTTP 404') && !unreached(undefined));
});

test('every case has a title and steps; the unanswered one names no cause; nothing promises kept text', () => {
  const all = [];
  for (const [kind, c] of Object.entries(MAC_AWAY)) {
    assert.ok(c.title && c.steps.length && (c.why || c.apps), kind);
    all.push(c.title, c.why, c.apps, ...c.steps.flat());
  }
  all.push(...MAYBE_SENT, NOT_SENT, STILL_SENDING, NO_LOG_YET, MAC_BACK, notThrough('x'), maybeThrough('x'));
  for (const text of all) assert.ok(!/—|–|\btext is\b/.test(text), text);
  assert.equal(MAC_AWAY.timeout.title, "Can't reach your Mac");
  assert.equal(notThrough(MAC_AWAY.offline.title), "Didn't go through. This phone is offline.");
});

test('lastSeen and lastAnswered name the day only when it is not today', () => {
  const now = new Date(2026, 11, 29, 15, 0).getTime();
  const time = (d) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const today = new Date(2026, 11, 29, 10, 42), before = new Date(2026, 11, 28, 23, 59), older = new Date(2026, 11, 20, 8, 5);
  const date = older.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  assert.equal(lastSeen('Building', today.getTime(), now), `Building when last seen at ${time(today)}`);
  assert.equal(lastSeen('Building', before.getTime(), now), `Building when last seen yesterday at ${time(before)}`);
  assert.equal(lastSeen('Building', older.getTime(), now), `Building when last seen ${date} at ${time(older)}`);
  assert.equal(lastSeen('Building', 0, now), 'Building when last seen');
  assert.equal(lastAnswered(today.getTime(), now), `Last answered today at ${time(today)}`);
  assert.equal(lastAnswered(0, now), '');
});

test('a build seen before the Mac went away does not count down', () => {
  const now = Date.now();
  const rec = { id: 'a-1', state: 'building', at: new Date(now - 60000).toISOString(), started: new Date(now - 60000).toISOString(), changes: [], phases: {} };
  assert.match(stateLabel(rec, [rec], now), /^Building, \d+:\d\d left$/);
  assert.match(stateLabel(rec, [rec], now, now - 30000), /^Building when last seen /);
  assert.match(stateLabel({ ...rec, state: 'pending', merging: true }, [], now, now), /^Merging when last seen /);
  assert.equal(stateLabel({ ...rec, state: 'pending' }, [], now, now), 'Ready to merge');
});

test('while the Mac is away the banner and the hints leave it to the line', () => {
  assert.deepEqual(bannerRows({ install: { state: 'running' }, restart: 'waiting' }, { away: true, sync: 'Not synced: x' }), []);
  assert.deepEqual(bannerRows({ install: { state: 'failed' }, restart: 'manual' }, { away: true }), [['bad', 'Install failed'], ['bad', 'Host not restarted']]);
  assert.equal(nextHint({}), 'plus');
  assert.equal(nextHint({ away: true }), null);
});

test('the saved log fits the phone\'s limit in bytes, open builds first, order kept, and comes back', () => {
  const build = (i, more = {}) => ({ id: `b-${i}`, state: 'merged', request: `é${'x'.repeat(400)}`, worktree: '/w', branch: 'b', built: 'kept', ...more });
  const history = Array.from({ length: 400 }, (_, i) => build(i, i === 399 ? { state: 'pending' } : {}));
  const text = logToSave(history, 123);
  assert.ok(Buffer.byteLength(text) <= SAVED_MAX, `${Buffer.byteLength(text)}`);
  assert.ok(Buffer.byteLength(text) > SAVED_MAX - 1000, 'the room is used');
  const back = savedLog(text);
  assert.equal(back.at, 123);
  assert.equal(back.builds[0].id, 'b-0');
  assert.equal(back.builds[1].id, 'b-1');
  assert.equal(back.builds.at(-1).id, 'b-399', 'the oldest build is open, so it is kept');
  assert.equal(back.builds[0].worktree, undefined);
  assert.equal(back.builds[0].built, 'kept');
  assert.deepEqual(savedLog(logToSave([], 5)), { at: 5, builds: [] });
  assert.equal(savedLog(logToSave([build(0, { request: 'y'.repeat(SAVED_MAX), state: 'pending' }), build(1)], 1)).builds.length, 1, 'one that can not fit is left out');
  for (const bad of [null, '', '{', '{}', '[]', '{"builds":1}']) assert.equal(savedLog(bad), null, String(bad));
  assert.deepEqual(savedLog('{"builds":[null,{"id":1},{"id":"a","state":"merged"}]}'), { at: 0, builds: [{ id: 'a', state: 'merged' }] });
});

test('a draft belongs to one place, under a key the phone accepts', () => {
  const swift = fs.readFileSync(new URL('../Shell/Shell/bridges/PrefsBridge.swift', import.meta.url), 'utf8');
  assert.ok(swift.includes('^[a-z0-9.-]{1,64}'));
  assert.match(swift, /maxBytes = 65536/);
  const keys = [draftKey('home'), draftKey('log', null), draftKey('log', 'photo-sorter')];
  assert.deepEqual(keys, ['draft.home', 'draft.log', 'draft.app.photo-sorter']);
  for (const k of [...keys, 'log.saved', 'mac.seen']) assert.match(k, /^[a-z0-9.-]{1,64}$/);
  assert.deepEqual(savedDraft('{"text":"a","unsure":true}'), { text: 'a', unsure: true });
  assert.deepEqual(savedDraft('{"text":"a"}'), { text: 'a', unsure: false });
  for (const none of [null, '', '{', 'null', '{"text":"  "}', '{"text":1}']) assert.equal(savedDraft(none), null, String(none));
});

test('after a send the box holds what was not sent, and all of it when nothing was', () => {
  for (const [now, sent, left] of [
    ['a dial', true, ''], [' a dial ', true, ''], ['a dial and a needle', true, 'and a needle'], ['a dial\nin red', true, 'in red'], ['', true, ''], ['a needle', true, 'a needle'],
    ['a dial', false, 'a dial'], ['a dial and a needle', false, 'a dial and a needle'], ['', false, 'a dial'], ['a needle', false, 'a dial\na needle'],
  ]) assert.equal(textAfterSend(now, 'a dial', sent), left, JSON.stringify([now, sent]));
});
