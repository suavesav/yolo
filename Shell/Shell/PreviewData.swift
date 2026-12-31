import CryptoKit
import Darwin
import Foundation

private struct Unreadable: LocalizedError {
    var errorDescription: String? { "saved data cannot be read" }
}

private func reading<T>(_ body: () throws -> T) throws -> T {
    do { return try body() } catch { throw Unreadable() }
}

struct PreviewCopy {
    static let key = "__yolo_preview"

    let dir: URL
    fileprivate(set) var justFilled = false

    var store: URL { dir.appendingPathComponent("store", isDirectory: true) }
    fileprivate var infoFile: URL { dir.appendingPathComponent("info.json") }
    fileprivate var movingFile: URL { dir.appendingPathComponent("moving.json") }
    fileprivate var prefsFile: URL { dir.appendingPathComponent("prefs.json") }
    fileprivate var exists: Bool { FileManager.default.fileExists(atPath: infoFile.path) }
    fileprivate var isMoving: Bool { FileManager.default.fileExists(atPath: movingFile.path) }

    static func of(_ params: [String: Any]) throws -> PreviewCopy? {
        guard let copy = params[key] as? PreviewCopy else { return nil }
        guard copy.exists else { throw BridgeError("preview: this change is merged or dropped") }
        return copy
    }

    func prefs() throws -> [String: String] {
        try reading { try JSONDecoder().decode([String: String].self, from: Data(contentsOf: prefsFile)) }
    }

    func setPref(_ key: String, _ value: String?) throws {
        var all = try prefs()
        all[key] = value
        try JSONEncoder().encode(all).write(to: prefsFile, options: .atomic)
    }
}

@MainActor
struct PreviewData {
    nonisolated static let areas: Set<String> = ["prefs", "store"]

    enum End { case merging, merged, dropped }

    private struct Info: Codable {
        let version: String?
        let madeFrom: String?
        var isNew: Bool { madeFrom != nil }
    }

    private struct Held {
        let build: String
        let app: String
        let copy: PreviewCopy
    }

    private static let unfinished = ".making-"

    let store: URL
    private let root: URL
    private let defaults: UserDefaults
    private let fm = FileManager.default

    init(support: URL, defaults: UserDefaults) {
        store = support.appendingPathComponent("store", isDirectory: true)
        root = support.appendingPathComponent("previews", isDirectory: true)
        self.defaults = defaults
    }

