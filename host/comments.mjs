#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES } from './app-lint.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIRECTIVE = new RegExp(`^(?://|/\\*|<!--)\\s*app-lint:\\s*allow\\s+(?:${RULES.join('|')})\\s+[A-Za-z0-9]`);
const BEFORE_REGEX = /^(?:return|typeof|case|in|of|delete|void|throw|new|else|do|await|yield|instanceof|default|extends)$/;
const JS_TYPE = /^(?:|module|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/i;
const SKIP_ANYWHERE = new Set(['.git', 'node_modules']);
const SKIP_AT_ROOT = new Set(['gitdir', 'build', '.claude/worktrees']);

function quoted(s, i, quote) {
  for (i++; i < s.length; i++) {
    if (s[i] === '\\') i += s.startsWith('\r\n', i + 1) ? 2 : 1;
    else if (s[i] === quote || s[i] === '\n') return i + 1;
  }
  return s.length;
}

const lineEnd = (s, i) => {
  const end = s.indexOf('\n', i);
  return end < 0 ? s.length : end;
};

const after = (s, i, mark) => {
  const end = s.indexOf(mark, i);
  return end < 0 ? s.length : end + mark.length;
};

function regexEnd(s, i) {
  let set = false;
  for (i++; i < s.length && s[i] !== '\n'; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '[') set = true;
    else if (s[i] === ']') set = false;
    else if (s[i] === '/' && !set) return i + 1;
  }
  return i;
}

function js(s, from = 0, to = s.length) {
  const out = [];
  const braces = [];
  const parens = [];
  let words = [];
  let operand = false;
  let i = s.startsWith('#!', from) ? lineEnd(s, from) : from;
  const template = (at) => {
    for (; at < to; at++) {
      if (s[at] === '\\') at++;
      else if (s[at] === '`') { operand = true; return at + 1; }
      else if (s[at] === '$' && s[at + 1] === '{') { braces.push(true); operand = false; return at + 2; }
    }
    return to;
  };
  while (i < to) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && (s[i + 1] === '/' || s[i + 1] === '*')) {
      const end = Math.min(s[i + 1] === '/' ? lineEnd(s, i) : after(s, i + 2, '*/'), to);
      out.push([i, end]);
      i = end;
      continue;
    }
    const before = words;
    words = [];
    const word = /(?:\d[\w$]*(?:\.[\w$]*)?|[\p{ID_Continue}$\u200c\u200d]+)/uy;
    word.lastIndex = i;
    const name = word.exec(s)?.[0];
    if (name) {
      const member = s[i - 1] === '.' && s[i - 2] !== '.';
      if (!member) words = [...before.slice(-1), name];
      operand = member || !BEFORE_REGEX.test(name);
      i += name.length;
    } else if (c === '"' || c === "'") { i = quoted(s, i, c); operand = true; }
    else if (c === '`') i = template(i + 1);
    else if (c === '/' && !operand) { i = regexEnd(s, i); operand = true; }
    else if ((c === '+' || c === '-') && s[i + 1] === c) i += 2;
    else if (c === '(') {
      parens.push(/^(?:if|while|for|with)$/.test(before.at(-1)) || before.join(' ') === 'for await');
      operand = false;
      i++;
    } else if (c === ')') { operand = !parens.pop(); i++; }
    else if (c === '{') { braces.push(false); operand = false; i++; }
    else if (c === '}') {
      i++;
      operand = false;
      if (braces.pop()) i = template(i);
    } else { operand = c === ']'; i++; }
  }
  return out;
}

