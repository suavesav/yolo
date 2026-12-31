import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'Shell', 'Shell', 'bridges', 'SpeechTranscript.swift');

const harness = `
import Foundation
struct In: Decodable { let text: String; let start: Double; let end: Double; let at: Double }
let data = FileHandle.standardInput.readDataToEndOfFile()
let results = try JSONDecoder().decode([In].self, from: data)
var t = SpeechTranscript()
var out: [String] = []
for r in results { out.append(t.take(r.text, start: r.start, end: r.end, at: r.at)) }
FileHandle.standardOutput.write(try JSONEncoder().encode(out))
`;

let hasSwift = false;
try { execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }); hasSwift = true; } catch {}
const skip = hasSwift ? false : 'no Swift toolchain';

let dir;
let bin;
before(() => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-speech-'));
  fs.writeFileSync(path.join(dir, 'main.swift'), harness);
  bin = path.join(dir, 'transcript');
  execFileSync('xcrun', ['swiftc', '-module-cache-path', path.join(dir, 'mc'), '-o', bin, source, path.join(dir, 'main.swift')], { stdio: 'pipe' });
});
after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

const run = (steps) => JSON.parse(execFileSync(bin, [], {
  input: JSON.stringify(steps.map(([text, start, end, at]) => ({ text, start, end, at }))),
  encoding: 'utf8',
}));

test('a result that revises the live utterance replaces it', { skip }, () => {
  assert.deepEqual(run([
    ['bench', 0.5, 0.9, 10.0],
    ['bench one', 0.5, 1.4, 10.3],
    ['bench 135', 0.5, 1.8, 10.6],
  ]), ['bench', 'bench one', 'bench 135']);
});

test('a result that starts after the live utterance ended joins it', { skip }, () => {
  assert.deepEqual(run([
    ['bench 135', 0.5, 1.8, 10.0],
    ['for five', 3.2, 3.9, 12.5],
    ['for 5', 3.2, 3.9, 12.7],
    ['then squats', 6.0, 6.8, 15.2],
  ]), ['bench 135', 'bench 135 for five', 'bench 135 for 5', 'bench 135 for 5 then squats']);
});

test('a one word utterance with no duration falls back to the pause rule', { skip }, () => {
  assert.deepEqual(run([
    ['bench', 0.5, 0.5, 10.0],
    ['bench press', 0.5, 1.2, 10.2],
    ['one thirty five', 2.4, 3.3, 12.0],
  ]), ['bench', 'bench press', 'bench press one thirty five']);
});

test('without segment times, a quick revision replaces even when the first word changes', { skip }, () => {
  assert.deepEqual(run([
    ['one thirty five', 0, 0, 10.0],
    ['135', 0, 0, 10.2],
  ]), ['one thirty five', '135']);
});

test('without segment times, new words after a pause join', { skip }, () => {
  assert.deepEqual(run([
    ['135', 0, 0, 10.0],
    ['for five', 0, 0, 11.3],
    ['for 5', 0, 0, 12.5],
  ]), ['135', '135 for five', '135 for 5']);
});

test('the first result and empty results do not add separators', { skip }, () => {
  assert.deepEqual(run([
    ['', 0, 0, 10.0],
    ['bench', 0.5, 0.9, 10.5],
  ]), ['', 'bench']);
});
