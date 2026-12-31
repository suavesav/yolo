import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  titleCase, appKey, attached, kindOf, testEstimate, agentEstimate, commitFraction, expected, phaseOf,
  progress, remaining, eta, ringText, tiles, entries, entryTag,
  composerAction, yoloAction, sendChoice, SEND_TO, latestEntryId, queuedFor, yoloWaits, stateLabel, isStopped, isOpen, isActive,
  EFFORTS, PROVIDERS, providerOf, buildDefaults, effective, overrideFor, parsePick, askOn, labelOf,
  agentsOf, offerModels, pickModel, withChoice, modelChoices, pickLabel, sessionPick, ATTACH_TYPES, ATTACH_MAX, attachable, photosLabel, withPhotos,
  parseFrames, groupTurns, stepsLabel, isLiveLine, isReady, needsRebase, REBASE_TEXT, safeSvg, iconMask, restoreTargets, newlyMerged, autoMerges, willAutoMerge, sessionUrl, atSwipeEdge, menuPlace, bannerRows, syncProblem, AUTO_MERGE, TAP_ONLY,
  FALLBACK_SECONDS, TEST_SECONDS, MIN_AGENT_SECONDS, COMMIT_FRACTION, PROGRESS_CAP,
  askText, AREA_LABEL, checksCard, CHECKS_MAX, macReach, MAC_AWAY, awayKind, unreached, notThrough, maybeThrough,
} from '../host/launcher/model.js';

const T0 = '2026-10-08T10:00:00.000Z';
const at = (min) => new Date(Date.parse(T0) + min * 60000).toISOString();
const rec = (o) => ({ id: 'x', slug: 'x', request: 'r', state: 'pending', app: null, apps: [], changes: [], started: null, built: null, phases: {}, testSecs: null, at: T0, session: null, note: null, preview: [], ...o });

const APPS = [
  { dir: 'photo-sorter', name: 'Photo Sorter' },
  { dir: 'tuner', name: 'Tuner' },
];

test('titleCase, appKey, attached, kindOf', () => {
  assert.equal(titleCase('tip-splitter'), 'Tip Splitter');
  assert.equal(titleCase(''), '');
  assert.equal(appKey(rec({ app: 'tuner', apps: ['x'], slug: 's' })), 'tuner');
  assert.equal(appKey(rec({ apps: ['x'], slug: 's' })), 'x');
  assert.equal(appKey(rec({ slug: 's' })), 's');
  assert.ok(attached(rec({ app: 'tuner' }), 'tuner'));
  assert.ok(attached(rec({ slug: 'tuner' }), 'tuner'));
  assert.ok(attached(rec({ apps: ['a', 'tuner'] }), 'tuner'));
  assert.ok(!attached(rec({}), 'tuner'));
  assert.equal(kindOf(rec({})), 'new');
  assert.equal(kindOf(rec({ app: 'tuner' })), 'change');
  assert.equal(kindOf(rec({ changes: [{ text: 't', at: T0 }] })), 'change');
});

test('testEstimate is the median of the newest recorded test runs', () => {
  assert.equal(testEstimate([]), TEST_SECONDS);
  assert.equal(testEstimate([rec({ testSecs: 80 }), rec({ testSecs: 70 }), rec({ testSecs: 60 }), rec({ testSecs: 0 }), rec({ testSecs: null })]), 70);
  const old = Array.from({ length: 6 }, () => rec({ testSecs: 10 }));
  assert.equal(testEstimate([...old, rec({ testSecs: 900 })]), 10);
});

test('agentEstimate takes the test run off the total and narrows past its own median', () => {
  assert.equal(agentEstimate([], 'new'), FALLBACK_SECONDS - TEST_SECONDS);
  const h = [
    rec({ id: 'a', started: at(0), built: at(2), testSecs: 60 }),
    rec({ id: 'b', started: at(0), built: at(3), testSecs: 60 }),
    rec({ id: 'c', started: at(0), built: at(11), testSecs: 60 }),
    rec({ id: 'd', app: 'tuner', started: at(0), built: at(2), testSecs: 60 }),
    rec({ id: 'e', started: at(5), built: at(1) }),
    rec({ id: 'f', started: 'bad', built: at(1) }),
  ];
  assert.equal(agentEstimate(h, 'new'), 120);
  assert.equal(agentEstimate(h, 'change'), 60);
  assert.equal(agentEstimate(h, 'new', 200), 600);
  assert.equal(agentEstimate(h, 'new', 700), 120);
  assert.equal(agentEstimate([rec({ started: at(0), built: at(0.5), testSecs: 60 })], 'new'), MIN_AGENT_SECONDS);
});

test('expected: the test run is all that is left once it starts', () => {
  const h = [rec({ id: 'a', started: at(0), built: at(10), testSecs: 120 })];
  const b = rec({ id: 'b', state: 'building', started: at(0), phases: { testing: at(5) } });
  assert.equal(expected(b, h, Date.parse(at(6))), 420);
  assert.equal(phaseOf(b, h, Date.parse(at(6))), 'testing');
  assert.equal(eta(b, h, Date.parse(at(6))), '1:00 left');
  assert.equal(stateLabel(b, h, Date.parse(at(6))), 'Testing, 1:00 left');
  assert.equal(progress(b, h, Date.parse(at(5.25))), 0.75);
  const late = Date.parse(at(9));
  assert.equal(phaseOf(b, h, late), 'building');
  assert.equal(expected(b, h, late), 600);
});

test('expected: a commit is a floor under the agent share, never a ceiling', () => {
  const h = [rec({ id: 'a', started: at(0), built: at(2), testSecs: 60 })];
  const late = rec({ state: 'building', started: at(0), phases: { committing: at(9) } });
  assert.equal(expected(late, h, Date.parse(at(9.5))), 540 / COMMIT_FRACTION + 60);
  const early = rec({ state: 'building', started: at(0), phases: { committing: at(0.1) } });
  assert.equal(expected(early, h, Date.parse(at(0.2))), 120, 'a run that commits as it goes keeps the prior');
  assert.equal(expected(late, h, Date.parse(at(1))), 120);
  const ahead = rec({ state: 'building', started: at(0), phases: { testing: at(9) } });
  assert.equal(phaseOf(ahead, h, Date.parse(at(1))), 'building');
});

test('commitFraction learns the share of agent time done at the last commit', () => {
  assert.equal(commitFraction([]), COMMIT_FRACTION);
  assert.equal(commitFraction([rec({ started: at(0), built: at(10), testSecs: 60, phases: { committing: at(4.5) } })]), 0.5);
  assert.equal(commitFraction([rec({ started: at(0), built: at(2), testSecs: 60, phases: { committing: at(5) } })]), COMMIT_FRACTION);
  assert.equal(commitFraction([rec({ started: at(0), built: at(10), phases: { committing: 'bad' } })]), COMMIT_FRACTION);
});

test('progress fills with elapsed time, caps, and completes when ready', () => {
  const h = [rec({ id: 'a', started: at(0), built: at(10) })];
  const b = rec({ id: 'b', state: 'building', started: at(0) });
  assert.equal(progress(b, h, Date.parse(at(5))), 0.5);
  assert.equal(progress(b, h, Date.parse(at(60))), PROGRESS_CAP);
  assert.equal(progress(rec({ state: 'requested', at: at(0) }), h, Date.parse(at(0))), 0);
  assert.equal(progress(rec({ state: 'pending' }), h), 1);
  assert.equal(progress(rec({ state: 'failed' }), h), 1);
  assert.equal(progress(rec({ state: 'merged' }), h), 0);
});

