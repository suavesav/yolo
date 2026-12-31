import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { removalMarks } from '../host/serve.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const swift = (f) => read('Shell', 'Shell', f);
const skip = spawnSync('swiftc', ['--version'], { encoding: 'utf8' }).status !== 0 && 'no swiftc on this machine';

const MAIN = `import Foundation

final class Memory: UserDefaults {
    var held: [String: Any] = [:]
    override func data(forKey key: String) -> Data? { held[key] as? Data }
    override func set(_ value: Any?, forKey key: String) { held[key] = value }
}

@MainActor
final class Owner {
    var shown: [String] = []
    var answers: [Bool?] = []
    var atOnce = 0
    var most = 0
    var during: () -> Void = {}

    func show(_ q: PermissionQuestion) async -> Bool? {
        shown.append("\\(q.asker.app ?? "-")/\\(q.permission.rawValue)")
        atOnce += 1
        most = max(most, atOnce)
        try? await Task.sleep(nanoseconds: 20_000_000)
        during()
        atOnce -= 1
        return answers.isEmpty ? true : answers.removeFirst()
    }
}

@MainActor
struct Phone {
    let memory = Memory()
    let owner = Owner()
    let store: AppPermissions
    let desk: PermissionDesk

    init(system: PermissionDesk.SystemAnswer = .none, _ answers: Bool?...) {
        let store = AppPermissions(defaults: memory)
        let owner = self.owner
        owner.answers = answers
        self.store = store
        desk = PermissionDesk(store: store, system: { _ in system }, show: { await owner.show($0) })
    }

    func ask(_ app: String, _ p: SystemPermission = .photos, inFront: Bool = true) async -> PermissionDesk.Outcome {
        await ask(.installed(app: app, mark: store.mark(app)), p, inFront: inFront)
    }

    func ask(_ asker: Asker, _ p: SystemPermission = .photos, inFront: Bool = true) async -> PermissionDesk.Outcome {
        await desk.ask(PermissionQuestion(asker: asker, permission: p, called: nil), inFront: { inFront })
    }

    func sync(_ apps: Set<String>, _ marks: [String: String]?, from server: String = "mac:1") {
        store.synced(from: server, apps: apps, marks: marks)
    }
}

func say(_ step: String, _ parts: Any?...) {
    print(step + ": " + parts.map { $0.map { "\\($0)" } ?? "nil" }.joined(separator: " "))
}

do {
    let p = Phone(nil as Bool?)
    p.owner.answers = [true]
    say("first", await p.ask("tip"), await p.ask("tip"), p.owner.shown)
    let again = AppPermissions(defaults: p.memory)
    say("kept", again.answer("tip", .photos), again.answer("tip", .microphone), again.answer("tuner", .photos))
}
do {
    let p = Phone(false)
    say("refused", await p.ask("tip"), await p.ask("tip"), await p.ask("tip"), p.owner.shown)
    say("others ask", await p.ask("tuner"), await p.ask("tip", .microphone), p.owner.shown)
}
do {
    let p = Phone(true)
    async let a = p.ask("tip")
    async let b = p.ask("tip")
    async let c = p.ask("tip")
    say("repeated", await a, await b, await c, p.owner.shown)
}
do {
    let p = Phone(true, false)
    async let a = p.ask("tip", .speech)
    async let b = p.ask("tip", .microphone)
    let both = await [a, b]
    say("two", both.filter { $0 == .allowed }.count, both.filter { $0 == .refused }.count, p.owner.shown.count, p.owner.most)
}
do {
    let p = Phone(nil, true)
    async let a = p.ask("tip")
    async let b = p.ask("tip")
    say("closed", await a, await b, p.store.answer("tip", .photos), p.owner.shown.count)
    say("asked later", await p.ask("tip"), p.owner.shown.count)
}
do {
    let p = Phone()
    say("behind", await p.ask("tip", inFront: false), p.owner.shown)
    p.store.set(true, "tip", .photos)
    say("behind, iOS not asked", await p.ask("tip", inFront: false))
    let q = Phone(system: .allowed)
    q.store.set(true, "tip", .photos)
    say("behind, iOS allowed", await q.ask("tip", inFront: false))
}
do {
    let p = Phone()
    var checks = 0
    let q = PermissionQuestion(asker: .installed(app: "tip", mark: nil), permission: .photos, called: nil)
    say("left before it showed", await p.desk.ask(q, inFront: { checks += 1; return checks == 1 }), p.owner.shown, p.store.answer("tip", .photos))
}
do {
    let p = Phone(system: .refused)
    say("iOS refused", await p.ask("tip"), p.owner.shown, p.store.answer("tip", .photos))
}
do {
    let p = Phone(true, false)
    p.store.set(true, "tip", .photos)
    let visit = PreviewVisit()
    let page = Asker.preview(app: "tip", visit: visit)
    say("preview", await p.ask(page), await p.ask(page), p.owner.shown)
    say("opened again", await p.ask(.preview(app: "tip", visit: PreviewVisit())), p.owner.shown.count, p.store.answer("tip", .photos))
    say("nobody", await p.ask(.nobody), p.owner.shown.count)
}
do {
    let p = Phone()
    p.sync(["tip", "tuner"], ["tip": "", "tuner": "a1"])
    for app in ["tip", "tuner"] { p.store.set(true, app, .photos) }
    p.sync(["tip", "tuner"], ["tip": "", "tuner": "a1"])
    say("same apps", p.store.apps)
    p.sync(["tip", "tuner"], nil)
    say("no marks", p.store.apps, p.store.mark("tuner"))
    p.sync(["tip", "tuner"], [:])
    say("empty marks", p.store.apps, p.store.mark("tuner"))
    p.sync(["tip", "tuner"], ["tip": "b2", "tuner": "a1"])
    say("replaced between syncs", p.store.apps)
    p.sync(["tip"], ["tip": "b2"])
    say("removed", p.store.apps, AppPermissions(defaults: p.memory).apps)
}
do {
    let p = Phone()
    p.store.set(true, "tip", .photos)
    p.sync(["tip"], ["tip": ""])
    say("answered before the first marks", p.store.apps, p.store.mark("tip"))
    p.sync(["tip"], ["tip": "a1"])
    say("replaced after the first marks", p.store.apps)
    p.store.set(true, "tip", .photos)
    p.sync(["tip"], ["tip": "a1"], from: "mac:2")
    say("another server", p.store.apps, p.store.mark("tip"))
}
do {
    let p = Phone(true)
    p.sync(["tip"], ["tip": "a1"])
    let old = Asker.installed(app: "tip", mark: "a1")
    p.owner.during = { p.sync(["tip"], ["tip": "b2"]) }
    say("replaced while asking", await p.ask(old), p.store.answer("tip", .photos))
    say("old page", await p.ask(old), p.owner.shown.count)
}
do {
    let m = Memory()
    m.held["appPermissions"] = Data("{".utf8)
    say("damaged", AppPermissions(defaults: m).apps)
}
do {
    let p = Phone(false)
    let tip = PermissionQuestion(asker: .installed(app: "tip", mark: nil), permission: .photos, called: nil)
    say("off before an answer", p.desk.off(tip))
    _ = await p.ask("tip")
    say("off", p.desk.off(tip), p.desk.allow(tip), p.desk.off(tip), p.store.answer("tip", .photos), await p.ask("tip"), p.owner.shown.count)
    let q = Phone(system: .refused)
    say("off in iOS", q.desk.off(tip))
    q.store.set(true, "tip", .photos)
    say("off in iOS, allowed here", q.desk.off(tip))
    q.store.set(false, "tip", .photos)
    say("off in both", q.desk.off(tip))
}
do {
    let p = Phone()
    p.store.set(false, "tip", .photos)
    let visit = PreviewVisit()
    visit.answers[.photos] = false
    let page = PermissionQuestion(asker: .preview(app: "tip", visit: visit), permission: .photos, called: nil)
    say("preview allowed in place", p.desk.off(page), p.desk.allow(page), visit.answers[.photos], p.store.answer("tip", .photos))
    let nobody = PermissionQuestion(asker: .nobody, permission: .photos, called: nil)
    say("nobody in place", p.desk.off(nobody), p.desk.allow(nobody))
    p.sync(["tip"], ["tip": "a1"])
    let old = PermissionQuestion(asker: .installed(app: "tip", mark: "a1"), permission: .photos, called: nil)
    p.sync(["tip"], ["tip": "b2"])
    say("replaced in place", p.desk.off(old), p.desk.allow(old), p.store.answer("tip", .photos))
}
do {
    let n = RefusalNotices()
    func ask(_ app: String, _ p: SystemPermission = .photos) -> PermissionQuestion {
        PermissionQuestion(asker: .installed(app: app, mark: nil), permission: p, called: nil)
    }
    say("notice", n.take(ask("tip"), .forApp), n.take(ask("tip"), .forApp), n.take(ask("tip", .microphone), .forApp), n.take(ask("tip"), .inIOS))
    n.touched()
    say("notice after another page", n.take(ask("tuner"), .forApp), n.take(ask("tip"), .forApp))
    n.wentHome()
    say("notice when opened again", n.take(ask("tip"), .forApp))
    n.wentHome()
    n.asked(ask("tip"))
    say("notice on the heels of a refusal", n.take(ask("tip"), .forApp), n.take(ask("tip", .microphone), .forApp), n.take(ask("tuner"), .forApp), n.take(ask("tip"), .forApp))
    n.touched()
    say("notice after a touch", n.take(ask("tip"), .forApp), n.take(ask("tip"), .forApp))
}
do {
    let t = Date()
    var taps = EarlyTaps()
    let unseen = taps.up(at: t)
    taps.shown(at: t)
    say("early taps", unseen, taps.up(at: t + 0.4), taps.up(at: t + 0.6), taps.up(at: t + 1.2))
    var held = EarlyTaps()
    held.shown(at: t)
    held.down(at: t + 0.1)
    let release = held.up(at: t + 3)
    held.down(at: t + 4)
    say("held", release, held.up(at: t + 4.1))
    var slid = EarlyTaps()
    slid.shown(at: t)
    slid.down(at: t + 0.1)
    slid.cancelled()
    say("slid off", slid.up(at: t + 3))
}
let names = AppNames(Data(#"[{"dir":"tip","name":"Tip"},{"dir":"photo-sorter","name":"Photo Sorter"},{"dir":"bare"}]"#.utf8))
for (app, called) in [("tip", "Tip"), ("tip", "photo  sorter"), ("tip", "Photo-Sorter"), ("tip", "Bare"), ("tip", "Yolo"), ("tip", ""), ("tip", "\\u{202E}\\u{200B}\\n"),
                      ("tip", "A”\\u{202E} to use Haptics? “B\\n\\"C"), ("tip", String(repeating: "x", count: 60)), ("tip", "Photo_Sorter"), ("tip", "Ph\\u{043E}to Sorter"), ("tip", "Y\\u{043E}lo"), ("tip", "Caf\\u{E9}"), ("tip", "Kid\\u{2019}s Photos"),
                      ("tip", "\\u{1F3B5}"), ("tip", "A\\u{201E} to use Haptics? \\u{201F}B\\u{FF02}\\u{AB}C\\u{BB}"), ("tip", "Z" + String(repeating: "\\u{0301}", count: 200))] {
    say("name", names.name(of: app, called: called))
}
say("name", names.name(of: "photo-sorter"), names.name(of: "gone"))
`;

