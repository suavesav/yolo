import CryptoKit
import Darwin
import Foundation

@MainActor
final class LocalApps {
    static let shared = LocalApps()

    struct Entry: Codable {
        let path: String
        let size: Int?
        let sha256: String
    }

    struct Manifest: Codable {
        let generated: String?
        let files: [Entry]
        let apps: [String: String]?
    }

    static let lastSyncKey = "lastSync"
    private static let maxInFlight = 6
    private static let manifestName = ".manifest.json"

    nonisolated let root: URL
    nonisolated var current: URL { root.appendingPathComponent("current", isDirectory: true) }

    var onChange: ((_ changed: Int, _ event: Bool) -> Void)?

    private var pending: (id: UUID, server: URL, task: Task<Int, Error>)?
    private var stored: Manifest?

    private var token: (server: URL, value: String)?

    private var pairingServer: URL?
    var onNeedsPairing: (() -> Void)?

    var needsPairing: Bool { pairingServer != nil && pairingServer == Settings.serverURL }

    func hostToken(refresh: Bool = false) async -> String? {
        var b = await bearer(refresh: refresh)
        if refresh, let d = b, d.device, await deviceIsRefused(d) {
            b = await bearer(refresh: true)
        }
        guard let b, b.server == Settings.serverURL else { return nil }
        return b.value
    }

    private var deviceCheck: (id: UUID, server: URL, value: String, task: Task<Bool, Never>)?

    private func deviceIsRefused(_ b: Bearer) async -> Bool {
        while let c = deviceCheck {
            if c.server == b.server, c.value == b.value { return await c.task.value }
            _ = await c.task.value
        }
        let id = UUID()
        let task = Task {
            defer { if self.deviceCheck?.id == id { self.deviceCheck = nil } }
            return await self.askDevice(b)
        }
        deviceCheck = (id, b.server, b.value, task)
        return await task.value
    }

