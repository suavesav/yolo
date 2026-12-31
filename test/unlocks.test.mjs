import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APPROVAL_PREFIX, createApprovals } from '../host/approvals.mjs';
import { UNLOCK_PREFIX, UNLOCK_TTL, createUnlocks } from '../host/unlocks.mjs';
import { newKey } from './phone.mjs';

const mine = newKey();
const setup = (opts = {}) => {
  const clock = { at: 0 };
  const unlocks = createUnlocks({ now: () => clock.at, ...opts });
  const issue = (device = 'd1') => unlocks.issue({ device });
  const take = (u, over = {}) => unlocks.take({ nonce: u.nonce, signature: mine.sign(u.text), device: 'd1', key: mine.key, ...over });
  return { clock, unlocks, issue, take };
};

test('an unlock takes one message, from its own phone, with its own signature', () => {
  const { unlocks, issue, take } = setup();
  const u = issue();
  assert.equal(take(u, { device: 'd2' }), null, 'another phone');
  assert.equal(take(u, { key: newKey().key }), null, 'another phone\'s key');
  assert.equal(take(u, { key: null }), null, 'a phone without a key');
  assert.equal(take(u, { signature: mine.sign(issue().text) }), null, 'the signature of another unlock');
  for (const signature of [undefined, null, 5, '', 'nonsense', 'A'.repeat(500)]) assert.equal(take(u, { signature }), null);
  assert.ok(take(u), 'none of those used it up');
  assert.equal(take(u), null, 'used');
  for (const nonce of [undefined, null, 5, '', '__proto__', 'f'.repeat(32)]) assert.equal(unlocks.take({ nonce, signature: mine.sign(u.text), device: 'd1', key: mine.key }), null);
});

test('an unlock lasts ten minutes, given back or not', () => {
  const { clock, issue, take } = setup();
  assert.equal(UNLOCK_TTL, 600000);
  const u = issue();
  assert.equal(u.seconds, 600);
  clock.at = UNLOCK_TTL - 1;
  take(u).giveBack();
  assert.ok(take(u), 'given back, it works again');
  const late = issue();
  clock.at += UNLOCK_TTL;
  assert.equal(take(late), null, 'expired');
  const kept = issue();
  const { giveBack } = take(kept);
  clock.at += UNLOCK_TTL;
  giveBack();
  assert.equal(take(kept), null, 'given back after it expired');
});

test('what the phone signs says it is an unlock, and is never a merge', () => {
  const { issue } = setup();
  const u = issue();
  assert.ok(u.text.startsWith(UNLOCK_PREFIX));
  assert.deepEqual(JSON.parse(u.text.slice(UNLOCK_PREFIX.length)), { messages: 1, until: new Date(UNLOCK_TTL).toISOString(), nonce: u.nonce });
  assert.ok(!UNLOCK_PREFIX.startsWith(APPROVAL_PREFIX) && !APPROVAL_PREFIX.startsWith(UNLOCK_PREFIX));
});

test('a merge signature opens nothing, an unlock signature merges nothing, and neither list pushes the other out', () => {
  const { issue, take, unlocks } = setup();
  const approvals = createApprovals({ now: () => 0 });
  const asked = approvals.issue({ device: 'd1', id: 'b-1', head: 'abc', request: 'x', files: [] });
  const redeem = (a) => approvals.redeem({ nonce: a.nonce, signature: mine.sign(a.text), device: 'd1', key: mine.key, id: 'b-1' });
  const u = issue();
  assert.equal(unlocks.take({ nonce: asked.nonce, signature: mine.sign(asked.text), device: 'd1', key: mine.key }), null);
  assert.equal(take(u, { signature: mine.sign(asked.text) }), null);
  assert.equal(redeem(u), null);
  for (let i = 0; i < 100; i++) issue();
  assert.deepEqual(redeem(asked), { head: 'abc', files: [] }, 'a hundred unlocks later the merge still counts');
});

test('the list of unlocks stays short, and the newest is kept', () => {
  const { issue, take } = setup();
  const first = issue();
  let last;
  for (let i = 0; i < 20; i++) last = issue();
  assert.equal(take(first), null);
  assert.ok(take(last));
});
