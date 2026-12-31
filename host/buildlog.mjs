const BIG = 512 * 1024;
const HEADER = /^--- \d{4}-\d{2}-\d{2}T/;
const REVIEW_HEADER = /^--- \S+ review \((low|medium|high)\) /;
const WORKTREE = /^.*\/(?:yolo-)?worktrees\/[^/]+\//;
const PATH_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const str = (v) => (typeof v === 'string' ? v : '');

function clip(s, n) {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function relPath(p, root) {
  if (typeof p !== 'string') return '';
  if (root && p.startsWith(root + '/')) p = p.slice(root.length + 1);
  return p.replace(WORKTREE, '');
}

function toolText(block, root) {
  const name = str(block.name) || 'tool';
  const input = block.input || {};
  if (PATH_TOOLS.has(name)) {
    const p = relPath(input.file_path || input.notebook_path, root);
    return p ? `${name} ${p}` : name;
  }
  if (name === 'Bash') {
    const t = (str(input.description) || str(input.command)).trim();
    return clip(t ? `Bash ${t}` : 'Bash', 120);
  }
  if (name === 'Glob' || name === 'Grep') {
    return `${name} ${str(input.pattern)}`.trim();
  }
  if (name === 'Agent' || name === 'Task') {
    return `Agent ${str(input.description)}`.trim();
  }
  return name;
}

function duration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  if (ms < 60000) return `, ${Math.round(ms / 1000)} s`;
  return `, ${Math.round(ms / 60000)} min`;
}

function resultText(ev) {
  if (ev.subtype === 'success' && !ev.is_error) return 'Done' + duration(ev.duration_ms);
  let detail = '';
  if (typeof ev.result === 'string' && ev.result) detail = ev.result;
  else if (Array.isArray(ev.errors) && ev.errors.length) {
    const e = ev.errors[0];
    detail = typeof e === 'string' ? e : JSON.stringify(e);
  }
  return `Failed: ${str(ev.subtype) || 'error'}` + (detail ? `: ${detail.slice(0, 200)}` : '');
}

const COMMIT = /\bgit\b[^\n]*\bcommit\b/;
const READY = /\bbuild\.mjs\s+ready\b/;

function codexCommand(item) {
  const raw = str(item && item.command).trim();
  const m = /^\S*sh -lc (['"])([\s\S]*)\1$/.exec(raw);
  return m ? m[2] : raw;
}

function codexItem(item, root) {
  if (!item || typeof item !== 'object') return null;
  if (item.type === 'agent_message') {
    return typeof item.text === 'string' && item.text.trim() ? { kind: 'text', text: clip(item.text.trim(), 300) } : null;
  }
  if (item.type === 'command_execution') {
    const cmd = codexCommand(item);
    return { kind: 'tool', text: clip(cmd ? `Bash ${cmd}` : 'Bash', 120) };
  }
  if (item.type === 'file_change') {
    const paths = (Array.isArray(item.changes) ? item.changes : []).map((c) => relPath(c && c.path, root)).filter(Boolean);
    return { kind: 'tool', text: clip(paths.length ? `Edit ${paths.join(', ')}` : 'Edit', 120) };
  }
  if (item.type === 'error' && typeof item.message === 'string') return { kind: 'raw', text: clip(item.message, 200) };
  return null;
}

function codexFailure(ev) {
  const detail = (ev.error && typeof ev.error.message === 'string' && ev.error.message) || (typeof ev.message === 'string' && ev.message) || '';
  return 'Failed' + (detail ? `: ${detail.slice(0, 200)}` : '');
}

export function milestone(line) {
  let ev;
  try { ev = JSON.parse(line); } catch { return null; }
  if (!ev || typeof ev !== 'object') return null;
  if (ev.type === 'result' || ev.type === 'turn.completed') return 'testing';
  if (ev.type === 'item.started' && ev.item && ev.item.type === 'command_execution') {
    const cmd = codexCommand(ev.item);
    if (READY.test(cmd)) return 'testing';
    return COMMIT.test(cmd) ? 'committing' : null;
  }
  if (ev.type !== 'assistant' || !Array.isArray(ev.message && ev.message.content)) return null;
  let found = null;
  for (const b of ev.message.content) {
    if (!b || b.type !== 'tool_use' || b.name !== 'Bash') continue;
    const cmd = str(b.input && b.input.command);
    if (READY.test(cmd)) return 'testing';
    if (COMMIT.test(cmd)) found = 'committing';
  }
  return found;
}

export function lastMessage(text) {
  let last = '';
  for (const raw of String(text || '').split('\n')) {
    if (!raw.trim().startsWith('{')) continue;
    let ev;
    try { ev = JSON.parse(raw); } catch { continue; }
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === 'assistant' && Array.isArray(ev.message && ev.message.content)) {
      for (const b of ev.message.content) if (b && b.type === 'text' && typeof b.text === 'string' && b.text.trim()) last = b.text;
    } else if (ev.type === 'item.completed' && ev.item && ev.item.type === 'agent_message' && typeof ev.item.text === 'string' && ev.item.text.trim()) {
      last = ev.item.text;
    }
  }
  return last;
}

export function parseQuestion(message) {
  const lines = String(message || '').split('\n').map((l) => l.replace(/^[\s>*_`#-]+/, '').replace(/[\s*_`]+$/, ''));
  const value = (l, word) => {
    const m = new RegExp(`^${word}:[*_\`]*\\s*(.+)$`).exec(l);
    return m ? m[1] : null;
  };
  const at = lines.findIndex((l) => value(l, 'QUESTION') !== null);
  if (at < 0) return null;
  const options = lines.slice(at + 1).map((l) => value(l, 'OPTION')).filter((o) => o !== null);
  return { q: value(lines[at], 'QUESTION'), options };
}

export function tail(text, maxBytes) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  const start = buf.length - maxBytes;
  const atLineStart = buf[start - 1] === 0x0a;
  const s = buf.subarray(start).toString('utf8');
  if (atLineStart) return s;
  const nl = s.indexOf('\n');
  return nl < 0 ? '' : s.slice(nl + 1);
}

