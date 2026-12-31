import Foundation
import WebKit

@MainActor
enum Grants {
    nonisolated static let freeAreas: Set<String> = ["device", "haptics", "prefs"]
    nonisolated static let grantAreas: Set<String> = ["photos", "pitch", "shell", "speech", "store"]

    nonisolated static let callerKey = "__yolo_app"

    struct Listing {
        let bridges: Set<String>
        let name: String?
        static let none = Listing(bridges: [], name: nil)
    }

    fileprivate struct Page {
        let app: String
        let asker: Asker
        let preview: ShellViewController.PreviewTarget?
        let listing: Task<Listing, Never>
    }

    private static let pages = NSMapTable<WKWebView, Box>.weakToStrongObjects()
    fileprivate final class Box {
        let page: Page
        var copy: Task<PreviewCopy, Error>?
        init(_ p: Page) { page = p }
    }

    static func didCommit(_ webView: WKWebView, url: URL, openedPreview: Bool, handOff: Bool = false, cardAt: String? = nil) {
        origins.setObject(originKey(url) as NSString, forKey: webView)
        let target = ShellViewController.previewTarget(url)
        guard let app = ShellViewController.appDir(url),
              openedPreview || target == nil else {
            pages.removeObject(forKey: webView)
            pins.removeObject(forKey: webView)
            return
        }
        guard let target, openedPreview else {
            pins.removeObject(forKey: webView)
            let source = manifestURL(url, app: app, openedPreview: false)
            let task = Task { () -> Listing in
                guard let source else { return .none }
                return await read(source)
            }
            let asker: Asker = url.scheme?.lowercased() == "yolo"
                ? .installed(app: app, mark: AppPermissions.shared.mark(app)) : .nobody
            pages.setObject(Box(Page(app: app, asker: asker, preview: nil, listing: task)), forKey: webView)
            return
        }
        let source = previewManifest(target, server: url)
        let pinned: Task<String?, Never>
        let listing: Task<Listing, Never>
        var visit = PreviewVisit()
        if handOff {
            let fetch = Task { () -> (Listing, String?) in
                guard let source, let cardAt else { return (.none, nil) }
                return await readPinned(source, at: cardAt)
            }
            pinned = Task { await fetch.value.1 }
            listing = Task { await fetch.value.0 }
        } else if let pin = pins.object(forKey: webView), pin.target == target {
            pinned = pin.asksAt
            visit = pin.visit
            listing = Task {
                guard let source, let at = await pin.asksAt.value else { return .none }
                return await readPinned(source, at: at).0
            }
        } else {
            pinned = Task { nil }
            listing = Task { .none }
        }
        pins.setObject(Pin(target: target, asksAt: pinned, visit: visit), forKey: webView)
        pages.setObject(Box(Page(app: app, asker: .preview(app: app, visit: visit), preview: target, listing: listing)), forKey: webView)
    }

    static func forget(_ webView: WKWebView) {
        pages.removeObject(forKey: webView)
        origins.removeObject(forKey: webView)
        pins.removeObject(forKey: webView)
    }

    private static let pins = NSMapTable<WKWebView, Pin>.weakToStrongObjects()
    private final class Pin {
        let target: ShellViewController.PreviewTarget
        let asksAt: Task<String?, Never>
        let visit: PreviewVisit
        init(target: ShellViewController.PreviewTarget, asksAt: Task<String?, Never>, visit: PreviewVisit) {
            self.target = target
            self.asksAt = asksAt
            self.visit = visit
        }
    }

    private static let origins = NSMapTable<WKWebView, NSString>.weakToStrongObjects()

    static func committedOrigin(of webView: WKWebView?) -> String? {
        guard let webView else { return nil }
        return origins.object(forKey: webView) as String?
    }

    static func originKey(scheme: String, host: String, port: Int) -> String {
        let s = scheme.lowercased()
        let p = (s == "http" && port == 80) || (s == "https" && port == 443) ? 0 : port
        return "\(s)://\(host.lowercased()):\(p)"
    }

    static func originKey(_ url: URL) -> String {
        originKey(scheme: url.scheme ?? "", host: url.host ?? "", port: url.port ?? 0)
    }

    static func app(of webView: WKWebView?) -> String? {
        guard let webView else { return nil }
        return pages.object(forKey: webView)?.page.app
    }

    static func asker(of webView: WKWebView) -> Asker? {
        pages.object(forKey: webView)?.page.asker
    }

    static func area(of method: String) -> String {
        String(method.prefix { $0 != "." })
    }

    struct Caller {
        let webView: WKWebView
        let launcher: Bool
        let origin: String?
        let app: String?
        fileprivate let box: Box?

        @MainActor func allows(_ area: String) async -> Bool {
            guard let box else { return false }
            if freeAreas.contains(area) { return true }
            guard grantAreas.contains(area) else { return false }
            let granted = await box.page.listing.value.bridges
            guard isCurrent else { return false }
            return granted.contains(area)
        }

        @MainActor private var isCurrent: Bool { box != nil && pages.object(forKey: webView) === box }

        @MainActor func previewCopy() async throws -> PreviewCopy? {
            guard let box else { throw BridgeError("busy") }
            guard let target = box.page.preview else { return nil }
            let opening = box.copy ?? Task { try await open(target) }
            box.copy = opening
            do {
                let copy = try await opening.value
                guard isCurrent else { throw BridgeError("busy") }
                return copy
            } catch {
                if box.copy == opening { box.copy = nil }
                throw error
            }
        }

