import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const at = (...p) => path.join(ROOT, 'Shell', 'Shell', ...p);
const swift = (...p) => fs.readFileSync(at(...p), 'utf8');
const skip = spawnSync('swiftc', ['--version'], { encoding: 'utf8' }).status !== 0 && 'no swiftc on this machine';

const UIKIT = `@_exported import CoreGraphics
import Foundation

@MainActor public final class UIView { public var bounds = CGRect.zero }
@MainActor open class UIViewController {
    public init() {}
    public let view: UIView! = UIView()
    public var presentedViewController: UIViewController?
    public var popoverPresentationController: UIPopoverPresentationController?
    open func present(_ vc: UIViewController, animated: Bool) { presentedViewController = vc }
}
@MainActor public final class UIPopoverPresentationController {
    public var sourceView: UIView?
    public var sourceRect = CGRect.zero
    public var permittedArrowDirections: [Int] = []
}
public enum UIActivity { public struct ActivityType { public let rawValue: String } }
@MainActor public final class UIActivityViewController: UIViewController {
    public let items: [Any]
    public var completionWithItemsHandler: ((UIActivity.ActivityType?, Bool, [Any]?, Error?) -> Void)?
    public init(activityItems: [Any], applicationActivities: [Any]?) { items = activityItems }
}
`;

const STUBS = `import Foundation
import UIKit
import UniformTypeIdentifiers

typealias BridgeHandler = @MainActor ([String: Any]) async throws -> Any?
typealias Registry = [String: BridgeHandler]
enum SystemPermission {}
protocol Bridge { func register(_ r: inout Registry) }
struct BridgeError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
enum Grants { static let callerKey = "__yolo_app" }
struct FileItem { let url: URL; let type: UTType }

enum Fault {
    private static let env = ProcessInfo.processInfo.environment
    private static let kind = env["FAULT"] ?? ""
    private static let at = Int(env["AT"] ?? "") ?? 0
    static let flushesAtOnce = env["FLUSH"] == "now"
    nonisolated(unsafe) static var armed = false
    nonisolated(unsafe) static var kills = 0
    nonisolated(unsafe) static var fails = 0

    static func kill() {
        guard armed else { return }
        kills += 1
        if kind == "kill", kills == at { _exit(9) }
    }

    static func step<T>(_ body: () throws -> T) throws -> T {
        kill()
        if armed { fails += 1 }
        if armed, (kind == "fail" && fails == at) || (kind == "full" && fails >= at) { throw BridgeError("no space") }
        let made = try body()
        kill()
        return made
    }
}
final class Files: FileManager {
    override func createDirectory(at url: URL, withIntermediateDirectories between: Bool, attributes: [FileAttributeKey: Any]? = nil) throws {
        try Fault.step { try super.createDirectory(at: url, withIntermediateDirectories: between, attributes: attributes) }
    }
    override func copyItem(at from: URL, to: URL) throws { try Fault.step { try super.copyItem(at: from, to: to) } }
    override func moveItem(at from: URL, to: URL) throws { try Fault.step { try super.moveItem(at: from, to: to) } }
    override func removeItem(at url: URL) throws { try Fault.step { try super.removeItem(at: url) } }
}
func renamex_np(_ from: UnsafePointer<CChar>, _ to: UnsafePointer<CChar>, _ flags: UInt32) -> Int32 {
    (try? Fault.step { Darwin.renamex_np(from, to, flags) }) ?? -1
}

extension Data {
    func write(to url: URL, options: Data.WritingOptions = []) throws {
        try Fault.step { try put(url, options) }
    }

    fileprivate func put(_ url: URL, _ options: Data.WritingOptions) throws {
        let atomic = options.contains(.atomic)
        let path = atomic ? url.path + ".beside" : url.path
        guard let file = fopen(path, "w") else { throw BridgeError("fopen: \\(errno)") }
        withUnsafeBytes { _ = fwrite($0.baseAddress, 1, count, file) }
        fclose(file)
        guard !atomic || rename(path, url.path) == 0 else { throw BridgeError("rename: \\(errno)") }
    }
}

final class Sheets: UIViewController {
    var shared: [String] = []
    override func present(_ vc: UIViewController, animated: Bool) {
        super.present(vc, animated: animated)
        guard let sheet = vc as? UIActivityViewController, let item = sheet.items.first as? FileItem else { return }
        shared.append((try? String(contentsOf: item.url, encoding: .utf8)) ?? "unreadable")
        sheet.completionWithItemsHandler?(nil, true, nil, nil)
        presentedViewController = nil
    }
}
@MainActor enum ShellViewController {
    static let sheets = Sheets()
    static func freeHost() -> UIViewController? { sheets }
}

final class Memory: UserDefaults {
    var held: [String: Any] = [:] { didSet { if Fault.flushesAtOnce { flush() } } }
    private var disk: URL?
    func load(_ file: URL) {
        held = ((try? Data(contentsOf: file)).flatMap { try? JSONSerialization.jsonObject(with: $0) }) as? [String: Any] ?? [:]
        disk = file
    }
    func flush() {
        guard let disk else { return }
        try! JSONSerialization.data(withJSONObject: held).put(disk, .atomic)
    }
    override func string(forKey key: String) -> String? { held[key] as? String }
    override func set(_ value: Any?, forKey key: String) { Fault.kill(); held[key] = value }
    override func removeObject(forKey key: String) { Fault.kill(); held[key] = nil }
    override func dictionaryRepresentation() -> [String: Any] { held }
    override func synchronize() -> Bool { Fault.kill(); flush(); return true }
}
`;

