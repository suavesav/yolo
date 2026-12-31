import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { expected, phaseOf, stateLabel, eta, agentEstimate, commitFraction, reviewEstimate, hasReviewer, reviewLabel, reviewNote, REVIEW_LABELS, willAutoMerge, COMMIT_FRACTION } from '../host/launcher/model.js';
import { LEVELS } from '../host/review.mjs';

const T0 = '2026-10-08T10:00:00.000Z';
const at = (min) => new Date(Date.parse(T0) + min * 60000).toISOString();
const rec = (o) => ({ id: 'x', slug: 'x', request: 'r', state: 'pending', app: null, apps: [], changes: [], started: null, built: null, phases: {}, testSecs: null, at: T0, session: null, note: null, preview: [], ...o });
const review = (o = {}) => ({ level: 'medium', by: 'setting', state: null, started: null, ended: null, commits: [], note: null, ...o });
const read = (f) => fs.readFileSync(new URL(`../host/launcher/${f}`, import.meta.url), 'utf8');

test('the launcher names every level the host knows', () => {
  assert.deepEqual(Object.keys(REVIEW_LABELS), LEVELS);
  assert.equal(reviewLabel('medium'), 'Medium');
  assert.equal(reviewLabel('none'), '');
  assert.equal(hasReviewer(rec({})), false);
  assert.equal(hasReviewer(rec({ review: review({ level: 'low' }) })), false);
  assert.equal(hasReviewer(rec({ review: review() })), true);
});

test('reviewEstimate is the median of the newest finished reviews', () => {
  assert.equal(reviewEstimate([]), 120);
  const h = [
    rec({ started: at(-1), review: review({ state: 'done', started: at(0), ended: at(1) }) }),
    rec({ started: at(-1), review: review({ state: 'running', started: at(0) }) }),
    rec({ started: at(-1), review: review({ state: 'failed', started: at(0), ended: at(3) }) }),
    rec({ started: at(5), review: review({ state: 'done', started: at(0), ended: at(4) }) }),
    rec({ review: review({ level: 'low' }) }),
    rec({}),
  ];
  assert.equal(reviewEstimate(h), 120);
  assert.equal(reviewEstimate(h.slice(0, 1)), 60);
});

test('a past build\'s review is taken off its agent time, like its tests', () => {
  const h = [rec({ started: at(0), built: at(10), testSecs: 120, review: review({ state: 'done', started: at(5), ended: at(8) }) })];
  assert.equal(agentEstimate(h, 'new'), 300);
  const c = [rec({ started: at(0), built: at(10), testSecs: 120, phases: { committing: at(2.5) }, review: review({ state: 'done', started: at(5), ended: at(8) }) })];
  assert.equal(commitFraction(c), 0.5);
  assert.equal(commitFraction([]), COMMIT_FRACTION);
});

test('a run that will be reviewed counts the review in; one at low does not', () => {
  const h = [rec({ started: at(0), built: at(10), testSecs: 120, review: review({ state: 'done', started: at(5), ended: at(8) }) })];
  const medium = rec({ state: 'building', started: at(0), review: review() });
  const low = rec({ state: 'building', started: at(0), review: review({ level: 'low' }) });
  const now = Date.parse(at(1));
  assert.equal(expected(low, h, now), 300 + 120);
  assert.equal(expected(medium, h, now), 300 + 180 + 120);
  assert.equal(phaseOf(medium, h, now), 'building');
  assert.equal(stateLabel(medium, h, now), 'Building, 9:00 left');
});

test('reviewing: the label says so and what is left is the review and the tests', () => {
  const h = [rec({ started: at(0), built: at(10), testSecs: 120, review: review({ state: 'done', started: at(5), ended: at(8) }) })];
  const b = rec({ state: 'building', started: at(0), phases: { committing: at(3), reviewing: at(4) }, review: review({ state: 'running', started: at(4) }) });
  const now = Date.parse(at(5));
  assert.equal(phaseOf(b, h, now), 'reviewing');
  assert.equal(expected(b, h, now), 240 + 180 + 120);
  assert.equal(eta(b, h, now), '4:00 left');
  assert.equal(stateLabel(b, h, now), 'Reviewing, 4:00 left');
  assert.equal(stateLabel(b, h, Date.parse(at(10))), 'Reviewing, 1:00 over');
  const t = rec({ state: 'building', started: at(0), phases: { reviewing: at(4), testing: at(7) }, review: review({ state: 'done', started: at(4), ended: at(7) }) });
  assert.equal(phaseOf(t, h, Date.parse(at(8))), 'testing');
  assert.equal(stateLabel(t, h, Date.parse(at(8))), 'Testing, 1:00 left');
  assert.ok(!stateLabel(b, h, now).includes('—'));
});