function css(s, from = 0, to = s.length) {
  const out = [];
  for (let i = from; i < to;) {
    if (s[i] === '"' || s[i] === "'") i = quoted(s, i, s[i]);
    else if (/^url\(\s*[^"'\s]/i.test(s.slice(i, i + 12))) i = after(s, i, ')');
    else if (s.startsWith('/*', i)) { const end = after(s, i + 2, '*/'); out.push([i, end]); i = end; }
    else i++;
  }
  return out;
}

function html(s) {
  const out = [];
  let pre = 0;
  for (let i = 0; i < s.length;) {
    if (s.startsWith('<!--', i)) { const end = after(s, i + 2, '-->'); out.push([i, end, pre > 0]); i = end; continue; }
    if (s.startsWith('<![CDATA[', i)) { i = after(s, i, ']]>'); continue; }
    const tag = /<(\/?)([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/iy;
    tag.lastIndex = i;
    const m = tag.exec(s);
    if (!m) { i++; continue; }
    i = tag.lastIndex;
    const name = m[2].toLowerCase();
    if (name === 'pre') pre = Math.max(0, pre + (m[1] ? -1 : 1));
    if (m[1] || m[3].endsWith('/') || !/^(?:script|style|textarea|title)$/.test(name)) continue;
    const close = new RegExp(`</${name}(?=[\\s/>])`, 'ig');
    close.lastIndex = i;
    const end = close.exec(s)?.index ?? s.length;
    const type = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(m[3]);
    if (name === 'style') out.push(...css(s, i, end));
    else if (name === 'script' && JS_TYPE.test((type?.[1] ?? type?.[2] ?? type?.[3] ?? '').trim())) out.push(...js(s, i, end));
    i = end;
  }
  return out;
}

function swift(s) {
  const out = [];
  const code = (i, inside) => {
    let depth = 0;
    while (i < s.length) {
      if (s.startsWith('//', i)) { const end = lineEnd(s, i); out.push([i, end]); i = end; continue; }
      if (s.startsWith('/*', i)) {
        const start = i;
        let nest = 0;
        do {
          if (s.startsWith('/*', i)) { nest++; i += 2; } else if (s.startsWith('*/', i)) { nest--; i += 2; } else i++;
        } while (nest && i < s.length);
        out.push([start, i]);
        continue;
      }
      const open = /^(#*)("""|")/.exec(s.slice(i, i + 12));
      if (open) { i = string(i + open[0].length, open[1], open[2]); continue; }
      if (inside && s[i] === '(') depth++;
      if (inside && s[i] === ')' && depth-- === 0) return i + 1;
      i++;
    }
    return i;
  };
  const string = (i, hashes, quote) => {
    while (i < s.length) {
      if (s.startsWith(quote + hashes, i)) return i + quote.length + hashes.length;
      if (s.startsWith(`\\${hashes}(`, i)) i = code(i + hashes.length + 2, true);
      else if (s.startsWith(`\\${hashes}`, i)) i += hashes.length + 2;
      else i++;
    }
    return i;
  };
  code(0, false);
  return out;
}

function shell(s) {
  const out = [];
  const heredocs = [];
  const double = (i) => {
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\\') i += 2;
      else if (s.startsWith('$(', i)) i = code(i + 2, ')');
      else if (s.startsWith('${', i)) i = param(i + 2);
      else i++;
    }
    return i + 1;
  };
  const param = (i) => {
    while (i < s.length && s[i] !== '}') {
      if (s[i] === '\\') i += 2;
      else if (s[i] === '"') i = double(i + 1);
      else if (s.startsWith('$(', i)) i = code(i + 2, ')');
      else if (s.startsWith('${', i)) i = param(i + 2);
      else i++;
    }
    return i + 1;
  };
  const code = (i, closer) => {
    const start = i;
    let depth = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') i += 2;
      else if (s.startsWith("$'", i)) { for (i += 2; i < s.length && s[i] !== "'"; i++) if (s[i] === '\\') i++; i++; }
      else if (c === "'") i = after(s, i + 1, "'");
      else if (c === '"') i = double(i + 1);
      else if (s.startsWith('${', i)) i = param(i + 2);
      else if (s.startsWith('$(', i)) i = code(i + 2, ')');
      else if (c === '#' && (i === start || /[\s;()&|]/.test(s[i - 1]))) { const end = lineEnd(s, i); out.push([i, end]); i = end; }
      else if (closer && c === '(') { depth++; i++; }
      else if (closer && c === ')') { i++; if (depth-- === 0) return i; }
      else if (s.startsWith('<<', i) && s[i + 2] !== '<') {
        const word = /^<<-?\s*(["']?)([A-Za-z_]\w*)\1/.exec(s.slice(i, i + 80));
        if (word) heredocs.push(word[2]);
        i += word ? word[0].length : 2;
      } else if (c === '\n' && heredocs.length) {
        const close = new RegExp(`\\n\\s*${heredocs.shift()}(?=\\n|$)`, 'g');
        close.lastIndex = i;
        i = close.exec(s) ? close.lastIndex : s.length;
      } else i++;
    }
    return i;
  };
  code(s.startsWith('#!') ? lineEnd(s, 0) : 0, '');
  return out;
}

const READERS = { '.js': js, '.mjs': js, '.css': css, '.html': html, '.htm': html, '.svg': html, '.swift': swift, '.sh': shell };

export const readable = (file) => path.extname(file) in READERS;

export function findComments(file, text) {
  const read = READERS[path.extname(file)];
  if (!read) return [];
  return read(text).map(([start, end, exact = false]) => ({ start, end, exact, line: text.slice(0, start).split('\n').length, text: text.slice(start, end) }))
    .filter((c) => !DIRECTIVE.test(c.text));
}

function join(ext, left, right, spaced) {
  if (/^(?:\r?\n|$)/.test(right) || /[([]$/.test(left) || (left.endsWith('{') && right.startsWith('}'))) return '';
  if (ext === '.css') return spaced || (/[\w-]$/.test(left) && /^[\w(-]/.test(right)) ? ' ' : '';
  return ' ';
}

export function stripComments(file, text) {
  const ext = path.extname(file);
  const markup = /^\.(?:html?|svg)$/.test(ext);
  let gone = '\u0001';
  while (text.includes(gone)) gone += '\u0001';
  let kept = text;
  for (const { start, end, exact, text: comment } of findComments(file, text).reverse()) {
    if (exact) { kept = kept.slice(0, start) + kept.slice(end); continue; }
    const before = kept.slice(kept.lastIndexOf('\n', start - 1) + 1, start);
    const rest = kept.slice(end, lineEnd(kept, end));
    const left = kept.slice(0, start).replace(/[ \t]+$/, '');
    const right = kept.slice(end).replace(/^[ \t]+/, '');
    const inMarkup = markup && comment.startsWith('<!--');
    const newlines = inMarkup || ext === '.css' ? '' : '\n'.repeat(comment.split('\n').length - 1);
    if (!before.trim() && !rest.trim()) kept = kept.slice(0, start) + gone + kept.slice(end);
    else if (inMarkup) kept = (rest.trim() ? kept.slice(0, start) : left) + kept.slice(end);
    else if (!before.trim()) kept = kept.slice(0, start) + newlines + right;
    else kept = left + (newlines || join(ext, left, right, left.length < start || right.length < kept.length - end)) + right;
  }
  const out = [];
  let cut = false;
  for (const line of kept.split('\n')) {
    if (line.includes(gone)) { cut = true; continue; }
    if (cut && !line.trim() && (!out.length || !out.at(-1).trim() || /[{([]$/.test(out.at(-1)))) continue;
    cut = false;
    out.push(line);
  }
  return out.join('\n');
}

export function codeFiles(dir, base = dir, out = []) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, d.name);
    if (d.isDirectory()) {
      if (!SKIP_ANYWHERE.has(d.name) && !SKIP_AT_ROOT.has(path.relative(ROOT, file))) codeFiles(file, base, out);
    } else if (d.isFile() && readable(d.name)) out.push(path.relative(base, file));
  }
  return out.sort();
}

export function commentsIn(dir) {
  return codeFiles(dir).flatMap((file) => findComments(file, fs.readFileSync(path.join(dir, file), 'utf8')).map((c) => ({ file, line: c.line, text: c.text.split('\n')[0].slice(0, 100) })));
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--fix')) {
    for (const file of codeFiles(ROOT)) {
      const at = path.join(ROOT, file);
      const text = fs.readFileSync(at, 'utf8');
      const next = stripComments(file, text);
      if (next !== text) { fs.writeFileSync(at, next); console.log(file); }
    }
  }
  const left = commentsIn(ROOT);
  for (const c of left) console.log(`${c.file}:${c.line} ${c.text}`);
  process.exitCode = left.length ? 1 : 0;
}