const MAIN = `import Foundation

let fm = FileManager.default
let home = CommandLine.arguments[1]
let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
func short(_ path: String) -> String { path.hasPrefix("/private/") ? String(path.dropFirst(8)) : path }
guard short(support.path).hasPrefix(short(home) + "/") else {
    FileHandle.standardError.write(Data("would write to \\(support.path)".utf8))
    exit(3)
}

if CommandLine.arguments.count == 3 {
    PreviewData.existing()?.finishMoves()
    print(PreviewData.existing()?.isEmpty ?? true)
    exit(0)
}
try fm.createDirectory(at: support, withIntermediateDirectories: true)

func say(_ step: String, _ parts: Any?...) {
    print(step + ": " + parts.map { $0.map { "\\($0)" } ?? "nil" }.joined(separator: " | ").replacingOccurrences(of: "\\n", with: "~"))
}

@MainActor
struct Phone {
    let memory = Memory()
    let calls: Registry
    let data: PreviewData

    init(fresh: Bool = true) throws {
        for name in ["store", "previews"] where fresh { try? fm.removeItem(at: support.appendingPathComponent(name)) }
        data = PreviewData(support: support, defaults: memory)
        var r: Registry = [:]
        StoreBridge().register(&r)
        PrefsBridge(defaults: memory).register(&r)
        calls = r
    }

    func call(_ method: String, _ app: String, _ copy: PreviewCopy? = nil, _ params: [String: Any] = [:]) async -> Any? {
        var p = params
        p[Grants.callerKey] = app
        if let copy { p[PreviewCopy.key] = copy }
        do { return try await calls[method]!(p) } catch { return "error " + error.localizedDescription }
    }

    func write(_ name: String, _ text: String?, _ copy: PreviewCopy? = nil, by app: String? = nil) async -> Any? {
        let reply = await call("store.write", app ?? String(name.split(separator: "/")[0]), copy, ["name": name, "text": text ?? NSNull()])
        return (reply as? [String: Any]).map { "\\($0["bytes"] ?? "")" } ?? reply
    }

    func append(_ name: String, _ text: String, _ copy: PreviewCopy? = nil) async {
        _ = await call("store.append", String(name.split(separator: "/")[0]), copy, ["name": name, "text": text])
    }

    func read(_ name: String, _ copy: PreviewCopy? = nil, by app: String? = nil) async -> Any? {
        let reply = await call("store.read", app ?? String(name.split(separator: "/")[0]), copy, ["name": name])
        guard let reply = reply as? [String: Any] else { return reply }
        return reply["text"] as? String
    }

    func list(_ app: String, _ copy: PreviewCopy? = nil) async -> Any? {
        let reply = await call("store.list", app, copy)
        return (reply as? [[String: Any]])?.map { "\\($0["name"] ?? "")" }.joined(separator: ",") ?? reply
    }

    func get(_ app: String, _ key: String, _ copy: PreviewCopy? = nil) async -> Any? {
        let reply = await call("prefs.get", app, copy, ["key": key])
        guard let reply = reply as? [String: Any] else { return reply }
        return reply["value"] as? String
    }

    func set(_ app: String, _ key: String, _ value: String?, _ copy: PreviewCopy? = nil) async -> Any? {
        let reply = await call("prefs.set", app, copy, ["key": key, "value": value ?? NSNull()])
        return (reply as? [String: Any]).map { "\\($0["ok"] ?? "")" } ?? reply
    }

    func habits() async {
        await append("habits/log.jsonl", "june\\n")
        _ = await write("habits/old/may.jsonl", "may")
        _ = await set("habits", "theme", "dark")
        _ = await write("other/log.jsonl", "other")
        _ = await set("other", "theme", "light")
    }

    func open(_ build: String, _ app: String, _ version: String?, onPhone: Bool) throws -> PreviewCopy {
        try data.open(build: build, app: app, version: version, onPhone: onPhone)
    }

    func settle(_ ends: [String: PreviewData.End]?, arriving: Set<String> = [], onPhone: Set<String> = []) -> String {
        do {
            try data.settle(ends, arriving: arriving, onPhone: onPhone)
            return "ok"
        } catch { return "error " + error.localizedDescription }
    }

    var left: [String] {
        let root = support.appendingPathComponent("previews")
        return ((try? fm.subpathsOfDirectory(atPath: root.path)) ?? []).filter { $0.split(separator: "/").count <= 2 }.sorted()
    }
}

func locked(_ dir: URL, _ body: () async throws -> Void) async rethrows {
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    chmod(dir.path, 0o500)
    defer { chmod(dir.path, 0o755) }
    try await body()
}

let previews = support.appendingPathComponent("previews")

@MainActor func interrupted(_ scene: String, _ steps: [Substring]) async throws {
    let p = try Phone(fresh: steps.first == "before")
    p.memory.load(URL(fileURLWithPath: home).appendingPathComponent("defaults.json"))
    let onPhone: Set<String> = ["present", "found", "renewed"].contains(scene) ? ["tips"] : []
    func fill(_ text: String, _ copy: PreviewCopy?) async {
        for name in ["tips/log", "tips/deep/er"] { _ = await p.write(name, text, copy) }
        for key in ["a", "b"] { _ = await p.set("tips", key, text, copy) }
    }
    func act() -> String {
        guard scene == "renewed" else { return p.settle(["b-1": .merged], arriving: ["tips"], onPhone: onPhone) }
        return (try? p.open("b-1", "tips", "v2", onPhone: true)) == nil ? "error" : "ok"
    }
    for step in steps {
        switch step {
        case "before":
            let old = ["leftovers", "found"].contains(scene)
            if old || scene == "renewed" { await fill("old", nil) }
            let copy = try p.open("b-1", "tips", "v1", onPhone: scene == "renewed")
            await fill("preview", copy)
            if old { _ = await p.write("tips/deep/er", nil, copy); _ = await p.set("tips", "b", nil, copy) }
            p.memory.flush()
        case "strike":
            Fault.armed = true
            say("struck", act())
            Fault.armed = false
            say("kills", Fault.kills)
            say("fails", Fault.fails)
        case "act": say("acted", act())
        case "launch": p.data.finishMoves()
        case "save":
            _ = await p.write("tips/mine", "mine")
            _ = await p.set("tips", "a", "mine")
        case "look":
            say("app", await p.read("tips/log"), await p.read("tips/deep/er"), await p.read("tips/mine"), await p.get("tips", "a"), await p.get("tips", "b"), await p.list("tips"))
            say("left", p.left)
        case "copy":
            let dir = previews.appendingPathComponent("b-1/tips")
            func text(_ name: String) -> String { (try? String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8)) ?? "none" }
            say("copy", fm.fileExists(atPath: dir.appendingPathComponent("info.json").path), text("store/tips/log"), text("store/tips/deep/er"), text("prefs.json").contains("preview"), text("prefs.json").contains("old"))
        default: say("unknown", step)
        }
    }
}
if CommandLine.arguments.count > 3 {
    try await interrupted(CommandLine.arguments[2], CommandLine.arguments[3].split(separator: ","))
    exit(0)
}

do {
    let p = try Phone()
    await p.habits()
    let c = try p.open("b-1", "habits", "v1", onPhone: true)
    say("copied", await p.read("habits/log.jsonl", c), await p.read("habits/old/may.jsonl", c), await p.get("habits", "theme", c), await p.list("habits", c))
    await p.append("habits/log.jsonl", "test\\n", c)
    _ = await p.write("habits/old/may.jsonl", nil, c)
    _ = await p.write("habits/new.json", "{}", c)
    _ = await p.set("habits", "theme", "pink", c)
    _ = await p.set("habits", "extra", "1", c)
    say("preview has", await p.read("habits/log.jsonl", c), await p.list("habits", c), await p.get("habits", "theme", c), await p.get("habits", "extra", c))
    say("app has", await p.read("habits/log.jsonl"), await p.list("habits"), await p.get("habits", "theme"), await p.get("habits", "extra"))
    _ = await p.set("habits", "theme", nil, c)
    say("removed in preview", await p.get("habits", "theme", c), await p.get("habits", "theme"))
    await p.append("habits/log.jsonl", "real\\n")
    say("side by side", await p.read("habits/log.jsonl", c), await p.read("habits/log.jsonl"))
    _ = await p.call("store.share", "habits", c, ["name": "habits/log.jsonl"])
    _ = await p.call("store.share", "habits", nil, ["name": "habits/log.jsonl"])
    say("shared", ShellViewController.sheets.shared)
    say("share gone", await p.call("store.share", "habits", c, ["name": "habits/old/may.jsonl"]))
    let again = try p.open("b-1", "habits", "v1", onPhone: true)
    say("second visit", await p.read("habits/log.jsonl", again), await p.get("habits", "extra", again))
    let running = try p.open("b-1", "habits", nil, onPhone: true)
    say("while it runs", await p.read("habits/log.jsonl", running))
    let next = try p.open("b-1", "habits", "v2", onPhone: true)
    say("next version", await p.read("habits/log.jsonl", next), await p.read("habits/old/may.jsonl", next), await p.get("habits", "theme", next), await p.get("habits", "extra", next))
    say("just filled", c.justFilled, again.justFilled, running.justFilled, next.justFilled)
    let bare = try p.open("b-1", "empty", "v1", onPhone: true)
    let brandNew = try p.open("b-4", "tips", "v1", onPhone: false)
    _ = await p.write("tips/log.jsonl", "first", brandNew)
    let newAgain = try p.open("b-4", "tips", "v2", onPhone: false)
    say("nothing to fill", bare.justFilled, brandNew.justFilled, newAgain.justFilled)
    say("no leftovers", p.left.filter { $0.hasSuffix("habits") || !$0.contains("/") })
}
do {
    let p = try Phone()
    await p.habits()
    let first = try p.open("b-1", "habits", nil, onPhone: true)
    await p.append("habits/log.jsonl", "half done\\n", first)
    let ready = try p.open("b-1", "habits", "v1", onPhone: true)
    say("ready after unfinished", await p.read("habits/log.jsonl", ready))
}
do {
    let p = try Phone()
    await p.habits()
    let one = try p.open("b-1", "habits", "v1", onPhone: true)
    let two = try p.open("b-2", "habits", "v1", onPhone: true)
    let other = try p.open("b-1", "other", "v1", onPhone: true)
    _ = await p.write("habits/log.jsonl", "one", one)
    say("two builds", await p.read("habits/log.jsonl", two), await p.read("habits/log.jsonl"), await p.list("habits", two))
    for name in ["other/log.jsonl", "../other/store/other/log.jsonl", "habits/../other/log.jsonl", "../../b-2/habits/store/habits/log.jsonl", "/etc/hosts", "previews/b-2/x"] {
        say("reach", name, await p.read(name, one, by: "habits"))
        say("reach write", name, await p.write(name, "x", one, by: "habits"))
    }
    say("untouched", await p.read("other/log.jsonl", other), await p.read("other/log.jsonl"))
}
do {
    let p = try Phone()
    for app in ["previews", "store", "info", "prefs", "making"] {
        _ = await p.write("\\(app)/a.json", "real")
        _ = await p.set(app, "k", "real")
        let c = try p.open("b-1", app, "v1", onPhone: true)
        _ = await p.write("\\(app)/a.json", "test", c)
        _ = await p.set(app, "k", "test", c)
        say("odd name", app, await p.read("\\(app)/a.json"), await p.get(app, "k"), await p.read("\\(app)/a.json", c), await p.get(app, "k", c))
    }
    let c = try p.open("making-a-cake-be86", "cake", "v1", onPhone: false)
    _ = await p.write("cake/a.json", "kept", c)
    _ = try p.open("b-3", "cake", "v1", onPhone: true)
    say("build named like a temp folder", await p.read("cake/a.json", c))
}
do {
    let p = try Phone()
    await p.habits()
    try await locked(previews) {
        do { _ = try p.open("b-1", "habits", "v1", onPhone: true); say("no copy", "opened") } catch { say("no copy", (error as? BridgeError)?.message.hasPrefix("preview: ")) }
    }
    say("no copy, app has", await p.read("habits/log.jsonl"), await p.get("habits", "theme"), p.left)
    let c = try p.open("b-1", "habits", "v1", onPhone: true)
    await p.append("habits/log.jsonl", "test\\n", c)
    await locked(previews) {
        do { _ = try p.open("b-1", "habits", "v2", onPhone: true); say("no fresh copy", "opened") } catch { say("no fresh copy", (error as? BridgeError)?.message.hasPrefix("preview: ")) }
    }
    say("no fresh copy, old one", await p.read("habits/log.jsonl", c), await p.read("habits/log.jsonl"))
    try Data("{".utf8).write(to: c.dir.appendingPathComponent("info.json"))
    do { _ = try p.open("b-1", "habits", "v1", onPhone: true); say("damaged", "opened") } catch { say("damaged", "refused") }
}
do {
    let p = try Phone()
    await p.habits()
    let kept = try p.open("b-1", "habits", "v1", onPhone: true)
    let gone = try p.open("b-2", "habits", "v1", onPhone: true)
    let merged = try p.open("b-3", "habits", "v1", onPhone: true)
    for c in [kept, gone, merged] { await p.append("habits/log.jsonl", "test\\n", c); _ = await p.set("habits", "theme", "pink", c) }
    say("no answer", p.settle(nil, arriving: ["habits"], onPhone: ["habits"]), p.left.count)
    say("empty answer", p.settle([:], arriving: ["habits"], onPhone: ["habits"]), p.left.count)
    say("ended", p.settle(["b-2": .dropped, "b-3": .merged, "b-9": .dropped], arriving: ["habits"], onPhone: ["habits"]), p.left)
    say("after both", await p.read("habits/log.jsonl"), await p.read("habits/old/may.jsonl"), await p.get("habits", "theme"), await p.read("other/log.jsonl"))
    say("open one kept", await p.read("habits/log.jsonl", kept))
    say("late calls", await p.write("habits/log.jsonl", "late", gone), await p.set("habits", "theme", "late", merged), await p.read("habits/log.jsonl", gone), await p.list("habits", gone), await p.get("habits", "theme", merged))
    say("late calls left", p.left, await p.read("habits/log.jsonl"), await p.get("habits", "theme"))
}
do {
    let p = try Phone()
    let c = try p.open("b-1", "tips", "v1", onPhone: false)
    _ = await p.write("tips/log.jsonl", "first", c)
    _ = await p.set("tips", "rate", "20", c)
    let next = try p.open("b-1", "tips", "v2", onPhone: false)
    say("new app, next version", await p.read("tips/log.jsonl", next), await p.get("tips", "rate", next), await p.read("tips/log.jsonl"), await p.get("tips", "rate"))
    say("new app, no answer", p.settle(nil, arriving: ["tips"]).hasPrefix("error"), p.settle(nil), p.left.count)
    say("new app, still merging", p.settle(["b-1": .merging], arriving: ["tips"]).hasPrefix("error"), p.settle(["b-1": .merging]), p.left.count)
    say("new app, merged", p.settle(["b-1": .merged], arriving: ["tips"]), await p.read("tips/log.jsonl"), await p.get("tips", "rate"), p.left)
    say("new app, cut off and again", p.settle(["b-1": .merged], arriving: ["tips"]), await p.read("tips/log.jsonl"), await p.get("tips", "rate"))
    _ = await p.write("tips/log.jsonl", "used")
    _ = await p.set("tips", "rate", "25")
    say("new app, later syncs", p.settle(["b-1": .merged], arriving: ["tips"], onPhone: ["tips"]), await p.read("tips/log.jsonl"), await p.get("tips", "rate"))
}
do {
    let p = try Phone()
    let c = try p.open("b-1", "tips", "v1", onPhone: false)
    _ = await p.write("tips/log.jsonl", "first", c)
    _ = await p.set("tips", "rate", "20", c)
    let store = support.appendingPathComponent("store")
    await locked(store) { say("move fails", p.settle(["b-1": .merged], arriving: ["tips"]).hasPrefix("error"), await p.get("tips", "rate"), p.left.count) }
    say("move again", p.settle(["b-1": .merged], arriving: ["tips"]), await p.read("tips/log.jsonl"), await p.get("tips", "rate"), p.left)
}
for (name, spoil) in [("info.json", "damaged"), ("prefs.json", "damaged"), ("prefs.json", "missing"), ("info.json", "locked"), ("prefs.json", "locked")] {
    let p = try Phone()
    let c = try p.open("b-1", "tips", "v1", onPhone: false)
    _ = await p.write("tips/log.jsonl", "first", c)
    let file = c.dir.appendingPathComponent(name)
    switch spoil {
    case "damaged": try Data("{".utf8).write(to: file)
    case "missing": try fm.removeItem(at: file)
    default: chmod(file.path, 0)
    }
    say("unreadable new app", name, spoil, p.settle(["b-1": .merged], arriving: ["tips"]), p.settle(["b-1": .merged], arriving: ["tips"]), p.left.count)
    if name == "info.json" { say("unreadable, no answer", spoil, p.settle(nil, arriving: ["tips"]), p.left.count) }
}
do {
    let p = try Phone()
    let c = try p.open("b-1", "tips", "v1", onPhone: false)
    _ = await p.write("tips/log.jsonl", "first", c)
    say("new app, dropped", p.settle(["b-1": .dropped]), await p.read("tips/log.jsonl"), await p.list("tips"), p.left)
}
do {
    let p = try Phone()
    _ = await p.write("tips/old.json", "leftover")
    _ = await p.set("tips", "old", "leftover")
    let c = try p.open("b-1", "tips", "v1", onPhone: false)
    say("leftovers copied", await p.read("tips/old.json", c), await p.get("tips", "old", c))
    _ = await p.write("tips/old.json", nil, c)
    _ = await p.set("tips", "old", nil, c)
    _ = await p.write("tips/log.jsonl", "first", c)
    say("leftovers replaced", p.settle(["b-1": .merged], arriving: ["tips"]), await p.list("tips"), await p.get("tips", "old"))
}
do {
    let p = try Phone()
    let c = try p.open("b-1", "tips", "v1", onPhone: false)
    _ = await p.write("tips/log.jsonl", "preview", c)
    say("other build brought it", p.settle(["b-2": .merged], arriving: ["tips"]), p.left.count)
    say("nothing saved yet", p.settle(["b-1": .merged], arriving: ["tips"], onPhone: ["tips"]), await p.read("tips/log.jsonl"))
}
do {
    let p = try Phone()
    let c = try p.open("b-1", "tips", "v1", onPhone: false)
    _ = await p.write("tips/log.jsonl", "preview", c)
    _ = await p.set("tips", "rate", "15")
    say("app was used first", p.settle(["b-1": .merged], arriving: ["tips"], onPhone: ["tips"]), await p.read("tips/log.jsonl"), await p.get("tips", "rate"), p.left)
}
do {
    let p = try Phone()
    for build in ["b-1", "b-2"] {
        let c = try p.open(build, "tips", "v1", onPhone: false)
        _ = await p.write("tips/log.jsonl", build, c)
        _ = await p.set("tips", "from", build, c)
    }
    let ended = p.settle(["b-1": .merged, "b-2": .merged], arriving: ["tips"])
    let file = await p.read("tips/log.jsonl") as? String, pref = await p.get("tips", "from") as? String
    say("two new builds of one app", ended, file == pref, file.map { ["b-1", "b-2"].contains($0) }, p.left)
}
do {
    let p = try Phone()
    for build in ["b-1", "b-2"] { _ = await p.write("tips/log.jsonl", build, try p.open(build, "tips", "v1", onPhone: false)) }
    _ = p.settle(["b-1": .merged], arriving: ["tips"])
    _ = await p.write("tips/log.jsonl", "used for weeks")
    say("old copy after the app left", p.settle(["b-1": .merged, "b-2": .merged], arriving: ["tips"]), await p.read("tips/log.jsonl"), p.left)
}
do {
    let p = try Phone()
    _ = await p.write("tips/old.json", "leftover")
    _ = await p.write("tips/log.jsonl", "preview", try p.open("b-1", "tips", "v1", onPhone: false))
    _ = await p.write("tips/old.json", "leftovex")
    say("leftovers changed since", p.settle(["b-1": .merged], arriving: ["tips"]), await p.read("tips/old.json"), await p.read("tips/log.jsonl"), p.left)
}
do {
    let p = try Phone()
    _ = await p.write("tips/log.jsonl", "preview", try p.open("b-1", "tips", "v1", onPhone: false))
    _ = await p.write("tips", "the one file", by: "tips")
    say("one file named like the app", p.settle(["b-1": .merged], arriving: ["tips"], onPhone: ["tips"]), await p.read("tips", by: "tips"), p.left)
    say("one file is said", try p.open("b-2", "tips", "v1", onPhone: true).justFilled)
}
do {
    let p = try Phone()
    _ = await p.write("tips/log.jsonl", "preview", try p.open("b-1", "tips", "v1", onPhone: false))
    _ = await p.write("tips/old/may.json", "x")
    _ = await p.write("tips/old/may.json", nil)
    say("empty folder is not said", try p.open("b-2", "tips", "v1", onPhone: true).justFilled)
    say("only an empty folder", p.settle(["b-1": .merged], arriving: ["tips"], onPhone: ["tips"]), await p.list("tips"), p.left)
}
do {
    let p = try Phone()
    await p.habits()
    let c = try p.open("b-1", "habits", "v1", onPhone: true)
    _ = await p.write("habits/log.jsonl", "test", c)
    say("app removed since", p.settle(["b-1": .merged], arriving: ["habits"]), await p.read("habits/log.jsonl"), p.left)
}
do {
    let p = try Phone()
    await p.habits()
    try fm.createDirectory(at: previews.appendingPathComponent(".making-1/store"), withIntermediateDirectories: true)
    _ = try p.open("b-1", "habits", "v1", onPhone: true)
    say("cut off while copying", p.left)
}
for mode: mode_t in [0, 0o400] {
    let p = try Phone()
    _ = await p.write("tips/log.jsonl", "preview", try p.open("b-1", "tips", "v1", onPhone: false))
    _ = await p.write("tips/old/may.json", "real")
    let folder = support.appendingPathComponent("store/tips/old").path
    chmod(folder, mode)
    let ended = p.settle(["b-1": .merged], arriving: ["tips"], onPhone: ["tips"])
    chmod(folder, 0o755)
    say("folder that cannot be listed", ended, await p.read("tips/old/may.json"), await p.read("tips/log.jsonl"), p.left.count)
}
do {
    let p = try Phone()
    await p.habits()
    let c = try p.open("b-1", "habits", "v1", onPhone: true)
    _ = await p.set("habits", "theme", "pink", c)
    try fm.moveItem(at: c.dir.appendingPathComponent("info.json"), to: c.dir.appendingPathComponent("moving.json"))
    p.data.finishMoves()
    say("installed app's copy marked as moving", await p.get("habits", "theme"), await p.read("habits/log.jsonl"), p.left.count, p.settle(["b-1": .merged], arriving: ["habits"], onPhone: ["habits"]), await p.get("habits", "theme"), p.left)
}
do {
    let p = try Phone()
    let c = try p.open("b-1", "tips", "v1", onPhone: false)
    try Data("{".utf8).write(to: c.dir.appendingPathComponent("prefs.json"))
    _ = await p.write("tips/log.jsonl", "real")
    say("unreadable copy of an app that was used", p.settle(["b-1": .merged], arriving: ["tips"], onPhone: ["tips"]), await p.read("tips/log.jsonl"), p.left)
}
say("ends", PreviewData.ends([["id": "a", "state": "merged"], ["id": "b", "state": "dropped"], ["id": "c", "state": "pending", "merging": true], ["id": "d", "state": "pending"],
                              ["id": "e", "state": "failed"], ["id": "f"], ["state": "dropped"], ["id": 7, "state": "dropped"], ["id": "g", "state": "merged", "merging": true]])
    .sorted { $0.key < $1.key }.map { "\\($0.key)=\\($0.value)" })
`;