test('tiles keep the saved order, badge apps with open builds, and add a tile per new build', () => {
  const h = [
    rec({ id: 'ch', slug: 'tuner', app: 'tuner', state: 'building' }),
    rec({ id: 'new', slug: 'tip-splitter', state: 'building' }),
    rec({ id: 'old', slug: 'tip-splitter', state: 'merged' }),
    rec({ id: 'rdy', slug: 'habit', state: 'pending', apps: ['habit'] }),
    rec({ id: 'ps1', slug: 'ps', state: 'failed', apps: ['photo-sorter'] }),
    rec({ id: 'ps2', slug: 'ps2', state: 'pending', app: 'photo-sorter' }),
  ];
  const t = tiles(APPS, h, ['tuner', 'gone']);
  assert.deepEqual(t.map((x) => x.kind), ['app', 'app', 'build', 'build']);
  assert.equal(t[0].app.dir, 'tuner');
  assert.equal(t[0].build.id, 'ch');
  assert.equal(t[1].app.dir, 'photo-sorter');
  assert.equal(t[1].build.id, 'ps2', 'ready beats failed on the badge');
  assert.deepEqual(t.slice(2).map((x) => [x.build.id, x.label]), [['new', 'Tip Splitter'], ['rdy', 'Habit']]);
  assert.deepEqual(tiles(APPS, [], []).map((x) => x.app.dir), ['photo-sorter', 'tuner']);
});

test('entries flatten follow-ups newest first and tag the first prompt of an app', () => {
  const h = [
    rec({ id: 'b2', slug: 'tuner', app: 'tuner', state: 'pending', request: 'cents', changes: [{ text: 'c1', at: at(1) }, { text: 'c2', at: at(2) }], at: at(3) }),
    rec({ id: 'b1', slug: 'i-need', state: 'merged', request: 'i need a tuner', apps: ['tuner'], at: at(0) }),
    rec({ id: 'o', slug: 'other', state: 'merged', request: 'other', apps: ['other'], at: at(0) }),
  ];
  const e = entries(h, 'tuner');
  assert.deepEqual(e.map((x) => x.text), ['c2', 'c1', 'cents', 'i need a tuner']);
  assert.deepEqual(e.map((x) => x.first), [false, false, false, true]);
  assert.deepEqual(e.map((x) => x.id), ['b2:1', 'b2:0', 'b2:req', 'b1:req']);
  assert.equal(entries(h, null).length, 5);
  assert.ok(entries(h, null).every((x) => !x.first));
  const only = entries([h[0]], 'tuner');
  assert.equal(only[only.length - 1].first, false, 'a change build is not the first prompt');
  assert.deepEqual(entries(h, 'nothing'), []);
});

test('entryTag names the app or yolo', () => {
  assert.deepEqual(entryTag(rec({ app: 'tuner' }), APPS), { key: 'tuner', name: 'Tuner' });
  assert.deepEqual(entryTag(rec({ apps: ['photo-sorter'], state: 'merged' }), APPS), { key: 'photo-sorter', name: 'Photo Sorter' });
  assert.deepEqual(entryTag(rec({ slug: 'tip-splitter', state: 'building' }), APPS), { key: 'tip-splitter', name: 'Tip Splitter' });
  assert.deepEqual(entryTag(rec({ slug: 'host-fix', state: 'merged' }), APPS), { key: null, name: 'yolo' });
});

test('composerAction queues, continues or starts', () => {
  assert.deepEqual(composerAction([], 'tuner'), { kind: 'start', app: 'tuner' });
  assert.deepEqual(composerAction([rec({ app: 'tuner', state: 'requested' })], 'tuner'), { kind: 'queue', app: 'tuner' });
  assert.deepEqual(composerAction([rec({ id: 'p', app: 'tuner', state: 'pending', session: 's' })], 'tuner'), { kind: 'continue', id: 'p' });
  assert.deepEqual(composerAction([rec({ id: 'f', app: 'tuner', state: 'failed', session: 's' })], 'tuner'), { kind: 'continue', id: 'f' });
  assert.deepEqual(composerAction([rec({ id: 'p', app: 'tuner', state: 'pending', session: null })], 'tuner'), { kind: 'start', app: 'tuner' }, 'a solo-sent build has no session');
  assert.deepEqual(composerAction([rec({ id: 'm', app: 'tuner', state: 'merged', session: 's' })], 'tuner'), { kind: 'start', app: 'tuner' });
  const queue = { items: [{ id: 'q-1', app: 'tuner', text: 'a' }, { id: 'q-2', app: null, text: 'b' }], yolo: null };
  assert.deepEqual(composerAction([rec({ id: 'p', app: 'tuner', state: 'pending', session: 's' })], 'tuner', queue), { kind: 'queue', app: 'tuner' });
  assert.deepEqual(composerAction([], 'rueda', queue), { kind: 'start', app: 'rueda' }, 'another app\'s queue does not count');
});

test('composerAction holds text for a run in flight and answers a question', () => {
  const b = rec({ id: 'b', app: 'tuner', state: 'building', session: 's' });
  assert.deepEqual(composerAction([b], 'tuner'), { kind: 'hold', id: 'b' });
  const held = { items: [{ id: 'q-1', app: 'tuner', text: 'a', build: 'b' }], yolo: null };
  assert.deepEqual(composerAction([b], 'tuner', held), { kind: 'hold', id: 'b' });
  const lane = { items: [{ id: 'q-1', app: 'tuner', text: 'a', build: null }], yolo: null };
  assert.deepEqual(composerAction([b], 'tuner', lane), { kind: 'queue', app: 'tuner' });
  assert.deepEqual(composerAction([rec({ id: 'b', app: 'tuner', state: 'pending', session: 's' })], 'tuner', held), { kind: 'queue', app: 'tuner' });
  const st = rec({ id: 'b', app: 'tuner', state: 'failed', note: 'Stopped', session: 's' });
  assert.deepEqual(composerAction([st], 'tuner', lane), { kind: 'continue', id: 'b' });
  assert.deepEqual(composerAction([{ ...st, session: null }], 'tuner', lane), { kind: 'continue', id: 'b' });
  const lost = rec({ id: 'b', app: 'tuner', state: 'failed', note: 'spawn codex: ENOENT', session: null });
  assert.deepEqual(composerAction([lost], 'tuner'), { kind: 'continue', id: 'b' });
  assert.deepEqual(composerAction([lost], 'tuner', lane), { kind: 'continue', id: 'b' }, 'the lane cannot start while it is open');
  const q = rec({ id: 'k', app: 'tuner', state: 'asking', session: 's', question: { q: 'Which?', options: ['A', 'B'] } });
  assert.deepEqual(composerAction([q], 'tuner'), { kind: 'continue', id: 'k' });
  assert.deepEqual(composerAction([q], 'tuner', lane), { kind: 'continue', id: 'k' }, 'the answer is what frees the lane');
  assert.deepEqual(composerAction([rec({ id: 'k', app: 'tuner', state: 'asking', session: null })], 'tuner'), { kind: 'start', app: 'tuner' });
});

test('sendChoice: a run in flight takes the text or queues it as the next change', () => {
  assert.deepEqual(SEND_TO, ['run', 'queue']);
  const b = rec({ id: 'b', app: 'tuner', state: 'building', session: 's' });
  const hold = composerAction([b], 'tuner');
  assert.deepEqual(sendChoice(hold, 'run', 'tuner'), { kind: 'hold', id: 'b' });
  assert.deepEqual(sendChoice(hold, 'queue', 'tuner'), { kind: 'queue', app: 'tuner' });
  const lane = { items: [{ id: 'q-1', app: 'tuner', text: 'a', build: null }], yolo: null };
  assert.deepEqual(composerAction([b], 'tuner', lane), { kind: 'queue', app: 'tuner' });
  const y = yoloAction([rec({ id: 'y', state: 'building', session: 's' })], { items: [], yolo: 'y' });
  assert.deepEqual(sendChoice(y, 'queue', null), { kind: 'queue', app: null });
  const q = rec({ id: 'k', app: 'tuner', state: 'asking', session: 's', question: { q: 'Which?', options: ['A', 'B'] } });
  assert.deepEqual(sendChoice(composerAction([q], 'tuner'), 'queue', 'tuner'), { kind: 'continue', id: 'k' });
  assert.deepEqual(sendChoice(composerAction([], 'tuner'), 'queue', 'tuner'), { kind: 'start', app: 'tuner' });
});

