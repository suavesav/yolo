import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ATTACH_RE, ATTACH_MAX } from './build.mjs';

export const QUEUE_MAX = 50;

export function createQueue(file = null) {
  let state = { items: [], yolo: null };
  if (file) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const items = Array.isArray(j.items) ? j.items.filter((i) => i && typeof i.id === 'string' && typeof i.text === 'string') : [];
      state = {
        items: items.map((i) => ({
          id: i.id, app: typeof i.app === 'string' ? i.app : null, text: i.text,
          agent: typeof i.agent === 'string' ? i.agent : null,
          model: typeof i.model === 'string' ? i.model : null, effort: typeof i.effort === 'string' ? i.effort : null,
          ask: typeof i.ask === 'boolean' ? i.ask : null,
          review: typeof i.review === 'string' ? i.review : null,
          attach: Array.isArray(i.attach) ? i.attach.filter((a) => typeof a === 'string' && ATTACH_RE.test(a)).slice(0, ATTACH_MAX) : [],
          build: typeof i.build === 'string' ? i.build : null,
          unlocked: i.unlocked === true,
          at: i.at || null, error: null,
        })),
        yolo: typeof j.yolo === 'string' ? j.yolo : null,
      };
    } catch {}
  }

  let unsaved = false;

  function save() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
    unsaved = false;
  }

  function saveOrLater() {
    try { save(); } catch (e) {
      if (!unsaved) console.error(`queue: not saved, trying again: ${e.message}`);
      unsaved = true;
    }
  }

  return {
    unsaved: () => unsaved,
    flush() { if (unsaved) saveOrLater(); },
    items: () => state.items.map((i) => ({ ...i, attach: [...i.attach] })),
    yolo: () => state.yolo,
    has: (id) => state.items.some((i) => i.id === id),
    full: () => state.items.length >= QUEUE_MAX,
    add({ text, app = null, agent = null, model = null, effort = null, ask = null, attach = [], build = null, review = null, unlocked = false }) {
      const item = { id: `q-${crypto.randomBytes(3).toString('hex')}`, app, text, agent, model, effort, ask, review, attach: [...attach], build, unlocked, at: new Date().toISOString(), error: null };
      state.items.push(item);
      try { save(); } catch (e) {
        state.items = state.items.filter((i) => i !== item);
        throw e;
      }
      return { ...item, attach: [...item.attach] };
    },
    remove(id) {
      const n = state.items.length;
      state.items = state.items.filter((i) => i.id !== id);
      if (state.items.length === n) return false;
      saveOrLater();
      return true;
    },
    started(id, buildId) {
      const item = state.items.find((i) => i.id === id);
      state.items = state.items.filter((i) => i.id !== id);
      if (item && !item.app) state.yolo = buildId;
      saveOrLater();
    },
    fail(id, error) {
      const item = state.items.find((i) => i.id === id);
      if (item) item.error = String(error).slice(0, 500);
    },
    unlock(id) {
      const item = state.items.find((i) => i.id === id);
      if (!item) return false;
      const was = item.unlocked;
      item.unlocked = true;
      try { save(); } catch (e) {
        item.unlocked = was;
        throw e;
      }
      return true;
    },
    unbind(id, error = null) {
      const item = state.items.find((i) => i.id === id);
      if (!item || !item.build) return;
      item.build = null;
      if (error) item.error = String(error).slice(0, 500);
      saveOrLater();
    },
    retarget(id, app) {
      const item = state.items.find((i) => i.id === id);
      if (!item || item.app === app) return;
      item.app = app;
      saveOrLater();
    },
  };
}
