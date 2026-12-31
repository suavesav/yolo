#!/usr/bin/env node

import fs from 'node:fs';
import { runChild, failBuild, endRun, strayWatch } from './build.mjs';

let job;
try {
  job = JSON.parse(process.argv[2] || '');
  if (!job || typeof job !== 'object' || !job.id || !job.repoDir) throw new Error('job needs id and repoDir');
} catch (e) {
  console.error(`runner: ${e.message}`);
  process.exit(2);
}

function forget() {
  try {
    if (job.pidFile && fs.readFileSync(job.pidFile, 'utf8').trim() === String(process.pid)) fs.unlinkSync(job.pidFile);
  } catch {}
}

const watch = job.leads === true ? strayWatch(process.pid) : null;
if (watch && typeof job.sampleMark === 'string') {
  const read = watch.sample;
  watch.sample = () => {
    read();
    try { fs.writeFileSync(job.sampleMark, String(watch.strays().length)); } catch {}
  };
}

function finish(code) {
  forget();
  try { if (watch) endRun(process.pid, { self: true, remembered: watch.strays() }); } catch {}
  process.exit(code);
}

try {
  await runChild({ ...job, watch });
} catch (e) {
  console.error(`runner: ${e.stack || e}`);
  try { failBuild(job.repoDir, job.id, `runner: ${e.message || e}`); } catch {}
  finish(1);
}
finish(0);