test('a failed build offers Retry, which posts to the retry route', () => {
  const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  assert.match(js, /if \(rec\.state === 'failed' && !rebase\) \{\n\s+const r = el\('button', '', 'Retry'\);/);
  assert.match(js, /\/api\/build\/\$\{encodeURIComponent\(rec\.id\)\}\/retry`/);
});

test('the composer has a send chip, hidden until a run is in flight', () => {
  const html = fs.readFileSync(new URL('../host/launcher/index.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  assert.match(html, /<button id="cto" class="chip" type="button" aria-label="Send to" hidden>/);
  assert.ok(html.indexOf('id="ceffort"') < html.indexOf('id="cto"'));
  assert.match(js, /const logAction = \(dir\) => sendChoice\(rawAction\(dir\), sendTo, dir\);/);
  assert.match(js, /'Add to this run'/);
  assert.match(js, /'Queue as the next change'/);
});

test('yoloAction does the same for the yolo lane\'s build', () => {
  assert.deepEqual(yoloAction([], { items: [], yolo: null }), { kind: 'queue', app: null });
  assert.deepEqual(yoloAction([], null), { kind: 'queue', app: null });
  const b = rec({ id: 'y', state: 'building', session: 's' });
  assert.deepEqual(yoloAction([b], { items: [], yolo: 'y' }), { kind: 'hold', id: 'y' });
  assert.deepEqual(yoloAction([b], { items: [{ id: 'q', app: null, text: 't', build: 'y' }], yolo: 'y' }), { kind: 'hold', id: 'y' });
  assert.deepEqual(yoloAction([b], { items: [{ id: 'q', app: null, text: 't' }], yolo: 'y' }), { kind: 'queue', app: null });
  assert.deepEqual(yoloAction([b], { items: [{ id: 'q', app: 'tuner', text: 't' }], yolo: 'y' }), { kind: 'hold', id: 'y' }, 'an app\'s lane is another lane');
  assert.deepEqual(yoloAction([rec({ id: 'y', state: 'asking', session: 's' })], { items: [], yolo: 'y' }), { kind: 'continue', id: 'y' });
  assert.deepEqual(yoloAction([rec({ id: 'y', state: 'pending', session: 's' })], { items: [], yolo: 'y' }), { kind: 'queue', app: null });
  assert.equal(yoloWaits([], { items: [{ id: 'q', app: null, text: 't', build: 'y' }], yolo: null }), false);
});

test('asking is open, waits on the owner, and badges ahead of ready', () => {
  const q = rec({ id: 'k', app: 'tuner', state: 'asking' });
  assert.ok(isOpen(q));
  assert.ok(!isActive(q));
  assert.ok(!isReady(q));
  assert.equal(stateLabel(q), 'Question');
  const t = tiles(APPS, [rec({ id: 'p', app: 'tuner', state: 'pending' }), q], []);
  assert.equal(t.find((x) => x.app.dir === 'tuner').build.id, 'k');
  assert.equal(latestEntryId(q), 'k:req');
  assert.equal(latestEntryId(rec({ id: 'k', changes: [{ text: 'a' }, { text: 'b' }] })), 'k:1');
});

test('a stopped build reads Stopped, not Failed', () => {
  const s = rec({ state: 'failed', note: 'Stopped' });
  assert.equal(stateLabel(s), 'Stopped');
  assert.ok(isStopped(s));
  assert.ok(isOpen(s));
  assert.equal(stateLabel(rec({ state: 'failed', note: 'agent killed' })), 'Failed');
  assert.ok(!isStopped(rec({ state: 'failed', note: 'stopped' })));
  assert.ok(!isStopped(rec({ state: 'dropped', note: 'Stopped' })));
});

test('entries and queuedFor carry held items and question records', () => {
  const queue = { items: [{ id: 'q-1', app: 'tuner', text: 'a', build: 'b' }, { id: 'q-2', app: 'tuner', text: 'c', build: null }], yolo: null };
  assert.deepEqual(queuedFor(queue, 'tuner').map((i) => [i.id, i.build]), [['q-2', null], ['q-1', 'b']]);
  const h = [rec({ id: 'k', app: 'tuner', state: 'asking', request: 'r', changes: [{ text: 'c', at: at(1) }] })];
  assert.deepEqual(entries(h, 'tuner').map((e) => e.id), ['k:0', 'k:req']);
});

test('model and effort: app beats yolo beats the provider default', () => {
  assert.deepEqual(EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(providerOf('codex'), PROVIDERS.codex);
  assert.equal(providerOf('nope'), PROVIDERS.claude);
  assert.equal(providerOf(undefined), PROVIDERS.claude);
  assert.deepEqual(buildDefaults('claude', 'change'), { model: 'sonnet', effort: 'high' });
  assert.deepEqual(buildDefaults('claude', 'create'), { model: 'opus', effort: 'high' });
  assert.deepEqual(buildDefaults(PROVIDERS.codex, 'create'), { model: 'gpt-6.2-sol', effort: 'high' });
  buildDefaults('claude', 'change').model = 'x';
  assert.equal(PROVIDERS.claude.change.model, 'sonnet');

  const one = ['claude'];
  assert.deepEqual(effective({ agents: one, kind: 'change' }), { agent: 'claude', model: 'sonnet', effort: 'high' });
  assert.deepEqual(effective({ agents: one, kind: 'create', yolo: { model: 'fable', effort: 'max' } }), { agent: 'claude', model: 'fable', effort: 'max' });
  assert.deepEqual(effective({ agents: one, kind: 'change', yolo: { model: 'opus', effort: 'low' }, app: { effort: 'xhigh' } }), { agent: 'claude', model: 'opus', effort: 'xhigh' });
  assert.deepEqual(effective({ agents: one, kind: 'change', yolo: null, app: { model: 'haiku' } }), { agent: 'claude', model: 'haiku', effort: 'high' });
  assert.deepEqual(effective({ agents: ['codex'], kind: 'change', yolo: { model: 'gpt-6.2-sol', effort: 'max' }, app: { model: 'opus' } }), { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
  assert.deepEqual(effective({ agents: one, kind: 'change', yolo: { model: 7, effort: null } }), { agent: 'claude', model: 'sonnet', effort: 'high' });
  assert.deepEqual(effective({ kind: 'create' }), { agent: 'claude', model: 'opus', effort: 'high' });
  assert.deepEqual(effective({ agents: [], kind: 'create' }), { agent: 'claude', model: 'opus', effort: 'high' });
});

test('the models the host read replace the list, and a saved pick moves to its family\'s newest', () => {
  const { models, change, create } = PROVIDERS.codex;
  try {
    offerModels({ codex: ['gpt-7-astra', 'gpt-7.1-sol'], nope: ['x'], claude: [] });
    assert.deepEqual(modelChoices(['codex']).map((c) => c.model), ['gpt-7-astra', 'gpt-7.1-sol']);
    assert.equal(buildDefaults('codex', 'create').model, 'gpt-7.1-sol');
    assert.equal(buildDefaults('codex', 'change').model, 'gpt-7-astra', 'the first when the family is gone');
    assert.equal(effective({ agents: ['codex'], kind: 'change', yolo: { agent: 'codex', model: 'gpt-5.6-sol' } }).model, 'gpt-7.1-sol');
    assert.equal(PROVIDERS.claude.models[0], 'fable');
    offerModels(undefined);
    assert.equal(PROVIDERS.codex.models.length, 2);
  } finally { Object.assign(PROVIDERS.codex, { models, change, create }); }
});

test('effective picks the agent: the app\'s, else yolo\'s, else the configured one', () => {
  const both = ['claude', 'codex'];
  assert.deepEqual(effective({ agents: both, kind: 'change' }), { agent: 'claude', model: 'sonnet', effort: 'high' });
  assert.deepEqual(effective({ agents: ['codex', 'claude'], kind: 'create' }), { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
  assert.deepEqual(effective({ agents: both, kind: 'change', yolo: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' } }), { agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
  assert.deepEqual(effective({ agents: both, kind: 'change', yolo: { agent: 'claude', model: 'opus', effort: 'low' }, app: { agent: 'codex' } }), { agent: 'codex', model: 'gpt-6.1-terra', effort: 'low' });
  assert.deepEqual(effective({ agents: both, kind: 'change', yolo: { agent: 'claude', model: 'opus', effort: 'max' }, app: { agent: 'codex', model: 'gpt-6.2-sol' } }), { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
  assert.deepEqual(effective({ agents: ['claude'], kind: 'change', yolo: { agent: 'codex', model: 'gpt-6.2-sol' }, app: { model: 'opus' } }), { agent: 'claude', model: 'opus', effort: 'high' });
  assert.deepEqual(effective({ agents: both, kind: 'change', yolo: { agent: 'gemini' } }), { agent: 'claude', model: 'sonnet', effort: 'high' });
});

test('a pref stored before agents were picked means the configured agent', () => {
  const old = parsePick('{"model":"opus","effort":"max"}');
  assert.deepEqual(effective({ agents: ['claude', 'codex'], kind: 'change', yolo: old }), { agent: 'claude', model: 'opus', effort: 'max' });
  assert.deepEqual(effective({ agents: ['codex', 'claude'], kind: 'change', yolo: old }), { agent: 'codex', model: 'gpt-6.1-terra', effort: 'high' });
  assert.deepEqual(effective({ agents: ['claude', 'codex'], kind: 'change', yolo: { agent: 'claude', model: 'sonnet' }, app: { model: 'haiku' } }), { agent: 'claude', model: 'haiku', effort: 'high' });
});

test('overrideFor keeps only what differs from the yolo-wide value', () => {
  const base = { agent: 'claude', model: 'sonnet', effort: 'high' };
  assert.equal(overrideFor(base, { agent: 'claude', model: 'sonnet', effort: 'high' }), null);
  assert.deepEqual(overrideFor(base, { agent: 'claude', model: 'opus', effort: 'high' }), { agent: 'claude', model: 'opus' });
  assert.deepEqual(overrideFor(base, { agent: 'claude', model: 'opus', effort: 'low' }), { agent: 'claude', model: 'opus', effort: 'low' });
  assert.deepEqual(overrideFor(base, { agent: 'claude', model: 'sonnet', effort: 'low' }), { effort: 'low' });
  assert.deepEqual(overrideFor(base, { agent: 'codex', model: 'gpt-6.1-terra', effort: 'high' }), { agent: 'codex', model: 'gpt-6.1-terra' });
  assert.deepEqual(overrideFor({ model: 'sonnet', effort: 'high' }, { model: 'opus', effort: 'high' }), { model: 'opus' });
  assert.equal(overrideFor(base, null), null);
  const next = { agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' };
  const o = overrideFor(base, next);
  assert.deepEqual(effective({ agents: ['claude', 'codex'], kind: 'change', yolo: base, app: o }), next);
});

test('agentsOf reads the baked list, else the configured agent', () => {
  assert.deepEqual(agentsOf(['claude', 'codex'], 'claude'), ['claude', 'codex']);
  assert.deepEqual(agentsOf(['codex', 'claude'], 'codex'), ['codex', 'claude']);
  assert.deepEqual(agentsOf(['codex', 'nope', 'codex'], 'codex'), ['codex']);
  assert.deepEqual(agentsOf(undefined, 'codex'), ['codex']);
  assert.deepEqual(agentsOf([], 'claude'), ['claude']);
  assert.deepEqual(agentsOf(null, 'toString'), ['claude']);
  assert.deepEqual(agentsOf(['constructor'], undefined), ['claude']);
});

test('pickModel sets agent and model together and keeps an effort the provider lists', () => {
  const cur = { agent: 'claude', model: 'sonnet', effort: 'max' };
  assert.deepEqual(pickModel(cur, 'claude', 'opus', 'change'), { agent: 'claude', model: 'opus', effort: 'max' });
  assert.deepEqual(pickModel(cur, 'codex', 'gpt-6.2-sol', 'change'), { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
  assert.deepEqual(pickModel({ ...cur, effort: 'low' }, 'codex', 'gpt-6.2-sol', 'create'), { agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
  assert.deepEqual(pickModel(null, 'claude', 'haiku', 'create'), { agent: 'claude', model: 'haiku', effort: 'high' });
});

test('withChoice lays the chips\' choices over the pick in effect', () => {
  const base = { agent: 'claude', model: 'sonnet', effort: 'max' };
  const none = { agent: null, model: null, effort: null };
  const both = ['claude', 'codex'];
  assert.deepEqual(withChoice(base, none, 'change', both), base);
  assert.deepEqual(withChoice(base, null, 'change'), base);
  assert.deepEqual(withChoice(base, { ...none, effort: 'low' }, 'change', both), { ...base, effort: 'low' });
  assert.deepEqual(withChoice(base, { agent: 'claude', model: 'opus', effort: null }, 'change', both), { agent: 'claude', model: 'opus', effort: 'max' });
  assert.deepEqual(withChoice(base, { agent: 'codex', model: 'gpt-6.2-sol', effort: null }, 'change', both), { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
  assert.deepEqual(withChoice(base, { agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' }, 'change', both), { agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
  assert.deepEqual(withChoice(base, { agent: 'codex', model: 'gpt-6.2-sol', effort: null }, 'change', ['claude']), base);
  assert.deepEqual(withChoice(base, { agent: 'codex', model: 'gpt-6.2-sol', effort: null }, 'change'), base);
});

test('modelChoices groups models by provider only when there are two agents', () => {
  const one = modelChoices(['claude']);
  assert.ok(one.every((c) => !c.group));
  assert.deepEqual(one.map((c) => c.label), ['Fable', 'Opus', 'Sonnet', 'Haiku']);
  assert.deepEqual(one[0], { agent: 'claude', model: 'fable', label: 'Fable' });
  const two = modelChoices(['codex', 'claude']);
  assert.deepEqual(two.map((c) => c.group || `${c.agent}/${c.model}`), [
    'Codex', 'codex/gpt-6.2-sol', 'codex/gpt-6.1-terra', 'Claude', 'claude/fable', 'claude/opus', 'claude/sonnet', 'claude/haiku',
  ]);
  assert.deepEqual(modelChoices(['claude', 'nope']).filter((c) => c.group), []);
  assert.deepEqual(modelChoices(undefined), []);
});

test('pickLabel names the provider when more than one agent is installed', () => {
  const p = { agent: 'claude', model: 'sonnet', effort: 'high' };
  assert.equal(pickLabel(p, ['claude']), 'Sonnet · High');
  assert.equal(pickLabel(p, ['claude', 'codex']), 'Claude · Sonnet · High');
  assert.equal(pickLabel({ agent: 'codex', model: 'gpt-6.1-terra', effort: 'xhigh' }, ['claude', 'codex']), 'Codex · gpt-6.1-terra · Extra high');
  for (const s of [pickLabel(p, ['claude', 'codex'])]) assert.ok(!s.includes('—') && !s.includes('Default'));
});

test('sessionPick sends model and effort only to a session of the picked agent', () => {
  const pick = { agent: 'claude', model: 'opus', effort: 'low' };
  assert.deepEqual(sessionPick({ agent: 'claude' }, pick, 'claude'), { model: 'opus', effort: 'low' });
  assert.deepEqual(sessionPick({ agent: 'codex' }, pick, 'claude'), {});
  assert.deepEqual(sessionPick({}, pick, 'claude'), { model: 'opus', effort: 'low' });
  assert.deepEqual(sessionPick({}, pick, 'codex'), {});
  assert.deepEqual(sessionPick(undefined, pick, 'claude'), { model: 'opus', effort: 'low' });
  assert.ok(!('agent' in sessionPick({ agent: 'claude' }, pick, 'claude')));
});

test('attachments: the image types, the cap, and the status line', () => {
  assert.deepEqual(ATTACH_TYPES, ['image/jpeg', 'image/png', 'image/heic', 'image/webp']);
  assert.equal(ATTACH_MAX, 4);
  for (const t of ATTACH_TYPES) assert.ok(attachable(t), t);
  for (const t of ['', 'image/gif', 'image/svg+xml', 'application/pdf', undefined]) assert.ok(!attachable(t), String(t));
  assert.equal(photosLabel([]), '');
  assert.equal(photosLabel(undefined), '');
  assert.equal(photosLabel(['a.jpg']), '1 photo');
  assert.equal(photosLabel(['a.jpg', 'b.png', 'c.webp']), '3 photos');
  assert.equal(photosLabel(2), '2 photos');
  assert.equal(photosLabel('1'), '1 photo');
  assert.equal(photosLabel('0'), '');
  assert.equal(withPhotos('Ready to merge', ['a.jpg', 'b.jpg']), 'Ready to merge · 2 photos');
  assert.equal(withPhotos('Ready to merge', []), 'Ready to merge');
  assert.equal(withPhotos('Building', '1'), 'Building · 1 photo');
});

test('entries carry the attachments of the request or follow-up they belong to', () => {
  const h = [rec({ id: 'k', app: 'tuner', state: 'pending', attach: ['a.jpg'], changes: [{ text: 'c', at: at(1), attach: ['b.png', 'c.png'] }, { text: 'd', at: at(2) }] })];
  assert.deepEqual(entries(h, 'tuner').map((e) => [e.id, e.attach]), [['k:1', []], ['k:0', ['b.png', 'c.png']], ['k:req', ['a.jpg']]]);
  assert.deepEqual(entries([rec({ id: 'z', app: 'tuner', attach: 'x' })], 'tuner')[0].attach, []);
});

test('parsePick and askOn read the stored prefs', () => {
  assert.equal(parsePick(''), null);
  assert.equal(parsePick(null), null);
  assert.equal(parsePick('{bad'), null);
  assert.equal(parsePick('[1]'), null);
  assert.equal(parsePick('"x"'), null);
  assert.deepEqual(parsePick('{"model":"opus"}'), { model: 'opus' });
  assert.equal(askOn(null, null), true, 'on by default');
  assert.equal(askOn('', ''), true);
  assert.equal(askOn('0', null), false);
  assert.equal(askOn('0', ''), false, "'' follows yolo");
  assert.equal(askOn('0', '1'), true);
  assert.equal(askOn('1', '0'), false);
});

test('labelOf names models and efforts', () => {
  assert.deepEqual(['sonnet', 'opus', 'fable', 'haiku'].map(labelOf), ['Sonnet', 'Opus', 'Fable', 'Haiku']);
  assert.deepEqual(EFFORTS.map(labelOf), ['Low', 'Medium', 'High', 'Extra high', 'Max']);
  assert.equal(labelOf('gpt-6.1-terra'), 'gpt-6.1-terra');
  assert.equal(labelOf(null), '');
  for (const v of [...EFFORTS, ...PROVIDERS.claude.models]) assert.ok(!labelOf(v).includes('—') && labelOf(v) !== 'Default');
});

test('parseFrames splits data frames on blank lines and carries the rest', () => {
  const a = parseFrames('data: {"t":"line","kind":"text","text":"hi"}\n\n: ping\n\ndata: {"t":"state","state":"bui');
  assert.deepEqual(a.frames, [{ t: 'line', kind: 'text', text: 'hi' }]);
  assert.equal(a.rest, 'data: {"t":"state","state":"bui');
  const b = parseFrames(a.rest + 'lding","note":null}\n\ndata: {"t":"end"}\n\n');
  assert.deepEqual(b.frames, [{ t: 'state', state: 'building', note: null }, { t: 'end' }]);
  assert.equal(b.rest, '');
  assert.deepEqual(parseFrames('data: nope\n\ndata:{"t":"end"}\r\n\r\n').frames, [{ t: 'end' }]);
  assert.deepEqual(parseFrames(''), { frames: [], rest: '' });
});

test('groupTurns folds runs of tool lines into steps', () => {
  const lines = [
    { kind: 'note', text: 'Run started' },
    { kind: 'tool', text: 'Read a' },
    { kind: 'tool', text: 'Edit apps/tip/index.html' },
    { kind: 'text', text: 'Done editing.' },
    { kind: 'tool', text: 'Bash npm test' },
    { kind: 'result', text: 'Done in 3 turns' },
    { kind: 'raw', text: 'x' },
  ];
  const g = groupTurns(lines);
  assert.deepEqual(g.map((i) => i.kind), ['note', 'steps', 'text', 'steps', 'result', 'raw']);
  assert.deepEqual(g[1], { kind: 'steps', count: 2, last: 'Edit apps/tip/index.html', lines: ['Read a', 'Edit apps/tip/index.html'] });
  assert.equal(stepsLabel(g[1]), '2 steps · Edit apps/tip/index.html');
  assert.equal(stepsLabel(g[3]), '1 step · Bash npm test');
  assert.deepEqual(groupTurns([]), []);
  assert.deepEqual(groupTurns(null), []);
  assert.equal(lines.length, 7);
  assert.ok(isLiveLine({ kind: 'tool' }) && isLiveLine({ kind: 'text' }));
  assert.ok(!isLiveLine({ kind: 'note' }) && !isLiveLine(null));
});

test('queuedFor lists a log\'s waiting instructions newest first', () => {
  const queue = { items: [{ id: 'q-1', app: 'tuner', text: 'a' }, { id: 'q-2', app: null, text: 'b' }, { id: 'q-3', app: 'tuner', text: 'c' }], yolo: null };
  assert.deepEqual(queuedFor(queue).map((i) => i.id), ['q-3', 'q-2', 'q-1'], 'the yolo log shows every lane');
  assert.deepEqual(queuedFor(queue, 'tuner').map((i) => i.id), ['q-3', 'q-1']);
  assert.deepEqual(queuedFor(queue, 'rueda'), []);
  assert.deepEqual(queuedFor(null), []);
  assert.deepEqual(queuedFor({}, 'tuner'), []);
});

test('yoloWaits while the lane\'s last build is open or others wait', () => {
  assert.equal(yoloWaits([], null), false);
  assert.equal(yoloWaits([], { items: [], yolo: null }), false);
  assert.equal(yoloWaits([rec({ id: 'y', state: 'pending' })], { items: [], yolo: 'y' }), true);
  assert.equal(yoloWaits([rec({ id: 'y', state: 'failed' })], { items: [], yolo: 'y' }), true);
  assert.equal(yoloWaits([rec({ id: 'y', state: 'merged' })], { items: [], yolo: 'y' }), false);
  assert.equal(yoloWaits([rec({ id: 'y', state: 'dropped' })], { items: [], yolo: 'y' }), false);
  assert.equal(yoloWaits([], { items: [{ id: 'q-1', app: 'tuner', text: 'a' }], yolo: null }), false, 'an app\'s queue is another lane');
  assert.equal(yoloWaits([], { items: [{ id: 'q-1', app: null, text: 'a' }], yolo: null }), true);
});


test('remaining and eta count the estimate down from started, then up past it', () => {
  const h = [rec({ id: 'a', started: at(0), built: at(10) })];
  const b = rec({ id: 'b', state: 'building', started: at(0) });
  assert.equal(remaining(b, h, Date.parse(at(4))), 360);
  assert.equal(remaining(b, h, Date.parse(at(12))), -120);
  assert.equal(remaining(rec({ state: 'building', started: null, at: 'bad' }), h), null);
  assert.equal(eta(b, h, Date.parse(at(4))), '6:00 left');
  assert.equal(eta(b, h, Date.parse(at(4)) + 1500), '5:59 left');
  assert.equal(eta(b, h, Date.parse(at(9.9))), '0:06 left');
  assert.equal(eta(b, h, Date.parse(at(10))), '0:00 left');
  assert.equal(eta(b, h, Date.parse(at(12)) + 5000), '2:05 over');
  assert.equal(eta(b, [], Date.parse(at(0))), `${FALLBACK_SECONDS / 60}:00 left`);
  const h2 = [...h, rec({ id: 'c', app: 'tuner', started: at(0), built: at(2) })];
  assert.equal(eta(rec({ state: 'building', app: 'tuner', started: at(0) }), h2, Date.parse(at(1))), '1:00 left');
});

test('ringText is the countdown as digits alone, for the inside of a ring', () => {
  const h = [rec({ id: 'a', started: at(0), built: at(10) })];
  const b = rec({ id: 'b', state: 'building', started: at(0) });
  assert.equal(ringText(b, h, Date.parse(at(4))), '6:00');
  assert.equal(ringText(b, h, Date.parse(at(9.9))), '0:06');
  assert.equal(ringText(b, h, Date.parse(at(10))), '0:00');
  assert.equal(ringText(b, h, Date.parse(at(12)) + 5000), '+2:05');
  assert.equal(eta(b, h, Date.parse(at(4))), '6:00 left');
  assert.equal(ringText(rec({ state: 'requested', at: at(0) }), h, Date.parse(at(1))), '');
  assert.equal(ringText(rec({ state: 'building', started: null, at: 'bad' }), h), '');
  assert.equal(ringText(rec({ state: 'pending', started: at(0) }), h, Date.parse(at(1))), '');
});

test('isMerging is the host\'s flag on an open build, and the page reads it for both buttons and the poll', async () => {
  const { isMerging } = await import('../host/launcher/model.js');
  assert.equal(isMerging(rec({ state: 'pending', merging: true })), true);
  assert.equal(isMerging(rec({ state: 'laptop-only', merging: true })), true);
  assert.equal(isMerging(rec({ state: 'pending' })), false);
  assert.equal(isMerging(rec({ state: 'pending', merging: 'yes' })), false);
  assert.equal(isMerging(rec({ state: 'merged', merging: true })), false);
  const page = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  assert.match(page, /m\.disabled = merging \|\|/);
  assert.match(page, /other\.block\(merging\);/);
  assert.match(page, /await mergeInFlight\(rec\.id, e\)\) \{ await load\(\); return; \}/);
  assert.match(page, /pollEvery\(history, queue, \{ overApp, syncDue \}\)/);
});

test('stateLabel', () => {
  const now = Date.parse(at(3));
  assert.equal(stateLabel(rec({ state: 'requested' })), 'Queued');
  const h = [rec({ id: 'a', started: at(0), built: at(10) })];
  assert.equal(stateLabel(rec({ state: 'building', started: at(0) }), h, now), 'Building, 7:00 left');
  assert.equal(stateLabel(rec({ state: 'building', started: at(-12) }), h, now), 'Building, 5:00 over');
  assert.equal(stateLabel(rec({ state: 'building', started: 'bad', at: 'bad' }), h, now), 'Building');
  assert.equal(stateLabel(rec({ state: 'pending' })), 'Ready to merge');
  assert.equal(stateLabel(rec({ state: 'laptop-only' })), 'Ready to merge');
  assert.equal(stateLabel(rec({ state: 'needs-rebase' })), 'Needs rebase');
  assert.equal(isReady(rec({ state: 'needs-rebase' })), false);
  assert.equal(needsRebase(rec({ state: 'needs-rebase' })), true);
  assert.equal(needsRebase(rec({ state: 'failed', changes: [{ text: 'x' }, { text: REBASE_TEXT }] })), true);
  assert.equal(needsRebase(rec({ state: 'failed', changes: [{ text: REBASE_TEXT }, { text: 'x' }] })), false);
  assert.equal(needsRebase(rec({ state: 'failed' })), false);
  assert.equal(needsRebase(rec({ state: 'pending', changes: [{ text: REBASE_TEXT }] })), false);
  assert.equal(stateLabel(rec({ state: 'failed' })), 'Failed');
  assert.match(stateLabel(rec({ state: 'merged', at: T0 })), /^Merged \w+ \d+$/);
  assert.match(stateLabel(rec({ state: 'dropped', at: T0 })), /^Dropped /);
  for (const r of [rec({ state: 'requested' }), rec({ state: 'merged' })]) assert.ok(!stateLabel(r).includes('—'));
});

test('sessionUrl is solo\'s session deep link', () => {
  const id = '5b57cc0d-79c5-490b-a94c-ab6a0609224c';
  assert.equal(sessionUrl(rec({ session: id }), 'https://solo.example'), `https://solo.example/?session=${id}#sessions`);
  assert.equal(sessionUrl(rec({ session: id }), 'https://solo.example/'), `https://solo.example/?session=${id}#sessions`);
  assert.equal(sessionUrl(rec({ session: null }), 'https://solo.example'), null);
  assert.equal(sessionUrl(rec({ session: id }), null), null);
  assert.equal(sessionUrl(rec({ session: id }), ''), null);
  assert.equal(sessionUrl(rec({ session: 'a/b?c' }), 'https://solo.example'), null, 'an id that is not an id');
  assert.equal(sessionUrl(rec({ session: 'short' }), 'https://solo.example'), null);
});

test('autoMerges and willAutoMerge', () => {
  assert.deepEqual(AUTO_MERGE, ['apps', 'changelog']);
  assert.ok(autoMerges(['apps']));
  assert.ok(autoMerges(['apps', 'changelog']));
  assert.ok(!autoMerges(['apps', 'test']), 'test/ is yolo');
  assert.ok(!autoMerges(['apps', 'host']));
  assert.ok(!autoMerges(['Shell']));
  assert.ok(!autoMerges([]));
  assert.ok(!autoMerges(null));
  assert.ok(willAutoMerge(rec({ state: 'pending', by: 'launcher', touched: ['apps'] })));
  assert.ok(!willAutoMerge(rec({ state: 'pending', by: 'solo', touched: ['apps'] })));
  assert.ok(!willAutoMerge(rec({ state: 'pending', by: 'launcher', touched: ['apps'], note: 'merge skipped: host busy' })));
  assert.ok(!willAutoMerge(rec({ state: 'pending', by: 'launcher', touched: ['host'] })));
  assert.ok(!willAutoMerge(rec({ state: 'building', by: 'launcher', touched: ['apps'] })));
  assert.deepEqual(TAP_ONLY, ['test/app-security.test.mjs', 'host/app-lint.mjs', 'docs/BUILD-BRIEF.md']);
  assert.ok(!autoMerges(['test'], ['test/other.test.mjs']));
  assert.ok(!autoMerges(['apps', 'test'], ['apps/x/index.html', 'test/app-security.test.mjs']));
  assert.ok(!autoMerges(['host'], ['host/app-lint.mjs']));
  assert.ok(!willAutoMerge(rec({ state: 'pending', by: 'launcher', touched: ['apps'], allows: [{ file: 'apps/x/a.js', text: 'x' }] })));
  assert.ok(!willAutoMerge(rec({ state: 'pending', by: 'launcher', touched: ['apps', 'test'], tapOnly: ['test/app-security.test.mjs'] })));
  assert.ok(!willAutoMerge(rec({ state: 'pending', by: 'launcher', touched: ['apps', 'test'], tapOnly: [] })));
  assert.ok(willAutoMerge(rec({ state: 'pending', by: 'launcher', touched: ['apps'], allows: [] })));
});

test('restoreTargets skips the deployed version and stops five back', () => {
  const h = [];
  for (let i = 0; i < 8; i++) h.push(rec({ id: `m${i}`, state: 'merged', apps: ['tuner'], commit: 'c'.repeat(40), at: at(-i) }));
  h.splice(2, 0, rec({ id: 'old', state: 'merged', apps: ['tuner'], commit: null }));
  h.splice(2, 0, rec({ id: 'tests-only', state: 'merged', app: 'tuner', apps: [], commit: 'e'.repeat(40) }));
  h.splice(3, 0, rec({ id: 'other', state: 'merged', apps: ['dice'], commit: 'd'.repeat(40) }));
  h.unshift(rec({ id: 'open', state: 'pending', app: 'tuner' }));
  assert.deepEqual(restoreTargets(h, 'tuner'), ['m1', 'm2', 'm3', 'm4', 'm5']);
  assert.deepEqual(restoreTargets(h, 'dice'), []);
  assert.deepEqual(restoreTargets([], 'tuner'), []);
});

test('newlyMerged finds records that landed since the last poll', () => {
  const before = [rec({ id: 'a', state: 'building' }), rec({ id: 'b', state: 'merged' }), rec({ id: 'c', state: 'pending' })];
  const after = [rec({ id: 'a', state: 'merged' }), rec({ id: 'b', state: 'merged' }), rec({ id: 'c', state: 'dropped' }), rec({ id: 'd', state: 'merged' })];
  assert.deepEqual(newlyMerged(before, after).map((r) => r.id), ['a', 'd'], 'd was made and merged between two polls');
  assert.deepEqual(newlyMerged(null, after), [], 'the first load reports nothing');
});

test('safeSvg keeps a plain drawing and drops anything live', () => {
  const ok = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 3l18 18"/></svg>';
  assert.equal(safeSvg(` ${ok}\n`), ok);
  for (const bad of [
    '<svg><script>1</script></svg>',
    '<svg onload="x"></svg>',
    '<svg><a href="javascript:1"/></svg>',
    '<svg><foreignObject/></svg>',
    '<svg><use href="x"/></svg>',
    '<svg><g/onclick="alert(1)"/></svg>',
    '<svg><a href="javascript&#58;alert(1)">x</a></svg>',
    '<svg><image href="http://x/"/></svg>',
    '<svg><!-- c --><path d="M1 1"/></svg>',
    '<div></div>',
    '<svg></svg><script>',
    `<svg>${'x'.repeat(20000)}</svg>`,
    '',
    null,
  ]) assert.equal(safeSvg(bad), '', String(bad).slice(0, 30));
});

test('iconMask is a data url the svg cannot end, and the launcher never parses app markup', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 3l18 18" stroke="#fff"/></svg>';
  const v = iconMask(svg);
  assert.match(v, /^url\("data:image\/svg\+xml,[^"\\\s()]*"\)$/);
  assert.equal(decodeURIComponent(v.slice('url("data:image/svg+xml,'.length, -2)), svg);
  const hostile = iconMask('<svg>"); background: url(http://x/");\\\n</svg>');
  assert.equal(hostile.indexOf('"', 5), hostile.length - 2, 'no quote before the closing one');
  assert.ok(!/[\\\n]/.test(hostile));
  const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|DOMParser|createContextualFragment/.test(js), 'no markup parsing in the launcher');
  assert.match(js, /mask-image', url\)/);
});

test('home swipes in from the right edge, the log swipes back from the left', () => {
  assert.ok(atSwipeEdge('home', 380, 390, 24));
  assert.ok(!atSwipeEdge('home', 10, 390, 24));
  assert.ok(atSwipeEdge('log', 10, 390, 24));
  assert.ok(!atSwipeEdge('log', 380, 390, 24));
});

test('menuPlace keeps the menu inside the visible viewport', () => {
  const menu = { width: 220, height: 360 };
  const full = { left: 0, top: 0, width: 390, height: 844 };
  const chip = { left: 60, top: 760, bottom: 792 };
  assert.deepEqual(menuPlace(chip, menu, full), { left: 60, top: 394, maxHeight: 746 });
  const kb = { left: 0, top: 336, width: 390, height: 508 };
  const tall = { width: 220, height: 480 };
  const p = menuPlace(chip, tall, kb);
  assert.equal(p.top, 344);
  assert.equal(p.maxHeight, 760 - 6 - 344);
  assert.ok(p.top >= kb.top && p.top + Math.min(tall.height, p.maxHeight) <= chip.top);
  const row = { left: 16, top: 40, bottom: 84 };
  assert.deepEqual(menuPlace(row, menu, full), { left: 16, top: 90, maxHeight: 844 - 8 - 90 });
  assert.equal(menuPlace({ left: 300, top: 760, bottom: 792 }, menu, full).left, 390 - 8 - 220);
  const land = { left: 0, top: 200, width: 844, height: 190 };
  const q = menuPlace({ left: 60, top: 350, bottom: 382 }, menu, land);
  assert.ok(q.top >= 208 && q.top + q.maxHeight <= 350 - 6);
});

test('bannerRows: a sync the phone refused is said, one that did not reach the Mac is left to the line', () => {
  const now = Date.parse(T0);
  const sync = syncProblem('tip/big.bin is over 50 MB');
  assert.deepEqual(bannerRows(null, { sync, now }), [['bad', 'Not synced: tip/big.bin is over 50 MB']]);
  assert.deepEqual(bannerRows(null, { sync, away: true, now }), []);
  for (const said of ['server unreachable: timed out (-1001)', 'This is not your Mac', 'This app has no key for your Mac']) assert.equal(syncProblem(said), '', said);
  assert.deepEqual(bannerRows({ install: { state: 'running' } }, { sync, now }), [['bad', 'Not synced: tip/big.bin is over 50 MB'], ['', 'Installing on phone']]);
});

test('bannerRows: install state', () => {
  const now = Date.parse(T0);
  assert.deepEqual(bannerRows({ install: { state: 'running' } }, { now }), [['', 'Installing on phone']]);
  assert.deepEqual(bannerRows({ install: { state: 'failed' } }, { now }), [['bad', 'Install failed']]);
  assert.deepEqual(bannerRows({ install: { state: 'failed', note: 'no device' } }, { now }), [['bad', 'Install failed\nno device']]);
  assert.deepEqual(bannerRows({ install: { state: 'ok', at: at(-9) } }, { now }), [['', 'Installed on phone']]);
  assert.deepEqual(bannerRows({ install: { state: 'ok', at: at(-11) } }, { now }), []);
  assert.deepEqual(bannerRows({ install: { state: 'idle' } }, { now }), []);
});

test('bannerRows: restart state', () => {
  const now = Date.parse(T0);
  assert.deepEqual(bannerRows({ restart: 'waiting' }, { now }), [['', 'Restarting host']]);
  assert.deepEqual(bannerRows({ restart: 'restarting' }, { now }), [['', 'Restarting host']]);
  assert.deepEqual(bannerRows({ restart: 'manual' }, { now }), [['bad', 'Host not restarted']]);
  assert.deepEqual(bannerRows({ install: { state: 'failed' }, restart: 'manual' }, { now }).map((r) => r[0]), ['bad', 'bad']);
  assert.deepEqual(bannerRows({ install: { state: 'running' }, restart: 'waiting' }, { now }).map((r) => r[0]), ['', '']);
});

test('checksCard: a row per app the page shows that fails the rules, and no card for anything else', () => {
  const apps = [{ dir: 'countdowns', name: 'Countdowns' }, { dir: 'hello', name: 'Hello' }, { dir: 'plain' }];
  const one = { app: 'hello', summary: '1 stylesheet rule', request: 'Bring hello up to the current app rules', counts: {} };
  assert.deepEqual(checksCard({ apps: [one] }, apps), { title: '1 app needs changes for the current rules', rows: [{ app: 'hello', name: 'Hello', summary: '1 stylesheet rule', request: 'Bring hello up to the current app rules' }] });
  const two = checksCard({ apps: [{ app: 'countdowns', summary: '2 scan findings (html-sink)', request: 'Bring countdowns up to the current app rules' }, one] }, apps);
  assert.equal(two.title, '2 apps need changes for the current rules');
  assert.deepEqual(two.rows.map((r) => r.name), ['Countdowns', 'Hello']);
  assert.deepEqual(checksCard({ apps: [{ app: 'plain' }] }, apps).rows, [{ app: 'plain', name: 'plain', summary: '', request: 'Bring plain up to the current app rules' }]);
  for (const body of [{ apps: [] }, { apps: [], error: 'the app checks could not be run' }, { apps: [one], error: 'x' }, null, undefined, 'Not found', [], { apps: 'x' }]) assert.equal(checksCard(body, apps), null, JSON.stringify(body));
  assert.equal(checksCard({ apps: [{ app: 'gone', summary: 's' }, { app: '../x' }, null, { app: 5 }] }, apps), null);
  assert.deepEqual(checksCard({ apps: [{ app: 'gone' }, one] }, apps).rows.map((r) => r.app), ['hello']);
  const long = checksCard({ apps: [{ app: 'hello', summary: 's'.repeat(500), request: 'r'.repeat(500) }] }, apps).rows[0];
  assert.deepEqual([long.summary.length, long.request.length], [160, 200]);
  const many = Array.from({ length: CHECKS_MAX + 5 }, (_, i) => ({ dir: `a${i}`, name: `A${i}` }));
  const capped = checksCard({ apps: many.map((a) => ({ app: a.dir })) }, many);
  assert.equal(capped.rows.length, CHECKS_MAX);
  assert.equal(capped.title, `${CHECKS_MAX} apps need changes for the current rules`);
});

test('bannerRows: no deploy and online gives no rows', () => {
  const now = Date.parse(T0);
  for (const d of [null, undefined, {}, { install: {} }]) assert.deepEqual(bannerRows(d, { now }), []);
  assert.deepEqual(bannerRows(null), []);
});

test('testEstimate takes its median from builds of the same test kind', async () => {
  const { appOnly } = await import('../host/launcher/model.js');
  const h = [
    rec({ touched: ['apps'], apps: ['tuner'], testSecs: 4 }), rec({ touched: ['host', 'test'], testSecs: 200 }),
    rec({ touched: ['apps'], apps: ['tuner'], testSecs: 6 }), rec({ touched: ['apps', 'host'], testSecs: 240 }),
  ];
  assert.equal(testEstimate(h, rec({ touched: ['apps'], apps: ['tuner'] })), 5);
  assert.equal(testEstimate(h, rec({ touched: ['host'] })), 220);
  assert.equal(testEstimate(h, rec({ touched: [], by: 'launcher' })), 5);
  assert.equal(testEstimate(h, rec({ touched: [], by: 'solo' })), 220);
  assert.equal(testEstimate([rec({ touched: ['host'], testSecs: 90 })], rec({ touched: ['apps'], apps: ['tuner'] })), 90);
  assert.ok(appOnly(rec({ touched: [], app: 'tuner' })));
  assert.ok(!appOnly(rec({ touched: ['apps', 'changelog'], apps: ['tuner'] })));
  assert.ok(!appOnly(rec({ touched: ['apps'], apps: [] })));
});

test('sessionAgent: the record names it; an old session is claude; no session is the configured agent', async () => {
  const { sessionAgent, sessionPick } = await import('../host/launcher/model.js');
  assert.equal(sessionAgent(rec({ agent: 'codex', session: 's' }), 'claude'), 'codex');
  assert.equal(sessionAgent(rec({ session: 's' }), 'codex'), 'claude');
  assert.equal(sessionAgent(rec({ session: null }), 'codex'), 'codex');
  assert.equal(sessionAgent(undefined, 'codex'), 'codex');
  assert.deepEqual(sessionPick(rec({ session: 's' }), { agent: 'codex', model: 'gpt-6.1-terra', effort: 'high' }, 'codex'), {});
});

test('a brief save that meets a 409 keeps the typed text', () => {
  const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  assert.match(js, /if \(!keep\) \$\('briefnotes'\)\.value = brief\.saved;/);
  assert.match(js, /showBrief\(j, true\);\n\s+briefError\('Your notes changed elsewhere\. Your text is kept; Save again to replace them\.'\)/);
});

test('the card lists a build\'s asks before its allows; none without asks', () => {
  const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  const i = js.indexOf("rec.asks.map(askText).join('\\n')");
  assert.ok(i > 0);
  assert.match(js.slice(i - 200, i), /isOpen\(rec\) && Array\.isArray\(rec\.asks\) && rec\.asks\.length && it\.id === latestEntryId\(rec\)/);
  assert.ok(i < js.indexOf('Passes app checks by exception:'));
  assert.ok(i < js.indexOf('function actions('));
  const ask = { app: 'sorter', name: 'Photo Sorter', bridges: ['photos', 'shell'], hosts: ['picsum.photos'], first: false };
  assert.equal(askText(ask), 'Photo Sorter asks for: Photos, Shell. Network: picsum.photos');
  assert.equal(askText({ ...ask, first: true, bridges: [], hosts: [] }), 'New app Photo Sorter asks for: ');
});

test('an app\'s log shows what it is allowed', () => {
  const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  assert.match(js, /labels\.length \? `Uses: \$\{labels\.join\(', '\)\}` : 'No extra access'/);
  assert.match(js, /`Network: \$\{app\.hosts\.join\(', '\)\}`/);
  assert.equal(AREA_LABEL.store, 'Files');
});

function launcherRequests(fetch) {
  const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  const source = js.slice(js.indexOf('  const waiting = new Set();'), js.indexOf('  const post = (path, body) =>'));
  const said = [];
  const made = new Function('fetch', 'said', 'macReach', 'MAC_AWAY', 'awayKind', 'unreached', 'notThrough', 'maybeThrough', `const origin = 'https://h'; const native = null; const lastDeploy = {}; const deployAt = 0; const uploading = () => false;
    function macChanged(kind) { said.push(kind); if (kind) for (const w of [...waiting]) w.drop(awayError()); }
    ${source}
    return { hostFetch, reach };`)(fetch, said, (o) => macReach({ ...o, times: { limit: 60, busy: 200, again: 20, every: 50, quiet: 300, send: 100, slow: 30 } }), MAC_AWAY, awayKind, unreached, notThrough, maybeThrough);
  return { ...made, said };
}

test('a refused Mac key ends every request in flight, which WebKit would leave waiting for ever', async (t) => {
  const l = launcherRequests(() => new Promise(() => {}));
  t.after(() => l.reach.pause());
  const both = Promise.allSettled([l.hostFetch('/api/history'), l.hostFetch('/api/build', { method: 'POST' })]);
  l.reach.refused('This is not your Mac');
  assert.deepEqual((await both).map((r) => r.reason.message), ['This is not your Mac', 'This is not your Mac']);
  assert.deepEqual(l.said, ['refused']);
  await assert.rejects(l.hostFetch('/api/history'), /^Error: This is not your Mac$/, 'none is sent while it is away');
});

test('a Mac that is only unreachable after a refusal is named as that, and an answer ends it', async (t) => {
  let up = false;
  const l = launcherRequests(async (url) => { if (up) return { ok: true, url }; throw new TypeError('Load failed'); });
  t.after(() => l.reach.pause());
  l.reach.refused('This is not your Mac');
  assert.equal(await l.reach.check(), false);
  await assert.rejects(l.hostFetch('/api/history'), /^Error: Can't reach your Mac$/);
  up = true;
  assert.equal(await l.reach.check(), true);
  assert.deepEqual(l.said, ['refused', 'timeout', null]);
  assert.equal((await l.hostFetch('/api/history')).url, 'https://h/api/history');
});

test('a sync the phone refuses is said, and unsaid once one works', async () => {
  const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
  const source = js.slice(js.indexOf('  async function pull() {'), js.indexOf('  const drafting = '));
  const banners = [];
  const answers = [new Error('the apps are over 500 MB together'), null];
  const native = async () => { const a = answers.shift(); if (a) throw a; };
  const s = new Function('native', 'syncProblem', 'banners', `let syncDue = false; let syncError = ''; const paintBanner = () => banners.push(syncError);
    ${source}
    return { pull, due: () => syncDue };`)(native, syncProblem, banners);
  await s.pull();
  assert.equal(s.due(), true, 'tried again');
  await s.pull();
  assert.equal(s.due(), false);
  assert.deepEqual(banners, ['Not synced: the apps are over 500 MB together', '']);
  assert.match(js, /bannerRows\(lastDeploy, \{ away: !!reach\.kind\(\), sync: syncError \}\)/);
});
