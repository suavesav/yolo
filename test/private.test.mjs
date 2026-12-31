import fs from 'node:fs';

const dir = new URL('../private/', import.meta.url);
let files = [];
try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort(); } catch (e) { if (e.code !== 'ENOENT') throw e; }

for (const f of files) await import(new URL(f, dir));
