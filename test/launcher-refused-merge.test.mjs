import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isMerging, isReady, needsRebase, pollEvery } from '../host/launcher/model.js';

const js = fs.readFileSync(new URL('../host/launcher/launcher.js', import.meta.url), 'utf8');
const cut = (from, to) => js.slice(js.indexOf(from), js.indexOf(to));

function card(rec, { refuse, now = rec }) {
  const said = [];
  const loads = [];
  const el = (tag, cls = '', textContent = '') => ({ tag, cls, textContent, dataset: {}, kids: [], disabled: false, appendChild(k) { this.kids.push(k); return k; } });
  const page = {
    el, isReady, needsRebase, isMerging, origin: '', previewHref: () => '', pickFor: () => ({}), inEffect: () => ({}), syncError: '', location: { reload: () => said.push('reload') },
    twoTap: (label) => Object.assign(el('button', '', label), { block() {} }),
    mergeBuild: async () => { throw new Error(refuse); },
    askHost: async (path) => ({ json: async () => (path === '/api/builds' ? [{ id: 'other', state: 'needs-rebase' }, now] : null) }),
    post: async () => { throw new Error(refuse); },
    pull: async () => {},
    load: async () => { loads.push(1); },
  };
  const actions = new Function(...Object.keys(page), `${cut('  function actions(rec, fail) {', '  function twoTap(')}\nreturn actions;`)(...Object.values(page));
  const box = actions(rec, (e) => said.push(e.message));
  return { button: box.kids.find((k) => ['Merge', 'Rebase'].includes(k.textContent)), said, loads };
}

const build = (o) => ({ id: 'tip-1a2b', state: 'pending', by: 'solo', app: null, apps: [], changes: [], touched: ['host'], ...o });

test('a refused merge says why and reads the build again, which is what turns Merge into Rebase', async () => {
  const { button, said, loads } = card(build(), { refuse: 'main changed lines next to this build\'s in host/a.mjs', now: build({ state: 'needs-rebase' }) });
  assert.equal(button.textContent, 'Merge');
  await button.onclick();
  assert.deepEqual(said, ['main changed lines next to this build\'s in host/a.mjs']);
  assert.equal(loads.length, 1);
  assert.equal(pollEvery([build()], { items: [] }), 0, 'nothing else would read a session\'s waiting build again');
  assert.equal(card(build({ state: 'needs-rebase' }), { refuse: '' }).button.textContent, 'Rebase');
});

test('a merge refused for another reason keeps its reason on the card', async () => {
  const { button, said, loads } = card(build(), { refuse: 'tests failed in /w', now: build({ note: 'tests failed in /w' }) });
  await button.onclick();
  assert.deepEqual([said, loads], [['tests failed in /w'], []], 'a card drawn again would drop it');
  assert.deepEqual([button.textContent, button.disabled], ['Merge', false]);
});

test('a Face ID sheet that is closed says nothing, and a refused rebase stays on the card', async () => {
  const closed = card(build(), { refuse: 'cancelled' });
  await closed.button.onclick();
  assert.deepEqual([closed.said, closed.loads], [[], []]);
  assert.deepEqual([closed.button.textContent, closed.button.disabled], ['Merge', false]);
  const refused = card(build({ state: 'needs-rebase' }), { refuse: 'worktree has uncommitted changes' });
  await refused.button.onclick();
  assert.deepEqual([refused.said, refused.loads], [['worktree has uncommitted changes'], []]);
  assert.deepEqual([refused.button.textContent, refused.button.disabled], ['Rebase', false]);
});