        @MainActor private func open(_ target: ShellViewController.PreviewTarget) async throws -> PreviewCopy {
            guard let builds = try? await LocalApps.builds("api/builds", from: Settings.serverURL),
                  let build = builds.first(where: { $0["id"] as? String == target.build }) else {
                throw BridgeError("preview: no answer from the Mac")
            }
            guard isCurrent else { throw BridgeError("busy") }
            let copy = try PreviewData.standard().open(build: target.build, app: target.app, version: build["tested"] as? String,
                                                       onPhone: LocalApps.apps(in: LocalApps.shared.files).contains(target.app))
            if copy.justFilled { ShellViewController.shared?.sayItIsACopy(target) }
            return copy
        }

        @MainActor func ask(_ permission: SystemPermission) async -> PermissionDesk.Outcome {
            guard let box else { return .refused }
            let called = await box.page.listing.value.name
            let question = PermissionQuestion(asker: box.page.asker, permission: permission, called: called)
            let outcome = await PermissionGate.ask(question) {
                isCurrent && ShellViewController.shared?.isInFront(webView) == true
            }
            return outcome == .allowed && !isCurrent ? .unasked : outcome
        }
    }

    static func caller(_ webView: WKWebView) -> Caller {
        let box = pages.object(forKey: webView)
        return Caller(webView: webView, launcher: ShellViewController.isLauncherView(webView),
                      origin: origins.object(forKey: webView) as String?, app: box?.page.app, box: box)
    }

    static func manifestURL(_ url: URL, app: String, openedPreview: Bool) -> URL? {
        let scheme = url.scheme?.lowercased()
        if scheme == "yolo" {
            guard AppOrigin.app(host: url.host) == app else { return nil }
            return LocalApps.shared.current.appendingPathComponent("a/\(app)/manifest.json")
        }
        guard scheme == "http" || scheme == "https" else { return nil }
        if let target = ShellViewController.previewTarget(url) {
            return openedPreview ? previewManifest(target, server: url) : nil
        }
        return URL(string: "/a/\(app)/manifest.json", relativeTo: url)?.absoluteURL
    }

    static func previewManifest(_ target: ShellViewController.PreviewTarget, server: URL) -> URL? {
        URL(string: "/preview/\(target.build)/a/\(target.app)/manifest.json", relativeTo: server)?.absoluteURL
    }

    nonisolated static func read(_ source: URL) async -> Listing {
        let data: Data?
        if source.isFileURL {
            data = try? Data(contentsOf: source)
        } else {
            if let (body, http) = await fetch(source), http.statusCode == 200 {
                data = body
            } else {
                data = nil
            }
        }
        return parse(data)
    }

    nonisolated static func readPinned(_ source: URL, at: String?) async -> (Listing, String?) {
        var url = source
        if let at {
            guard (40...64).contains(at.utf8.count),
                  at.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                  var parts = URLComponents(url: source, resolvingAgainstBaseURL: false) else { return (.none, nil) }
            parts.queryItems = [URLQueryItem(name: "at", value: at)]
            guard let pinnedURL = parts.url else { return (.none, nil) }
            url = pinnedURL
        }
        guard let (body, http) = await fetch(url), http.statusCode == 200,
              let served = http.value(forHTTPHeaderField: "X-Yolo-Asks-At"),
              at == nil || served == at else { return (.none, nil) }
        return (parse(body), served)
    }

    nonisolated static func fetch(_ url: URL) async -> (Data, HTTPURLResponse)? {
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        req.httpMethod = "GET"
        return try? await HostSession.api.data(for: req, limit: SyncLimits.manifestBytes)
    }

    nonisolated static func parse(_ data: Data?) -> Listing {
        guard let obj = strictObject(data), let list = obj["bridges"] as? [Any] else { return .none }
        return Listing(bridges: Set(list.compactMap { ($0 as? String)?.lowercased() }.filter { grantAreas.contains($0) }),
                       name: obj["name"] as? String)
    }

    nonisolated private static func strictObject(_ data: Data?) -> [String: Any]? {
        guard let data, !data.starts(with: [0xEF, 0xBB, 0xBF]), let text = String(data: data, encoding: .utf8),
              !text.contains("\0"), !text.contains("\\u"),
              text.components(separatedBy: "\"bridges\"").count <= 2,
              text.components(separatedBy: "\"hosts\"").count <= 2 else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    nonisolated static func hosts(_ data: Data?) -> [String] {
        guard let obj = strictObject(data), let list = obj["hosts"] as? [Any] else { return [] }
        let names = list.compactMap { ($0 as? String)?.lowercased() }.filter { name in
            hostName.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)) != nil
        }
        return Array(Set(names)).sorted()
    }

    nonisolated private static let hostName = try! NSRegularExpression(
        pattern: "\\A[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+\\z")

    nonisolated static let launcherPolicy = "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"

    nonisolated static func policy(hosts: [String]) -> String {
        let src = hosts.flatMap { ["https://\($0):*", "http://\($0):*"] }.joined(separator: " ")
        let ws = hosts.flatMap { ["wss://\($0):*", "ws://\($0):*"] }.joined(separator: " ")
        let plus = { (base: String) in src.isEmpty ? base : base + " " + src }
        return [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            plus("img-src 'self' photo: data: blob:"),
            plus("media-src 'self' data: blob:"),
            plus("connect-src 'self'") + (ws.isEmpty ? "" : " " + ws),
            "frame-src " + (src.isEmpty ? "'none'" : src),
            "font-src 'self' data:",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-ancestors 'none'",
        ].joined(separator: "; ")
    }
}