    static func standard() throws -> PreviewData {
        do {
            let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                      appropriateFor: nil, create: true)
            return PreviewData(support: support, defaults: .standard)
        } catch {
            throw BridgeError("store: \(error.localizedDescription)")
        }
    }

    static func existing() -> PreviewData? {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            .map { PreviewData(support: $0, defaults: .standard) }
    }

    static func ends(_ history: [[String: Any]]) -> [String: End] {
        var ends: [String: End] = [:]
        for build in history {
            guard let id = build["id"] as? String else { continue }
            switch build["state"] as? String {
            case "merged": ends[id] = .merged
            case "dropped": ends[id] = .dropped
            default: if build["merging"] as? Bool == true { ends[id] = .merging }
            }
        }
        return ends
    }

    var isEmpty: Bool { held().isEmpty }

    func open(build: String, app: String, version: String?, onPhone: Bool) throws -> PreviewCopy {
        do {
            clearUnfinished()
            var copy = PreviewCopy(dir: folder(build, app))
            if let info = try info(of: copy) {
                let keepsItsOwn = info.isNew && !onPhone
                if keepsItsOwn || version == nil || version == info.version { return copy }
            }
            try make(copy, app: app, Info(version: version, madeFrom: onPhone ? nil : mark(app)))
            copy.justFilled = try !hasNothingSaved(app)
            return copy
        } catch {
            throw BridgeError("preview: \(error.localizedDescription)")
        }
    }

    func finishMoves() {
        clearUnfinished()
        for one in held() where one.copy.isMoving {
            guard let madeFrom = try? info(of: one.copy)?.madeFrom, let prefs = try? one.copy.prefs(), let now = try? mark(one.app) else { continue }
            if now == madeFrom {
                try? merge(one)
            } else {
                save(prefs, of: one)
                remove(one)
            }
        }
    }

    func settle(_ ends: [String: End]?, arriving: Set<String>, onPhone: Set<String>) throws {
        clearUnfinished()
        for one in held() {
            let arrives = arriving.contains(one.app) && !onPhone.contains(one.app)
            let end = ends?[one.build]
            if end == .dropped {
                remove(one)
            } else if end == .merged {
                do {
                    try merge(one)
                } catch {
                    if arrives, !(error is Unreadable) { throw BridgeError("preview data of \(one.app): \(error.localizedDescription)") }
                }
            } else if ends == nil || end == .merging, arrives, (try? info(of: one.copy))?.isNew == true {
                throw BridgeError("waiting for the preview data of \(one.app)")
            }
        }
    }

    private func folder(_ build: String, _ app: String) -> URL {
        root.appendingPathComponent(build, isDirectory: true).appendingPathComponent(app, isDirectory: true)
    }

    private func info(of copy: PreviewCopy) throws -> Info? {
        guard copy.exists || copy.isMoving else { return nil }
        return try reading { try JSONDecoder().decode(Info.self, from: Data(contentsOf: copy.isMoving ? copy.movingFile : copy.infoFile)) }
    }

    private func folders() -> [Held] {
        names(in: root).flatMap { build in
            names(in: root.appendingPathComponent(build)).map { Held(build: build, app: $0, copy: PreviewCopy(dir: folder(build, $0))) }
        }
    }

    private func held() -> [Held] { folders().filter { $0.copy.exists || $0.copy.isMoving } }

    private func names(in dir: URL) -> [String] {
        ((try? fm.contentsOfDirectory(atPath: dir.path)) ?? []).filter { !$0.hasPrefix(".") }
    }

    private func prefix(_ app: String) -> String { "appprefs.\(app)." }

    private func savedPrefs(_ app: String) -> [String: String] {
        defaults.dictionaryRepresentation().reduce(into: [:]) { all, one in
            if one.key.hasPrefix(prefix(app)), let value = one.value as? String { all[one.key] = value }
        }
    }

    private func isFolder(_ name: String) -> Bool? {
        var folder: ObjCBool = false
        return fm.fileExists(atPath: store.appendingPathComponent(name).path, isDirectory: &folder) ? folder.boolValue : nil
    }

    private func savedFiles(_ app: String) throws -> [String] {
        guard let hasFolder = isFolder(app) else { return [] }
        guard hasFolder else { return [app] }
        return try reading { try fm.subpathsOfDirectory(atPath: store.appendingPathComponent(app).path) }.map { "\(app)/\($0)" }.filter {
            guard let folder = isFolder($0) else { throw Unreadable() }
            return !folder
        }.sorted()
    }

    private func hasNothingSaved(_ app: String) throws -> Bool {
        try savedFiles(app).isEmpty && savedPrefs(app).isEmpty
    }

    private func mark(_ app: String) throws -> String {
        func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
        let files = try savedFiles(app).map { name in
            [name, hash(try reading { try Data(contentsOf: store.appendingPathComponent(name), options: .mappedIfSafe) })]
        }
        let prefs = savedPrefs(app).sorted { $0.key < $1.key }.map { [$0.key, $0.value] }
        return hash(try JSONEncoder().encode([files, prefs]))
    }

    private func make(_ copy: PreviewCopy, app: String, _ info: Info) throws {
        let made = PreviewCopy(dir: unfinishedFolder())
        do {
            try fm.createDirectory(at: made.store, withIntermediateDirectories: true)
            let saved = store.appendingPathComponent(app, isDirectory: true)
            let own = made.store.appendingPathComponent(app, isDirectory: true)
            if fm.fileExists(atPath: saved.path) {
                try fm.copyItem(at: saved, to: own)
            } else {
                try fm.createDirectory(at: own, withIntermediateDirectories: false)
            }
            try JSONEncoder().encode(savedPrefs(app)).write(to: made.prefsFile)
            try JSONEncoder().encode(info).write(to: made.infoFile)
            try fm.createDirectory(at: copy.dir, withIntermediateDirectories: true)
            try swap(made.dir, copy.dir)
            try? fm.removeItem(at: made.dir)
        } catch {
            try? fm.removeItem(at: made.dir)
            throw error
        }
    }

    private func swap(_ a: URL, _ b: URL) throws {
        guard renamex_np(a.path, b.path, UInt32(RENAME_SWAP)) == 0 else { throw BridgeError(String(cString: strerror(errno))) }
    }

    private func merge(_ one: Held) throws {
        if let madeFrom = try info(of: one.copy)?.madeFrom, try mark(one.app) == madeFrom {
            let prefs = try one.copy.prefs()
            if !one.copy.isMoving { try fm.moveItem(at: one.copy.infoFile, to: one.copy.movingFile) }
            do {
                try moveFiles(one)
            } catch {
                try? fm.moveItem(at: one.copy.movingFile, to: one.copy.infoFile)
                throw error
            }
            save(prefs, of: one)
        }
        remove(one)
    }

    private func moveFiles(_ one: Held) throws {
        let own = one.copy.store.appendingPathComponent(one.app)
        let place = store.appendingPathComponent(one.app)
        guard fm.fileExists(atPath: own.path) else { return }
        try fm.createDirectory(at: store, withIntermediateDirectories: true)
        if fm.fileExists(atPath: place.path) { try swap(own, place) } else { try fm.moveItem(at: own, to: place) }
    }

    private func save(_ prefs: [String: String], of one: Held) {
        for key in savedPrefs(one.app).keys where prefs[key] == nil { defaults.removeObject(forKey: key) }
        for (key, value) in prefs { defaults.set(value, forKey: key) }
        defaults.synchronize()
        try? fm.removeItem(at: one.copy.movingFile)
    }

    private func remove(_ one: Held) {
        let gone = unfinishedFolder()
        guard (try? fm.moveItem(at: one.copy.dir, to: gone)) != nil else { return }
        try? fm.removeItem(at: gone)
        rmdir(root.appendingPathComponent(one.build).path)
    }

    private func unfinishedFolder() -> URL {
        root.appendingPathComponent(Self.unfinished + UUID().uuidString, isDirectory: true)
    }

    private func clearUnfinished() {
        for one in folders() where !one.copy.exists && !one.copy.isMoving { remove(one) }
        for name in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] {
            let folder = root.appendingPathComponent(name)
            if name.hasPrefix(Self.unfinished) { try? fm.removeItem(at: folder) } else { rmdir(folder.path) }
        }
    }
}
