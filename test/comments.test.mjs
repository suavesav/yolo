import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findComments, stripComments, commentsIn } from '../host/comments.mjs';
import { APPS_DIR, scopedApps } from '../host/app-check.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const found = (file, text) => findComments(file, text).map((c) => c.text);

test('no comments in the code', () => {
  const scoped = process.env.YOLO_TEST_APPS !== undefined;
  const dirs = scoped ? scopedApps(APPS_DIR).map((app) => path.join(APPS_DIR, app)) : [ROOT];
  const bad = dirs.flatMap((dir) => commentsIn(dir).map((c) => `${path.relative(ROOT, path.join(dir, c.file))}:${c.line} ${c.text}`));
  assert.deepEqual(bad, [], 'remove them, or run node host/comments.mjs --fix');
});

test('javascript: comments are found, and strings, templates and regexes are not', () => {
  assert.deepEqual(found('a.js', 'a(); // one\n/* two */ b();\n'), ['// one', '/* two */']);
  assert.deepEqual(found('a.mjs', '#!/usr/bin/env node\nconst u = "http://x"; const v = \'/* no */\';\n'), []);
  assert.deepEqual(found('a.js', 'const t = `// no ${a /* yes */ + `/* no */`} // no`;\n'), ['/* yes */']);
  assert.deepEqual(found('a.js', 'const r = /[/*]\\/\\//g; return /\\/\\*x/.test(s);\nconst d = a / b; // yes\n'), ['// yes']);
  assert.deepEqual(found('a.js', 'const d = list[0] / f(x) / 2; // yes\n'), ['// yes']);
});

test('javascript: a slash is a regex or a division by what comes before it', () => {
  for (const code of [
    'if (ok) /[/*]+/.test(s);\nx("*/");\n', 'if (ok) /[//]/.test(s);\n', 'export default /[/*]/;\n', 'const s = "a\\\r\n// no";\r\n',
    'const p = `page ${i++ / 2}/${n}`;\nconst u = `https://x.y/z`;\n', 'const p = `${θ / 2}/${n}`;\nconst u = `https://x.y/z`;\n',
  ]) {
    assert.deepEqual(found('a.js', code), [], code);
    assert.equal(stripComments('a.js', code), code);
  }
  for (const code of ['i++ / n * 100; // yes\n', 'θ / 2; a / b; // yes\n', '1. / 2; // yes\n', '(a) / 2; // yes\n', 'x.if (a) / 2; // yes\n', 'await (a) / 2; // yes\n']) assert.deepEqual(found('a.js', code), ['// yes'], code);
});

test('html: only comments and scripts a browser runs are read', () => {
  for (const code of ['<script type="text/plain">see http://x.y</script>', '<a title="<!-- no -->">x</a>', '<textarea><!-- no --></textarea>', '<script type="importmap">{"a":"//x"}</script>']) assert.deepEqual(found('a.html', code), [], code);
  assert.deepEqual(found('a.htm', '<script data-type="json">a(); // yes\n</script>'), ['// yes']);
});

test('stripping markup and css keeps what renders and what is selected', () => {
  const html = (s) => stripComments('a.html', s);
  assert.equal(html('foo<!-- x -->bar'), 'foobar');
  assert.equal(html('<li>a</li><!--\n--><li>b</li>'), '<li>a</li><li>b</li>');
  assert.equal(html('<pre>a\n<!-- x -->\nb</pre>'), '<pre>a\n\nb</pre>');
  assert.equal(html('<p>\n  <!-- x\n  y -->\n  a\n</p>\n'), '<p>\n  a\n</p>\n');
  assert.equal(stripComments('a.css', '.a/* x */.b{}'), '.a.b{}');
  assert.equal(stripComments('a.css', '.a /* x */ .b{margin:1px/* y */2px}'), '.a .b{margin:1px 2px}');
  assert.equal(stripComments('a.css', '@media screen and/**/(width:1px){}'), '@media screen and (width:1px){}');
});

test('shell: quoting and expansions', () => {
  assert.deepEqual(found('a.sh', 'a=$\'it\\\'s # no\'\nb="$(echo "c # no")"\nc=${x/ #/y}\n(# yes\n)\n'), ['# yes']);
});

test('css, html, swift and shell', () => {
  assert.deepEqual(found('a.css', 'a{background:url(//x/*.png);content:"/* no */"}/* yes */'), ['/* yes */']);
  assert.deepEqual(found('a.html', '<!-- one --><style>a{}/* two */</style><script>b(); // three\n</script><a href="http://x">// text</a><script type="application/json">"/* no */"</script>'), ['<!-- one -->', '/* two */', '// three']);
  assert.deepEqual(found('a.svg', '<svg><!-- c --></svg>'), ['<!-- c -->']);
  assert.deepEqual(found('a.swift', 'let a = "http://x \\(f("// no")) /* no */" // yes\n/* a /* b */ c */ let b = #"\\(// no)"#\nlet c = """\n// no\n"""\n'), ['// yes', '/* a /* b */ c */']);
  assert.deepEqual(found('a.sh', '#!/bin/sh\necho "# no" \'# no\' ${#x} $# # yes\ncat <<EOF\n# no\nEOF\n# yes too\n'), ['# yes', '# yes too']);
});

test('an app-lint allow marker is not a comment; the words without a rule and a reason are', () => {
  assert.equal(found('a.js', '// the app-lint: allow marker\nx(); // app-lint: allow eval\n// app-lint: allow nothing here\n').length, 3);
  assert.deepEqual(found('a.js', 'x(); // app-lint: allow eval a calculator\n'), []);
});

test('stripping leaves the code and no hole where a comment was', () => {
  assert.equal(stripComments('a.js', '// head\n// more\n\nimport a;\n\n// why\n\nb(); // trailing\ntry { c(); } catch { /* ignore */ }\nf(/* x */ 1);\n'), 'import a;\n\nb();\ntry { c(); } catch {}\nf(1);\n');
  assert.equal(stripComments('a.js', 'const s = `\n\n// kept\n`;\n'), 'const s = `\n\n// kept\n`;\n');
  assert.equal(stripComments('a.css', '/* a */\na{}\n\n/* b */\nb{}\n'), 'a{}\n\nb{}\n');
});