function lineOf(rawLine, st, root, out, partialLast = false) {
  const raw = rawLine.replace(/\r$/, '');
  if (!raw.trim()) return;
  if (HEADER.test(raw)) {
    if (REVIEW_HEADER.test(raw)) { out.push({ kind: 'note', text: 'Review started' }); return; }
    out.push({ kind: 'note', text: st.headers++ === 0 ? 'Run started' : 'Run resumed' });
    return;
  }
  let ev;
  try { ev = JSON.parse(raw); } catch { ev = undefined; }
  if (ev === undefined || ev === null || typeof ev !== 'object' || Array.isArray(ev)) {
    if (ev === undefined && partialLast && raw.trimStart().startsWith('{')) return;
    out.push({ kind: 'raw', text: clip(raw.trim(), 200) });
    return;
  }
  if (ev.type === 'assistant') {
    const content = ev.message && ev.message.content;
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (!b) continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        out.push({ kind: 'text', text: clip(b.text.trim(), 300) });
      } else if (b.type === 'tool_use') {
        out.push({ kind: 'tool', text: toolText(b, root) });
      }
    }
  } else if (ev.type === 'result') {
    out.push({ kind: 'result', text: resultText(ev) });
  } else if (ev.type === 'item.completed') {
    const line = codexItem(ev.item, root);
    if (line) out.push(line);
  } else if (ev.type === 'turn.completed') {
    out.push({ kind: 'result', text: 'Done' });
  } else if (ev.type === 'turn.failed' || (ev.type === 'error' && !ev.subtype)) {
    out.push({ kind: 'result', text: codexFailure(ev) });
  }
}

export function summarize(text, { limit = 60, root = '' } = {}) {
  text = String(text || '');
  if (text.length > BIG) text = tail(text, BIG);
  const out = [];
  const st = { headers: 0 };
  const lines = text.split('\n');
  const partial = !text.endsWith('\n');
  for (let i = 0; i < lines.length; i++) lineOf(lines[i], st, root, out, partial && i === lines.length - 1);
  return { lines: out.slice(Math.max(0, out.length - limit)) };
}

export function createSummarizer({ root = '', resumed = false } = {}) {
  const st = { headers: resumed ? 1 : 0 };
  let rest = '';
  return {
    push(text) {
      rest += String(text || '');
      const lines = rest.split('\n');
      rest = lines.pop();
      const out = [];
      for (const l of lines) lineOf(l, st, root, out);
      return out;
    },
    end() {
      const out = [];
      lineOf(rest, st, root, out, true);
      rest = '';
      return out;
    },
  };
}