let tmp;
let said = {};
before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-permissions-')));
  if (skip) return;
  const main = path.join(tmp, 'main.swift');
  const bin = path.join(tmp, 'check');
  fs.writeFileSync(main, MAIN);
  const built = spawnSync('swiftc', ['-swift-version', '5', '-suppress-warnings', '-module-cache-path', path.join(tmp, 'cache'), path.join(ROOT, 'Shell', 'Shell', 'AppPermissions.swift'), main, '-o', bin], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  const ran = spawnSync(bin, [], { encoding: 'utf8', timeout: 20000 });
  assert.equal(ran.status, 0, ran.stderr);
  said = Object.groupBy(ran.stdout.trim().split('\n'), (l) => l.slice(0, l.indexOf(': ')));
  for (const k of Object.keys(said)) said[k] = said[k].map((l) => l.slice(k.length + 2));
});
after(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

const is = (step, want) => assert.deepEqual(said[step], [want], step);

test('the owner is asked once per app and per permission, and the answer is kept', { skip }, () => {
  is('first', 'allowed allowed ["tip/photos"]');
  is('kept', 'true nil nil');
  is('refused', 'refused refused refused ["tip/photos"]');
  is('others ask', 'allowed allowed ["tip/photos", "tuner/photos", "tip/microphone"]');
});

test('calls made while a question is open share it, and two questions never show at once', { skip }, () => {
  is('repeated', 'allowed allowed allowed ["tip/photos"]');
  is('two', '1 1 2 1');
});

test('a question closed without an answer keeps nothing, and every call waiting on it fails', { skip }, () => {
  is('closed', 'unasked unasked nil 1');
  is('asked later', 'allowed 2');
  is('left before it showed', 'unasked [] nil');
});

test('an app that is not in front raises neither the question nor the iOS prompt', { skip }, () => {
  is('behind', 'unasked []');
  is('behind, iOS not asked', 'unasked');
  is('behind, iOS allowed', 'allowed');
});

test('once iOS has refused there is no question and no answer is kept', { skip }, () => is('iOS refused', 'refused [] nil'));

test('a preview asks on its own, holds its answer while it is open, and leaves the app\'s answer alone', { skip }, () => {
  is('preview', 'allowed allowed ["tip/photos"]');
  is('opened again', 'refused 2 true');
  is('nobody', 'refused 2');
});

test('a removed app loses its answers, also when another took its folder between two syncs', { skip }, () => {
  is('same apps', '["tip", "tuner"]');
  is('no marks', '["tip", "tuner"] a1');
  is('empty marks', '["tip", "tuner"] a1');
  is('replaced between syncs', '["tuner"]');
  is('answered before the first marks', '["tip"] ');
  is('replaced after the first marks', '[]');
  is('another server', '[] a1');
  is('removed', '[] []');
  is('replaced while asking', 'unasked nil');
  is('old page', 'unasked 1');
  is('damaged', '[]');
});

test('the owner can allow a refused app in place, and only the page that was refused gets it', { skip }, () => {
  is('off before an answer', 'nil');
  is('off', 'forApp true nil true allowed 1');
  is('off in iOS', 'inIOS');
  is('off in iOS, allowed here', 'inIOS');
  is('off in both', 'forApp');
  is('preview allowed in place', 'forApp true true false');
  is('nobody in place', 'nil false');
  is('replaced in place', 'nil false nil');
});

test('the strip shows once each time an app is opened, and after a refusal only once the owner touches the app', { skip }, () => {
  is('notice', 'true false true true');
  is('notice after another page', 'true false');
  is('notice when opened again', 'true');
  is('notice on the heels of a refusal', 'false true true false');
  is('notice after a touch', 'true false');
});

test('a tap in the first half second is dropped and starts the half second again, also one held past it', { skip }, () => {
  is('early taps', 'false false false true');
  is('held', 'false true');
  is('slid off', 'true');
});

test('the name in the question cannot pass for another app, for yolo or for part of the sentence', { skip }, () => {
  assert.deepEqual(said.name, [
    'Tip', 'photo sorter (tip)', 'Photo-Sorter (tip)', 'Bare (tip)', 'Yolo (tip)', 'tip', 'tip',
    'A to use Haptics? B C', `${'x'.repeat(39)}…`, 'Photo_Sorter (tip)', 'Ph\u043Eto Sorter (tip)', 'Y\u043Elo (tip)', 'Caf\u00E9', 'Kid\u2019s Photos',
    '\u{1F3B5} (tip)', 'A to use Haptics? B C', 'tip', 'Photo Sorter gone',
  ]);
});

const FRAMEWORKS = {
  UIKit: null, WebKit: null, Foundation: null, CryptoKit: null, Security: null, Darwin: null, os: null,
  Accelerate: null, UniformTypeIdentifiers: null,
  LocalAuthentication: null,
  AVFoundation: 'microphone', AVFAudio: 'microphone', AudioToolbox: 'microphone', AVKit: null,
  Photos: 'photos', PhotosUI: 'photos', Speech: 'speech',
};
const CALLS = [
  ['microphone', /\brequestRecordPermission\b|\binputNode\b|\bAVAudioRecorder\b|\brecordPermission\b|\.playAndRecord\b|\.record\b|\bAudioQueueNewInput\b|\bAudioUnit\w*/],
  ['camera or microphone', /\bAVCapture\w+/],
  ['camera', /\bUIImagePickerController\b/],
  ['notifications', /\bUNUserNotificationCenter\b|\bregisterForRemoteNotifications\b/],
];
const USAGE = {
  NSPhotoLibraryUsageDescription: 'photos',
  NSMicrophoneUsageDescription: 'microphone',
  NSSpeechRecognitionUsageDescription: 'speech',
  NSFaceIDUsageDescription: null,
};
const GATE = 'PermissionGate.swift';
const OUTSIDE_BRIDGES = ['BridgeDispatcher.swift', GATE, 'PhotoPlayer.swift', 'PhotoSchemeHandler.swift', 'ShellViewController.swift'];

function used(source) {
  const found = new Set();
  for (const [, name] of source.matchAll(/\bimport\s+(?:(?:struct|class|enum|func|protocol|typealias|let|var)\s+)?(\w+)/g)) {
    if (!Object.hasOwn(FRAMEWORKS, name)) found.add(`the framework ${name}`);
    else if (FRAMEWORKS[name]) found.add(FRAMEWORKS[name]);
  }
  for (const [permission, call] of CALLS) if (call.test(source)) found.add(permission);
  return [...found];
}

function guarded(files) {
  return Object.entries(files).filter(([file]) => path.basename(file) !== GATE).flatMap(([file, source]) => {
    const uses = used(source);
    return uses.length ? [...source.matchAll(/^(?:[@\w]+ )*(?:class|struct|enum|actor|protocol) (\w+)/gm)].map(([, name]) => ({ file, uses, name: new RegExp(`\\b${name}\\b`) })) : [];
  });
}

function reached(files) {
  const types = guarded(files);
  return Object.entries(files).map(([file, source]) => [file, [...new Set([...used(source), ...types.filter((t) => t.file !== file && t.name.test(source)).flatMap((t) => t.uses)])].sort()]);
}

function unsaid(files) {
  const bridges = Object.entries(files).flatMap(([file, source]) => [...source.matchAll(/struct (\w+)Bridge: Bridge \{([\s\S]*?)func register/g)]
    .map(([, area, head]) => ({ area, says: [.../let permissions: \[SystemPermission\] = \[([^\]]*)\]/.exec(head)?.[1].matchAll(/\.(\w+)/g) ?? []].map((m) => m[1]) })));
  return reached(files).filter(([file]) => file.startsWith('bridges/')).flatMap(([file, uses]) => {
    const own = bridges.filter((b) => path.basename(file).startsWith(b.area));
    return uses.filter((p) => !own.some((b) => b.says.includes(p))).map((p) => `${file} uses ${p}`);
  });
}

const shellFiles = () => Object.fromEntries(fs.readdirSync(path.join(ROOT, 'Shell', 'Shell'), { recursive: true }).filter((f) => f.endsWith('.swift')).map((f) => [f, swift(f)]));
const bridgeFiles = () => Object.fromEntries(Object.entries(shellFiles()).filter(([f]) => f.startsWith('bridges/')));

test('a bridge says which system permissions it uses, its own or through another file', () => {
  const files = shellFiles();
  assert.deepEqual(unsaid(files), []);
  const bridge = (area, list, body = '') => `struct ${area}Bridge: Bridge {\n    let permissions: [SystemPermission] = [${list}]\n    func register(_ r: inout Registry) { ${body} }\n}\n`;
  const added = (more) => unsaid({ ...files, ...more });
  assert.deepEqual(added({ 'bridges/CameraBridge.swift': `import AVFoundation\n${bridge('Camera', '', 'AVCaptureSession()')}` }), ['bridges/CameraBridge.swift uses camera or microphone', 'bridges/CameraBridge.swift uses microphone']);
  assert.deepEqual(added({ 'bridges/PlaceBridge.swift': `import UIKit; import CoreLocation\n${bridge('Place', '')}` }), ['bridges/PlaceBridge.swift uses the framework CoreLocation']);
  assert.deepEqual(added({ 'bridges/CameraBridge.swift': bridge('Camera', ''), 'bridges/CameraRoll.swift': 'import Photos' }), ['bridges/CameraRoll.swift uses photos']);
  assert.deepEqual(added({ 'bridges/CameraBridge.swift': bridge('Camera', '.photos'), 'bridges/CameraRoll.swift': 'import Photos' }), []);
  for (const [call, permission] of [['PhotoSchemeHandler.requestJPEG(id: id, w: 80)', 'photos'], ['PhotoQueryCache.ids(q)', 'photos'], ['PitchEngine.shared.start()', 'microphone']]) {
    assert.deepEqual(added({ 'bridges/SlyBridge.swift': `import UIKit\n${bridge('Sly', '', call)}` }), [`bridges/SlyBridge.swift uses ${permission}`], call);
  }
  assert.deepEqual(added({ 'bridges/SlyBridge.swift': bridge('Sly', '', 'SpeechEngine.shared.start(locale: nil)') }), ['bridges/SlyBridge.swift uses microphone', 'bridges/SlyBridge.swift uses speech']);
  assert.deepEqual(added({ 'bridges/PitchBridge.swift': files['bridges/PitchBridge.swift'].replace('[.microphone]', '[]') }), ['bridges/PitchBridge.swift uses microphone']);
});

test('outside the bridges only the files that check the answer first reach a system permission', () => {
  const outside = (files) => reached(files).filter(([f, uses]) => !f.startsWith('bridges/') && uses.length).map(([f]) => f).sort();
  assert.deepEqual(outside(shellFiles()), [...OUTSIDE_BRIDGES].sort());
  assert.ok(outside({ ...shellFiles(), 'engines/Locator.swift': 'import CoreLocation' }).includes('engines/Locator.swift'));
});

function detours(files) {
  const types = guarded(files);
  const inShell = ['BridgeDispatcher.swift', 'ShellViewController.swift'].flatMap((file) => files[file].split('\n')
    .filter((line) => types.some((t) => t.name.test(line))).map((line) => `${file}: ${line.trim().replace(/^(static let bridges: \[Bridge\] = ).*/, '$1')}`));
  const throughGate = Object.entries(files).filter(([f]) => f.startsWith('bridges/'))
    .flatMap(([f, source]) => [...source.matchAll(/\bPermissionGate\b(?:\.\w+)?/g)].map(([call]) => `${f}: ${call}`));
  const loose = Object.entries(files).filter(([, source]) => used(source).length)
    .flatMap(([f, source]) => [...source.matchAll(/^(?:[@\w]+ )*(?:func|let|var|typealias|extension) \w+/gm)].map(([line]) => `${f}: ${line}`));
  return [...inShell, ...throughGate, ...loose];
}

test('no shell file hands a bridge a system permission the bridge does not name', () => {
  const files = shellFiles();
  const known = [
    'BridgeDispatcher.swift: static let bridges: [Bridge] = ',
    'ShellViewController.swift: config.setURLSchemeHandler(PhotoSchemeHandler(), forURLScheme: "photo")',
    'bridges/ShellBridge.swift: PermissionGate.showList',
    'PermissionGate.swift: extension SystemPermission',
    'bridges/PhotosQuery.swift: extension PHAsset',
  ];
  assert.deepEqual(detours(files).sort(), [...known].sort());
  const added = (file, text) => detours({ ...files, [file]: `${files[file]}\n${text}` }).filter((d) => !known.includes(d));
  assert.deepEqual(added('ShellViewController.swift', '    func hear() { PitchEngine.shared.start() }'), ['ShellViewController.swift: func hear() { PitchEngine.shared.start() }']);
  assert.deepEqual(added('BridgeDispatcher.swift', '    static func play() { PhotoPlayer.play(a) }'), ['BridgeDispatcher.swift: static func play() { PhotoPlayer.play(a) }']);
  assert.deepEqual(added('bridges/StoreBridge.swift', 'let x = PermissionGate.newest()'), ['bridges/StoreBridge.swift: PermissionGate.newest']);
  assert.deepEqual(added('PhotoPlayer.swift', 'func newestPhoto() {}'), ['PhotoPlayer.swift: func newestPhoto']);
});

test('every usage text in the app belongs to a permission the owner is asked about per app', () => {
  const keys = [...new Set([...read('scripts', 'gen-xcodeproj.mjs').matchAll(/NS\w+UsageDescription/g), ...read('scripts', 'infoplist.mjs').matchAll(/NS\w+UsageDescription/g)].map((m) => m[0]))];
  for (const k of keys) assert.ok(Object.hasOwn(USAGE, k), `${k}: add the permission to SystemPermission and its bridge, then here`);
  const cases = /enum SystemPermission: String, CaseIterable \{\s*\n\s*case ([^\n]+)/.exec(swift('AppPermissions.swift'))[1].split(', ');
  assert.deepEqual(cases.sort(), Object.values(USAGE).filter(Boolean).sort());
});

test('the dispatcher asks for every permission of a method before it runs, and methods that skip it are listed', () => {
  const d = swift('BridgeDispatcher.swift');
  assert.match(d, /permissions: b\.freeMethods\.contains\(name\) \? \[\] : b\.permissions/);
  const ask = d.indexOf('switch await caller.ask(permission) {');
  assert.ok(ask > d.indexOf('await caller.allows(area)') && d.indexOf('try await known.handler(params)') > ask);
  assert.match(d, /case \.allowed: continue\s*\n\s*case \.refused: return known\.whenRefused\.map \{ \(\$0, nil\) \} \?\? \(nil, permission\.refusal\)\s*\n\s*case \.unasked: return \(nil, "busy"\)/);
  assert.doesNotMatch(/extension Bridge \{([\s\S]*?)\n\}/.exec(d)[1], /permissions/);
  const free = Object.values(bridgeFiles()).flatMap((s) => [...(/let freeMethods: Set<String> = \[([^\]]*)\]/.exec(s)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual(free.sort(), ['pitch.stop', 'pitch.tone', 'speech.stop']);
});

test('only the native sheets set an answer, and only the launcher can open the list', () => {
  const sets = fs.readdirSync(path.join(ROOT, 'Shell', 'Shell'), { recursive: true }).filter((f) => f.endsWith('.swift') && /\bstore\.set\(|AppPermissions\.shared\.set\(/.test(swift(f)));
  assert.deepEqual(sets.sort(), ['AppPermissions.swift', 'PermissionListViewController.swift']);
  assert.match(swift('BridgeDispatcher.swift'), /method == "shell\.permissions", !launcher/);
  const status = /r\["shell\.status"\] = \{[\s\S]*?\n {8}\}/.exec(swift('bridges/ShellBridge.swift'))[0];
  assert.doesNotMatch(status, /AppPermissions/);
  assert.ok(!swift('bridges/PrefsBridge.swift').includes('appPermissions'));
});

test('the strip allows an app only from its own button, for the page still in front, and leaves with the page', () => {
  const callers = Object.entries(shellFiles()).filter(([, s]) => /\bdesk\.allow\(/.test(s)).map(([f]) => f);
  assert.deepEqual(callers, ['PermissionGate.swift']);
  const gate = swift('PermissionGate.swift');
  assert.match(gate, /button: "Allow and reload"\) \{\s*\n\s*guard Grants\.asker\(of: shell\.webView\)\?\.isSame\(as: question\.asker\) == true, desk\.allow\(question\) else \{ return \}\s*\n\s*shell\.reload\(\)/);
  assert.equal((gate.match(/desk\.allow\(/g) || []).length, 1);
  assert.match(gate, /if outcome != \.unasked, inFront\(\) \{ offer\(question\) \}/);
  assert.match(gate, /if let strip, asker\?\.isSame\(as: strip\.question\.asker\) != true \{ strip\.close\(\) \}/);
  assert.match(gate, /if \$0 == false \{ notices\.asked\(question\) \}/);
  assert.match(gate, /if outcome == \.allowed, question\.permission\.system == \.none \{ notices\.asked\(question\) \}/, 'the strip can follow at once on a refusal in the iOS question');
  assert.match(gate, /if home \{ notices\.wentHome\(\) \}/, 'a page can bring the strip back by leaving and returning');
  assert.equal((gate.match(/notices\.wentHome\(\)/g) || []).length, 1);
  assert.match(swift('RefusalStrip.swift'), /titleLineBreakMode = \.byTruncatingTail/, 'a title that may wrap makes the button half the strip');
  assert.match(swift('RefusalStrip.swift'), /self\?\.taps\.down\(\) \}, for: \.touchDown\)[\s\S]{0,220}guard let self, !self\.closing, self\.taps\.up\(\) else \{ return \}/);
  assert.match(swift('AskViewController.swift'), /for button in \[refuse, allow\] \{\s*\n\s*button\.addAction\(UIAction \{ \[weak self\] _ in self\?\.taps\.down\(\) \}, for: \.touchDown\)/);
  assert.match(swift('AskViewController.swift'), /button\.isExclusiveTouch = true/, 'a second finger can clear the early press of the first');
  assert.match(swift('AskViewController.swift'), /guard taps\.up\(\) else \{ return \}/);
  assert.match(swift('ShellViewController.swift'), /shellView\.onPageTouch = \{ PermissionGate\.pageTouched\(\) \}/);
});

test('a page takes no permission by another way: WebKit\'s own capture is refused, and the microphone stops with the page', () => {
  for (const f of ['ShellViewController.swift', 'LogViewController.swift']) {
    assert.match(swift(f), /requestMediaCapturePermissionFor[\s\S]{0,260}?\{ decisionHandler\(\.deny\) \}/, f);
    assert.match(swift(f), /ebView\.uiDelegate = self/, f);
  }
  const v = swift('ShellViewController.swift');
  assert.match(v, /PermissionGate\.pageChanged\(to: Grants\.asker\(of: webView\), home: Self\.isLauncherView\(webView\)\)\s*\n\s*PermissionGate\.stopListening\(\)/);
  assert.match(swift('PermissionGate.swift'), /func stopListening\(\) \{\s*\n\s*PitchEngine\.shared\.cancel\(\)\s*\n\s*SpeechEngine\.shared\.cancel\(\)/);
  assert.match(swift('PermissionListViewController.swift'), /if !toggle\.isOn \{ PermissionGate\.turnedOff\(permission\) \}/);
  assert.match(swift('PermissionGate.swift'), /func turnedOff\(_ permission: SystemPermission\) \{\s*\n\s*stopListening\(\)[\s\S]{0,120}removeData\(ofTypes: \[WKWebsiteDataTypeMemoryCache\]/, 'a refused app is shown images WebKit kept');
  assert.match(v, /noWebSpeech, injectionTime: \.atDocumentStart, forMainFrameOnly: false/);
  assert.match(v, /delete window\.webkitSpeechRecognition/);
  assert.match(v, /static func freeHost\(\) -> UIViewController\? \{\s*\n\s*guard !PermissionGate\.isAsking/, 'an app can open a share sheet over its own question');
  for (const f of ['bridges/PitchBridge.swift', 'bridges/SpeechBridge.swift']) assert.match(swift(f), /requestRecordPermission\(\) else \{ throw BridgeError\("microphone denied"\) \}\s*\n\s*guard cancels == before else/, `${f}: a start in flight outlives its page`);
  assert.equal((v.match(/if !presentPanel\(alert\)/g) || []).length, 3, 'a page can put its own dialog over the question');
  assert.match(v, /page === webView && view\.window != nil && presentedViewController == nil/);
});

test('an app keeps its answers by the copy on the phone; a preview by its own opening; a page straight from the server gets none', () => {
  const g = swift('Grants.swift');
  assert.match(g, /url\.scheme\?\.lowercased\(\) == "yolo"\s*\n\s*\? \.installed\(app: app, mark: AppPermissions\.shared\.mark\(app\)\) : \.nobody/);
  assert.match(g, /var visit = PreviewVisit\(\)/);
  assert.match(g, /pin\.target == target \{\s*\n\s*pinned = pin\.asksAt\s*\n\s*visit = pin\.visit/);
  assert.match(swift('LocalApps.swift'), /AppPermissions\.shared\.synced\(from: "\\\(server\.host \?\? ""\):\\\(Settings\.port\(server\)\)", apps: Self\.apps\(in: manifest\.files\), marks: manifest\.apps\)/);
});

test('the host marks an app anew each time main removes its folder\'s page, whatever the date of that commit', () => {
  const repo = path.join(tmp, 'marks');
  fs.mkdirSync(repo);
  const git = (a, env = {}) => execFileSync('git', ['-c', 'user.email=a@example.com', '-c', 'user.name=a', ...a], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const app = (d, text) => { fs.mkdirSync(path.join(repo, 'apps', d), { recursive: true }); fs.writeFileSync(path.join(repo, 'apps', d, 'index.html'), text); };
  const commit = (date) => { git(['add', '-A']); git(['commit', '-q', '-m', 'x'], date ? { GIT_COMMITTER_DATE: date } : {}); };
  const drop = (date) => { fs.rmSync(path.join(repo, 'apps', 'tip'), { recursive: true }); commit(date); };
  const mark = () => removalMarks(repo).get('tip');
  assert.equal(removalMarks(repo), null, 'no repo');
  git(['init', '-q', '-b', 'main', `--separate-git-dir=${repo}/gitdir`, repo]);
  fs.writeFileSync(path.join(repo, 'gitdir', 'info', 'exclude'), 'gitdir\n');
  app('tip', 'one');
  app('tuner', 'one');
  commit();
  assert.equal(removalMarks(repo).size, 0);
  drop();
  const first = mark();
  assert.match(first, /^[0-9a-f]{16}$/);
  app('tip', 'one');
  commit();
  app('tip', 'two');
  commit();
  assert.equal(mark(), first, 'a new version of the app got another mark');
  drop('2020-01-01T00:00:00Z');
  assert.notEqual(mark(), first);
  assert.equal(removalMarks(repo).size, 1);
});

test('Settings has a row that opens the native list, for a shell that has one', () => {
  assert.match(read('host', 'launcher', 'index.html'), /<div id="permrows" class="rows" hidden><button id="perms" type="button"><span>App permissions<\/span>/);
  const js = read('host', 'launcher', 'launcher.js');
  assert.match(js, /\$\('permrows'\)\.hidden = s\?\.asksPerApp !== true;/);
  assert.match(js, /native\('shell\.permissions'\)/);
  assert.match(swift('bridges/ShellBridge.swift'), /"asksPerApp": true/);
  const list = swift('PermissionListViewController.swift');
  assert.match(list, /static let title = "App permissions"/);
  assert.match(list, /\$0\.system == \.refused/);
  assert.doesNotMatch(list, /isEnabled/, 'an answer cannot be changed while iOS has the permission off');
  assert.match(read('docs', 'BRIDGES.md'), /\| `shell\.permissions` \|/);
});
