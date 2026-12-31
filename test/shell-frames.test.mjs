import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../Shell/Shell/${f}`, import.meta.url), 'utf8');

test('shell lets an https iframe load off-origin', () => {
  assert.match(read('ShellViewController.swift'), /scheme == "https", let frame = action\.targetFrame, !frame\.isMainFrame/);
});

test('bridge still answers only the main frame', () => {
  assert.match(read('BridgeDispatcher.swift'), /guard message\.frameInfo\.isMainFrame/);
});