let tmp;
let bin;
let said = {};
before(() => {
  if (skip) return;
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-preview-data-')));
  const file = (name, text) => { const f = path.join(tmp, name); fs.writeFileSync(f, text); return f; };
  const swiftc = (...args) => {
    const r = spawnSync('swiftc', ['-swift-version', '5', '-suppress-warnings', '-module-cache-path', path.join(tmp, 'cache'), ...args], { cwd: tmp, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  swiftc('-parse-as-library', '-emit-module', '-emit-library', '-static', '-module-name', 'UIKit', file('uikit.swift', UIKIT), '-o', path.join(tmp, 'libUIKit.a'));
  bin = path.join(tmp, 'check');
  const data = swift('PreviewData.swift');
  assert.equal(data.split('private let fm = FileManager.default').length, 2);
  swiftc('-I', tmp, '-L', tmp, '-lUIKit', file('PreviewData.swift', data.replace('private let fm = FileManager.default', 'private let fm = Files()')), at('bridges', 'StoreBridge.swift'), at('bridges', 'PrefsBridge.swift'), file('stubs.swift', STUBS), file('main.swift', MAIN), '-o', bin);
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  const ran = spawnSync(bin, [home], { encoding: 'utf8', timeout: 30000, env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home } });
  assert.equal(ran.status, 0, ran.stderr);
  said = Object.groupBy(ran.stdout.trimEnd().split('\n'), (l) => l.slice(0, l.indexOf(': ')));
  for (const k of Object.keys(said)) said[k] = said[k].map((l) => l.slice(k.length + 2).replaceAll('~', '\n'));
});
after(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

const is = (step, want) => assert.deepEqual(said[step], [want], step);

test('a preview starts from what the app has saved, and nothing it does reaches the app', { skip }, () => {
  is('copied', 'june\n | may | dark | habits/log.jsonl,habits/old/may.jsonl');
  is('preview has', 'june\ntest\n | habits/log.jsonl,habits/new.json | pink | 1');
  is('app has', 'june\n | habits/log.jsonl,habits/old/may.jsonl | dark | nil');
  is('removed in preview', 'nil | dark');
});

test('the app opened next to its own preview uses its own data', { skip }, () => {
  is('side by side', 'june\ntest\n | june\nreal\n');
});

test('store.share sends the file of the page that asked', { skip }, () => {
  is('shared', '["june\\ntest\\n", "june\\nreal\\n"]');
  is('share gone', 'error store: no file');
});

test('a second visit finds the copy as it was left; the next version starts from the app\'s data as it is now', { skip }, () => {
  is('second visit', 'june\ntest\n | 1');
  is('while it runs', 'june\ntest\n');
  is('next version', 'june\nreal\n | may | dark | nil');
  is('ready after unfinished', 'june\n');
  is('no leftovers', '["b-1", "b-1/habits", "b-4"]');
});

test('the owner is told when a copy is made of something the app has saved, and not again for that version', { skip }, () => {
  is('just filled', 'true | false | false | true');
  is('nothing to fill', 'false | false | false');
  assert.match(swift('Grants.swift'), /if copy\.justFilled \{ ShellViewController\.shared\?\.sayItIsACopy\(target\) \}\s*\n\s*return copy/);
  const shell = swift('ShellViewController.swift');
  assert.match(shell, /func sayItIsACopy\(_ target: PreviewTarget\) \{\s*\n\s*guard preview == target else \{ return \}/);
  assert.match(shell, /if preview != target \{ closeNote\(\) \}\s*\n\s*preview = target/, 'the message stays over the next page');
  const note = swift('PreviewNote.swift');
  assert.match(note, /static let text = "This is a copy of your data"/);
  assert.match(note, /isUserInteractionEnabled = false/, 'the message takes the taps meant for the app');
  assert.match(note, /if shell\.presentedViewController == nil, !PermissionGate\.isOffering \{ left -= 1 \}/, 'the message leaves while a question or the refusal strip covers it');
  assert.match(swift('PermissionGate.swift'), /static var isOffering: Bool \{ strip != nil \}/);
});

test('two builds of one app have a copy each, and no name reaches another app or another copy', { skip }, () => {
  is('two builds', 'june\n | june\n | habits/log.jsonl,habits/old/may.jsonl');
  assert.equal(said.reach.length, 6);
  for (const line of [...said.reach, ...said['reach write']]) assert.match(line, / \| error (bad name|not this app's store)$/);
  is('untouched', 'other | other');
});

test('an app or a build with the name of a folder the copies use is like any other', { skip }, () => {
  assert.deepEqual(said['odd name'], ['previews', 'store', 'info', 'prefs', 'making'].map((a) => `${a} | real | real | test | test`));
  is('build named like a temp folder', 'kept');
});

test('a preview that cannot get its copy fails, and the app\'s data and an older copy stay as they were', { skip }, () => {
  is('no copy', 'true');
  is('no copy, app has', 'june\n | dark | []');
  is('no fresh copy', 'true');
  is('no fresh copy, old one', 'june\ntest\n | june\n');
  is('damaged', 'refused');
});

test('Drop and Merge delete their own copy and nothing else', { skip }, () => {
  is('ended', 'ok | ["b-1", "b-1/habits"]');
  is('after both', 'june\n | may | dark | other');
  is('open one kept', 'june\ntest\n');
});

test('no copy is deleted while the Mac does not answer, or when it names no end', { skip }, () => {
  is('no answer', 'ok | 6');
  is('empty answer', 'ok | 6');
  is('ends', '["a=merged", "b=dropped", "c=merging", "g=merged"]');
});

test('a preview left open after its change ended saves nowhere', { skip }, () => {
  const over = 'error preview: this change is merged or dropped';
  is('late calls', Array(5).fill(over).join(' | '));
  is('late calls left', '["b-1", "b-1/habits"] | june\n | dark');
});

test('a new app keeps what its preview has from version to version, and Merge moves it into place once', { skip }, () => {
  is('new app, next version', 'first | 20 | nil | nil');
  is('new app, merged', 'ok | first | 20 | []');
  is('new app, cut off and again', 'ok | first | 20');
  is('new app, later syncs', 'ok | used | 25');
});

test('a new app does not arrive before its data', { skip }, () => {
  is('new app, no answer', 'true | ok | 2');
  is('new app, still merging', 'true | ok | 2');
});

test('a move that fails changes nothing, and the next sync makes it', { skip }, () => {
  is('move fails', 'true | nil | 2');
  is('move again', 'ok | first | 20 | []');
});

const exec = promisify(execFile);
let homes = 0;
async function phone(steps, { from = null, scene, fault = '', at: n = 0, flush = '' }) {
  const home = path.join(tmp, `phone-${homes++}`);
  if (from) fs.cpSync(from, home, { recursive: true });
  else fs.mkdirSync(home);
  let status = 0;
  const { stdout } = await exec(bin, [home, scene, steps], { timeout: 30000, env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home, FAULT: fault, AT: String(n), FLUSH: flush } })
    .catch((e) => { status = e.code; return e; });
  return { home, status, said: Object.fromEntries(stdout.trimEnd().split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf(': ')), l.slice(l.indexOf(': ') + 2)])) };
}
async function every(count, one) {
  assert.ok(count > 0);
  const turns = Array.from({ length: count }, (_, i) => i + 1);
  const seen = [];
  await Promise.all(Array.from({ length: 6 }, async () => { while (turns.length) { const n = turns.shift(); seen[n - 1] = await one(n); } }));
  return seen;
}
const app = (r) => `${r.said.app} ${r.said.left}`;

for (const scene of ['arrives', 'present', 'leftovers', 'found']) {
  test(`a move that is stopped or fails at any point ends as if nothing had happened: ${scene}`, { skip }, async () => {
    const { home: from } = await phone('before', { scene });
    const clean = await phone('strike,look', { scene, from });
    assert.equal(app(clean), ['leftovers', 'found'].includes(scene) ? 'preview | nil | nil | preview | nil | tips/log []' : 'preview | preview | nil | preview | preview | tips/deep/er,tips/log []');
    for (const flush of ['now', 'late']) {
      await every(Number(clean.said.kills), async (n) => {
        const killed = await phone('strike', { scene, from, fault: 'kill', at: n, flush });
        assert.equal(killed.status, 9, `${n}`);
        assert.equal(app(await phone('launch,act,look', { scene, from: killed.home, flush })), app(clean), `stopped at ${n}, ${flush}`);
      });
    }
    for (const fault of ['fail', 'full']) {
      await every(Number(clean.said.fails), async (n) => {
        assert.equal(app(await phone('strike,act,look', { scene, from, fault, at: n })), app(clean), `${fault} at ${n}`);
      });
    }
  });
}

const SAVED_BETWEEN = {
  present: ['nil | nil | mine | mine | nil | tips/mine []', 'preview | preview | mine | mine | preview | tips/deep/er,tips/log,tips/mine []'],
  found: ['old | old | mine | mine | old | tips/deep/er,tips/log,tips/mine []', 'preview | nil | mine | mine | nil | tips/log,tips/mine []'],
};
for (const scene of Object.keys(SAVED_BETWEEN)) test(`what the app saves between a stopped or failed move and the next sync is kept, and never next to half of the preview's data: ${scene}`, { skip }, async () => {
  const { home: from } = await phone('before', { scene });
  const { said: { kills, fails } } = await phone('strike', { scene, from });
  const only = app(await phone('save,act,look', { scene, from }));
  const both = app(await phone('act,save,look', { scene, from }));
  assert.deepEqual([only, both], SAVED_BETWEEN[scene]);
  for (const flush of ['now', 'late']) {
    const ends = await every(Number(kills), async (n) => {
      const killed = await phone('strike', { scene, from, fault: 'kill', at: n, flush });
      return app(await phone('launch,save,act,look', { scene, from: killed.home, flush }));
    });
    assert.deepEqual(ends, ends.map((_, i) => (i ? both : only)), 'a started move is finished before the app can save');
  }
  for (const [fault, steps] of [['fail', 'strike,save,act,look'], ['full', 'strike,save,act,look'], ['fail', 'strike,save,launch,act,look']]) {
    for (const end of await every(Number(fails), async (n) => app(await phone(steps, { scene, from, fault, at: n })))) assert.ok([only, both].includes(end), `${fault}, ${steps}: ${end}`);
  }
});

test('a fresh copy that is stopped or fails at any point leaves the old copy or the new one, whole', { skip }, async () => {
  const scene = 'renewed';
  const { home: from } = await phone('before', { scene });
  const clean = await phone('strike,copy,look', { scene, from });
  const old = 'true | preview | preview | true | false';
  const fresh = 'true | old | old | false | true';
  assert.deepEqual([(await phone('copy', { scene, from })).said.copy, clean.said.copy], [old, fresh]);
  const whole = (r, why) => { assert.ok([old, fresh].includes(r.said.copy), `${why}: ${r.said.copy}`); assert.equal(r.said.app, clean.said.app, why); };
  await every(Number(clean.said.kills), async (n) => {
    const killed = await phone('strike', { scene, from, fault: 'kill', at: n });
    assert.equal(killed.status, 9);
    whole(await phone('copy,look', { scene, from: killed.home }), `stopped at ${n}`);
  });
  await every(Number(clean.said.fails), async (n) => whole(await phone('strike,copy,look', { scene, from, fault: 'fail', at: n }), `fails at ${n}`));
});

test('a started move is finished at launch, before there is a page', () => {
  const launch = swift('AppDelegate.swift');
  assert.match(launch.slice(launch.indexOf('didFinishLaunchingWithOptions'), launch.indexOf('return true')), /PreviewData\.existing\(\)\?\.finishMoves\(\)/);
});

test('the launch and a sync make no folder on a phone that has none', { skip }, async () => {
  const home = path.join(tmp, 'bare');
  fs.mkdirSync(home);
  const { stdout } = await exec(bin, [home, 'bare'], { timeout: 30000, env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home } });
  assert.equal(stdout, 'true\n');
  assert.deepEqual(fs.readdirSync(home), []);
  for (const f of ['AppDelegate.swift', 'LocalApps.swift']) assert.doesNotMatch(swift(f), /PreviewData\.standard/, f);
});

test('a copy that cannot be read stays where it is and holds up no sync', { skip }, () => {
  assert.deepEqual(said['unreadable new app'], ['info.json | damaged', 'prefs.json | damaged', 'prefs.json | missing', 'info.json | locked', 'prefs.json | locked'].map((s) => `${s} | ok | ok | 2`));
  assert.deepEqual(said['unreadable, no answer'], ['damaged | ok | 2', 'locked | ok | 2']);
});

test('a copy never replaces data other than what it was made from', { skip }, () => {
  is('two new builds of one app', 'ok | true | true | []');
  is('old copy after the app left', 'ok | used for weeks | []');
  is('leftovers changed since', 'ok | leftovex | nil | []');
});

test('saved data that cannot be listed is not taken for nothing, and is left alone', { skip }, () => {
  assert.deepEqual(said['folder that cannot be listed'], Array(2).fill('ok | real | nil | 2'));
});

test('the launch finishes only the move of a new app', { skip }, () => {
  is('installed app\'s copy marked as moving', 'dark | june\n | 2 | ok | dark | []');
});

test('an app that was used keeps its data and loses its copy, readable or not', { skip }, () => {
  is('unreadable copy of an app that was used', 'ok | real | []');
});

test('one file named like the app is saved data, and an empty folder is not', { skip }, () => {
  is('one file named like the app', 'ok | the one file | []');
  is('one file is said', 'true');
  is('empty folder is not said', 'false');
  is('only an empty folder', 'ok | tips/log.jsonl | ["b-2", "b-2/tips"]');
});

test('a dropped new app leaves nothing for a later app of that name', { skip }, () => {
  is('new app, dropped', 'ok | nil |  | []');
});

test('a new app named like a removed one starts from what that left, and Merge keeps what the preview made of it', { skip }, () => {
  is('leftovers copied', 'leftover | leftover');
  is('leftovers replaced', 'ok | tips/log.jsonl | nil');
});

test('an app that is already on the phone and in use keeps its own data', { skip }, () => {
  is('other build brought it', 'ok | 2');
  is('nothing saved yet', 'ok | preview');
  is('app was used first', 'ok | nil | 15 | []');
  is('app removed since', 'ok | june\n | []');
});

test('a copy that was cut off is cleared away', { skip }, () => {
  is('cut off while copying', '["b-1", "b-1/habits"]');
});

test('the dispatcher gives every preview call that saves its copy, and takes neither key from a page', () => {
  const d = swift('BridgeDispatcher.swift');
  assert.match(d, /params\.removeValue\(forKey: PreviewCopy\.key\)\s*\n\s*params\.removeValue\(forKey: Grants\.callerKey\)/);
  assert.match(d, /if PreviewData\.areas\.contains\(area\) \{\s*\n\s*do \{\s*\n\s*if let copy = try await caller\.previewCopy\(\) \{ params\[PreviewCopy\.key\] = copy \}\s*\n\s*\} catch \{\s*\n\s*return \(nil, /);
  assert.ok(d.indexOf('caller.previewCopy()') < d.indexOf('known.handler(params)'));
});

test('a page has a copy when it is a preview and only then', () => {
  const g = swift('Grants.swift');
  assert.deepEqual([...g.matchAll(/Page\(app: app, asker: ([^,]*(?:\([^)]*\))?), preview: (\w+)/g)].map((m) => [m[1], m[2]]),
    [['asker', 'nil'], ['.preview(app: app, visit: visit)', 'target']]);
  assert.match(g, /guard let target = box\.page\.preview else \{ return nil \}/);
});

test('a copy is made only when the Mac says which version of the build it has', () => {
  const g = swift('Grants.swift');
  const open = g.slice(g.indexOf('private func open(_ target'), g.indexOf('func ask(_ permission'));
  assert.match(open, /guard let builds = try\? await LocalApps\.builds\("api\/builds", from: Settings\.serverURL\),\s*\n\s*let build = builds\.first\(where: \{ \$0\["id"\] as\? String == target\.build \}\) else \{\s*\n\s*throw BridgeError\([^\n]*\)\s*\n\s*\}/);
  assert.equal(open.split('PreviewData.standard()').length, 2, 'a second way to a copy');
  assert.match(open, /\.open\(build: target\.build, app: target\.app, version: build\["tested"\] as\? String,\s*\n\s*onPhone: LocalApps\.apps\(in: LocalApps\.shared\.files\)\.contains\(target\.app\)\)/);
});

const PHOTO_LIBRARY = ['PhotosSorted.swift'];

test('every bridge that keeps files or settings of an app on the phone asks for the preview\'s copy', () => {
  for (const f of fs.readdirSync(at('bridges'))) {
    if (PHOTO_LIBRARY.includes(f)) continue;
    const src = swift('bridges', f);
    if (!/UserDefaults|applicationSupportDirectory|PreviewData\.standard|\.write\(to:/.test(src)) continue;
    assert.match(src, /PreviewCopy\.of\(params\)/, f);
    for (const m of src.matchAll(/r\["([a-z]+)\./g)) assert.match(swift('PreviewData.swift'), new RegExp(`static let areas: Set<String> = \\[[^\\]]*"${m[1]}"`), f);
  }
});

test('a sync settles the copies after it has the manifest and before it swaps the files', () => {
  const l = swift('LocalApps.swift');
  const run = l.slice(l.indexOf('private func run(server: URL)'));
  const order = ['fetchManifest(server: server)', 'settlePreviews(server: server', 'try swap(in: staging)'].map((s) => run.indexOf(s));
  assert.ok(order.every((n) => n > 0) && order[0] < order[1] && order[1] < order[2], order.join(' '));
});