    private func askDevice(_ b: Bearer) async -> Bool {
        guard let url = Self.remoteURL("api/device", server: b.server) else { return false }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("1", forHTTPHeaderField: "X-Yolo-Shell")
        request.setValue("Bearer \(b.value)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await HostSession.sync.data(for: request), response.statusCode == 401,
              let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              body["error"] as? String == "device" else { return false }
        deviceRefused(b.value, server: b.server)
        return true
    }

    struct Bearer {
        let server: URL
        let value: String
        let device: Bool
    }

    func bearer(refresh: Bool = false) async -> Bearer? {
        #if YOLO_UITEST
        if let t = UITestLaunch.token { return Bearer(server: Settings.serverURL, value: t, device: false) }
        #endif
        if let p = pending { _ = try? await p.task.value }
        let server = Settings.serverURL
        if let device = DeviceToken.get(server) { return Bearer(server: server, value: device, device: true) }
        if refresh || token?.server != server { await fetchHostToken(server: server) }
        guard let token, token.server == server else { return nil }
        return Bearer(server: server, value: token.value, device: false)
    }

    func deviceRefused(_ refused: String, server: URL) {
        if DeviceToken.get(server) == refused { DeviceToken.remove(server) }
    }

    enum PairResult {
        case paired
        case wrongCode
        case failed(String)
        case busy
    }

    private var pairing = false
    var isPairing: Bool { pairing }

    func pair(code: String, server: URL) async -> PairResult {
        guard !pairing else { return .busy }
        pairing = true
        defer { pairing = false }
        let key = MergeKey.make()
        var sent = ["code": code]
        if let key { sent["key"] = key.publicKey }
        guard let url = Self.remoteURL("api/pair", server: server),
              let body = try? JSONSerialization.data(withJSONObject: sent) else {
            return .failed("Could not pair. Bad server URL")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("1", forHTTPHeaderField: "X-Yolo-Shell")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (data, response): (Data, HTTPURLResponse)
        do {
            (data, response) = try await HostSession.sync.data(for: request)
        } catch {
            let why = HostSession.message(error)
            return .failed("Could not pair. \(why.prefix(1).uppercased() + why.dropFirst())")
        }
        let status = response.statusCode
        let reply = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        switch status {
        case 200:
            guard let value = reply?["token"] as? String, !value.isEmpty else { return .failed("Could not pair. Bad reply") }
            guard DeviceToken.set(value, for: server) else { return .failed("Could not pair. The Keychain refused the token.") }
            MergeKey.keep(key, for: server)
            if token?.server == server { token = nil }
            if pairingServer == server { pairingServer = nil }
            Consent.tellMac()
            return .paired
        case 401: return .wrongCode
        case 403: return .failed("This phone's Tailscale login is not the Mac's owner.")
        case 410 where reply?["error"] as? String == "spent":
            return .failed("Too many wrong codes. Run setup --pair again on the Mac.")
        case 410: return .failed("Code expired. Run setup --pair again on the Mac.")
        case 503: return .failed("The Mac does not know this phone yet. Try again in a moment.")
        default:
            let message = (reply?["error"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            return .failed("Could not pair. \(message ?? "HTTP \(status)")")
        }
    }

    private init() {
        let fm = FileManager.default
        let support = (try? fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                   appropriateFor: nil, create: true))
            ?? fm.temporaryDirectory
        var apps = support.appendingPathComponent("apps", isDirectory: true)
        #if YOLO_UITEST
        if let dir = UITestLaunch.appsRoot { apps = dir }
        #endif
        root = apps
        try? fm.createDirectory(at: root, withIntermediateDirectories: true)

        try? fm.removeItem(at: root.appendingPathComponent("manifest.json"))
        removeLeftovers()
        stored = readStored()
    }

    private func readStored() -> Manifest? {
        guard let data = try? Data(contentsOf: current.appendingPathComponent(Self.manifestName)) else { return nil }
        return try? JSONDecoder().decode(Manifest.self, from: data)
    }

    var hasHome: Bool {
        FileManager.default.fileExists(atPath: current.appendingPathComponent("index.html").path)
    }

    var files: [Entry] { stored?.files ?? [] }

    var names: AppNames { AppNames(try? Data(contentsOf: current.appendingPathComponent("api/apps"))) }

    static func apps(in files: [Entry]) -> Set<String> {
        Set(files.compactMap { file in
            let parts = file.path.split(separator: "/")
            return parts.count == 3 && parts[0] == "a" && parts[2] == "index.html" ? String(parts[1]) : nil
        })
    }

    static func hashes(of app: String, in files: [Entry]) -> [String: String] {
        let prefix = "a/\(app)/"
        return Dictionary(files.filter { $0.path.hasPrefix(prefix) }.map { ($0.path, $0.sha256) },
                          uniquingKeysWith: { a, _ in a })
    }

    var lastSync: String? { UserDefaults.standard.string(forKey: Self.lastSyncKey) }

    func status() -> (server: String, lastSync: String?, fileCount: Int, pending: Bool) {
        (Settings.serverURL.absoluteString, lastSync, stored?.files.count ?? 0, pending != nil)
    }

    func sync(server: URL? = nil, event: Bool = true) async throws -> Int {
        while let p = pending {
            if p.server == (server ?? Settings.serverURL) { return try await p.task.value }
            _ = try? await p.task.value
        }
        let target = server ?? Settings.serverURL
        let id = UUID()
        let t = Task {
            defer { if self.pending?.id == id { self.pending = nil } }
            #if YOLO_UITEST
            ShellLog.syncStarted(target)
            do {
                let n = try await self.run(server: target)
                ShellLog.syncEnded(changed: n)
                return n
            } catch {
                ShellLog.syncFailed(error)
                throw error
            }
            #else
            return try await self.run(server: target)
            #endif
        }
        pending = (id, target, t)
        defer { Consent.tellMac() }
        let changed = try await t.value
        if changed > 0 { onChange?(changed, event) }
        return changed
    }

    func syncAfresh(event: Bool = true) async throws -> Int {
        if let p = pending { _ = try? await p.task.value }
        return try await sync(event: event)
    }

    private func run(server: URL) async throws -> Int {
        let fm = FileManager.default
        removeLeftovers()

        let manifest = try await fetchManifest(server: server)
        try await settlePreviews(server: server, arriving: Self.apps(in: manifest.files))
        let previous = Dictionary((stored?.files ?? []).map { ($0.path, $0.sha256) },
                                  uniquingKeysWith: { a, _ in a })
        var fetch: [Entry] = []
        var keep: [Entry] = []
        for e in manifest.files {
            let existing = current.appendingPathComponent(e.path)
            if previous[e.path] == e.sha256, fm.fileExists(atPath: existing.path) {
                keep.append(e)
            } else {
                fetch.append(e)
            }
        }
        let newPaths = Set(manifest.files.map(\.path))
        let removed = previous.keys.filter { !newPaths.contains($0) }.count
        let changed = fetch.count + removed

        if changed > 0 {
            let staging = root.appendingPathComponent("staging-\(UUID().uuidString)", isDirectory: true)
            do {
                try fm.createDirectory(at: staging, withIntermediateDirectories: true)
                for e in keep {
                    let dst = staging.appendingPathComponent(e.path)
                    try fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
                    let src = current.appendingPathComponent(e.path)
                    do { try fm.linkItem(at: src, to: dst) } catch { try fm.copyItem(at: src, to: dst) }
                }
                try await download(fetch, from: server, into: staging)
                try JSONEncoder().encode(manifest).write(to: staging.appendingPathComponent(Self.manifestName))
                try swap(in: staging)
            } catch {
                try? fm.removeItem(at: staging)
                throw error
            }
            stored = manifest
        }
        AppPermissions.shared.synced(from: "\(server.host ?? ""):\(Settings.port(server))", apps: Self.apps(in: manifest.files), marks: manifest.apps)
        UserDefaults.standard.set(ISO8601DateFormatter().string(from: Date()), forKey: Self.lastSyncKey)
        if DeviceToken.get(server) == nil { await fetchHostToken(server: server) }
        return changed
    }

    private func fetchHostToken(server: URL) async {
        guard let url = Self.remoteURL("api/host-token", server: server) else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("1", forHTTPHeaderField: "X-Yolo-Shell")
        if token?.server != server { token = nil }
        guard let (data, response) = try? await HostSession.sync.data(for: request) else { return }
        let status = response.statusCode
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if status == 200, let value = body?["token"] as? String, !value.isEmpty {
            token = (server, value)
            if pairingServer == server { pairingServer = nil }
        } else {
            token = nil
            if status == 409, body?["error"] as? String == "pair", DeviceToken.get(server) == nil {
                pairingServer = server
                onNeedsPairing?()
            }
        }
    }

    private func settlePreviews(server: URL, arriving: Set<String>) async throws {
        guard let previews = PreviewData.existing(), !previews.isEmpty else { return }
        let history = try? await Self.builds("api/history", from: server)
        try previews.settle(history.map(PreviewData.ends), arriving: arriving, onPhone: Self.apps(in: files))
    }

    static func builds(_ path: String, from server: URL) async throws -> [[String: Any]] {
        guard let url = remoteURL(path, server: server) else { throw BridgeError("bad server url") }
        let (data, response) = try await HostSession.sync.data(for: URLRequest(url: url), limit: HostSession.replyLimit)
        guard response.statusCode == 200,
              let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { throw BridgeError("bad reply") }
        return list
    }

    private func fetchManifest(server: URL) async throws -> Manifest {
        guard let url = Self.remoteURL("api/manifest", server: server) else {
            throw BridgeError("bad server url")
        }
        var request = URLRequest(url: url)
        request.setValue("1", forHTTPHeaderField: "X-Yolo-Shell")
        let (data, response): (Data, HTTPURLResponse)
        do {
            (data, response) = try await HostSession.sync.data(for: request, limit: SyncLimits.manifestBytes)
        } catch {
            throw BridgeError(HostSession.message(error))
        }
        guard response.statusCode == 200 else { throw BridgeError("manifest: HTTP \(response.statusCode)") }
        guard let manifest = try? JSONDecoder().decode(Manifest.self, from: data) else {
            throw BridgeError("bad manifest")
        }
        try SyncLimits.check(manifest.files)
        var seen = Set<String>()
        for e in manifest.files {
            guard Self.isSafe(e.path), !Self.isHidden(e.path), seen.insert(e.path).inserted,
                  e.sha256.count == 64, e.sha256.allSatisfy(\.isHexDigit) else {
                throw BridgeError("bad manifest path \(e.path)")
            }
        }
        return manifest
    }

    private func download(_ entries: [Entry], from server: URL, into staging: URL) async throws {
        let jobs = try entries.map { e -> (Entry, URL) in
            guard let src = Self.remoteURL(e.path, server: server) else { throw BridgeError("bad path \(e.path)") }
            return (e, src)
        }
        try await withThrowingTaskGroup(of: Void.self) { group in
            var next = jobs.makeIterator()
            func add() -> Bool {
                guard let (e, src) = next.next() else { return false }
                let dst = staging.appendingPathComponent(e.path)
                group.addTask { try await Self.fetch(src, entry: e, to: dst) }
                return true
            }
            for _ in 0..<Self.maxInFlight { if !add() { break } }
            while try await group.next() != nil { _ = add() }
        }
    }

    private nonisolated static func fetch(_ url: URL, entry: Entry, to dst: URL) async throws {
        let (data, response): (Data, HTTPURLResponse)
        do {
            (data, response) = try await HostSession.sync.data(for: URLRequest(url: url), limit: max(entry.size ?? 0, HostSession.smallReply))
        } catch {
            throw BridgeError(HostSession.message(error))
        }
        guard response.statusCode == 200 else { throw BridgeError("\(entry.path): HTTP \(response.statusCode)") }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard digest == entry.sha256.lowercased() else { throw BridgeError("\(entry.path): hash mismatch") }
        try FileManager.default.createDirectory(at: dst.deletingLastPathComponent(),
                                                withIntermediateDirectories: true)
        try data.write(to: dst)
    }

    private func swap(in staging: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: current, withIntermediateDirectories: true)
        guard renamex_np(staging.path, current.path, UInt32(RENAME_SWAP)) == 0 else {
            throw BridgeError("swap failed: \(String(cString: strerror(errno)))")
        }
        try? fm.removeItem(at: staging)
    }

    private func removeLeftovers() {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: root.path) else { return }
        if !fm.fileExists(atPath: current.path) {
            let date = { (u: URL) -> Date in
                let v = try? u.resourceValues(forKeys: [.creationDateKey, .contentModificationDateKey])
                return v?.creationDate ?? v?.contentModificationDate ?? .distantPast
            }
            let olds = names.filter { $0.hasPrefix("old-") }.map { root.appendingPathComponent($0) }
            if let newest = olds.max(by: { date($0) < date($1) }),
               (try? fm.moveItem(at: newest, to: current)) != nil {
                stored = readStored()
            }
        }
        guard let left = try? fm.contentsOfDirectory(atPath: root.path) else { return }
        for n in left where n.hasPrefix("staging-") || n.hasPrefix("old-") {
            try? fm.removeItem(at: root.appendingPathComponent(n))
        }
    }

    static func remoteURL(_ path: String, server: URL) -> URL? {
        guard var c = URLComponents(url: server, resolvingAgainstBaseURL: true) else { return nil }
        c.user = nil
        c.password = nil
        c.query = nil
        c.fragment = nil
        c.percentEncodedPath = "/"
        guard let origin = c.url else { return nil }
        if path == "index.html" { return origin }
        let encoded = path.split(separator: "/").map {
            $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/", ";"])) ?? String($0)
        }.joined(separator: "/")
        return URL(string: encoded, relativeTo: origin)?.absoluteURL
    }

    nonisolated static func isSafe(_ path: String) -> Bool {
        guard !path.isEmpty, !path.contains("\\"), !path.contains("\0") else { return false }
        return path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy {
            !$0.isEmpty && $0 != "." && $0 != ".."
        }
    }

    nonisolated static func isHidden(_ path: String) -> Bool {
        path.split(separator: "/", omittingEmptySubsequences: false).last?.hasPrefix(".") ?? false
    }
}