test('a rebase keeps the last run\'s review on the record and counts none', () => {
  const h = [rec({ started: at(0), built: at(10), testSecs: 120, review: review({ state: 'done', started: at(5), ended: at(8) }) })];
  const b = rec({ state: 'building', started: at(20), review: review({ state: 'done', started: at(5), ended: at(8) }) });
  assert.equal(expected(b, h, Date.parse(at(21))), 300 + 120);
  const done = rec({ started: at(20), built: at(24), testSecs: 120, review: review({ state: 'done', started: at(5), ended: at(8) }) });
  assert.equal(agentEstimate([done], 'new'), 120);
});

test('reviewNote: a ready build whose review failed says so on its card', () => {
  const failed = review({ state: 'failed', note: 'review failed: worktree has uncommitted changes' });
  assert.equal(reviewNote(rec({ review: failed })), 'Review failed: worktree has uncommitted changes');
  assert.equal(reviewNote(rec({ review: review({ state: 'failed', note: 'review timed out after 10 minutes' }) })), 'Review failed: timed out after 10 minutes');
  assert.equal(reviewNote(rec({ review: review({ state: 'failed' }) })), 'Review failed');
  assert.equal(reviewNote(rec({ review: review({ state: 'done' }) })), '');
  assert.equal(reviewNote(rec({ state: 'building', review: failed })), '');
  assert.equal(reviewNote(rec({})), '');
  assert.match(read('launcher.js'), /if \(reviewNote\(rec\)\) card\.appendChild\(el\('div', 'note', reviewNote\(rec\)\)\);/);
});

test('a build whose review failed is not shown as merging itself', () => {
  const base = { state: 'pending', by: 'launcher', touched: ['apps'] };
  assert.ok(willAutoMerge(rec({ ...base, review: review({ state: 'done' }) })));
  assert.ok(willAutoMerge(rec({ ...base, review: review({ level: 'low' }) })));
  assert.ok(!willAutoMerge(rec({ ...base, review: review({ state: 'failed', note: 'review exited 2' }) })));
});

test('the page: a Review row in Settings and a Review chip, both hidden until the host answers', () => {
  const html = read('index.html');
  assert.match(html, /<div id="breviewrow" class="row" hidden><span>Review<\/span><div id="breview" class="seg mini">(<button type="button" data-v="(low|medium|high)">(Low|Medium|High)<\/button>){3}<\/div><\/div>/);
  assert.match(html, /<button id="creview" class="chip" type="button" aria-label="Review" hidden><span><\/span><\/button>/);
  const js = read('launcher.js');
  assert.match(js, /askHost\('\/api\/settings\/review'\)/);
  assert.match(js, /post\('\/api\/settings\/review', \{ level: b\.dataset\.v \}\)/);
  assert.doesNotMatch(js, /prefSet\([^)]*review/i);
  assert.match(js, /say\('\/api\/build', \{ request: text, agent, model, effort, ask, \.\.\.level, \.\.\.attach \}\)/);
  assert.match(js, /say\('\/api\/queue', \{ text, \.\.\.app, agent, model, effort, ask, \.\.\.level, \.\.\.attach \}\)/);
  for (const line of js.split('\n').filter((l) => /\/continue`|build: a\.id/.test(l))) assert.ok(!line.includes('level'), line);
  assert.match(js, /onceReview = v;\n/);
  assert.doesNotMatch(js, /onceReview === review\.level/);
  assert.match(read('launcher.css'), /\.chips\{display:flex;flex-wrap:wrap;/);
});

test('a level that is not built shows grayed out and a tap says Coming Soon', () => {
  const html = read('index.html');
  assert.match(html, /<div id="toast" role="status" hidden><\/div>/);
  const js = read('launcher.js');
  assert.match(js, /soon: \(Array\.isArray\(j\.soon\) \? j\.soon : \[\]\)\.filter\(\(l\) => reviewLabel\(l\) && !j\.levels\.includes\(l\)\)/);
  assert.match(js, /const SOON = 'Coming Soon';/);
  assert.match(js, /if \(review\.soon\.includes\(b\.dataset\.v\)\) return toast\(SOON\);\n\s+if \(b\.dataset\.v === review\.level\) return;\n\s+try \{\n\s+const j = await post\('\/api\/settings\/review'/);
  assert.match(js, /b\.classList\.toggle\('soon', soon\);/);
  assert.match(js, /\.\.\.review\.soon\.map\(\(l\) => \(\{ label: reviewLabel\(l\), soon: true \}\)\)/);
  assert.match(js, /if \(it\.soon\) toast\(SOON\); else onPick\(it\.value\);/);
  const css = read('launcher.css');
  assert.match(css, /\.seg button\.soon,\.menu button\.soon\{opacity:\.4\}/);
  assert.match(css, /#toast\{[^}]*z-index:12/);
});
