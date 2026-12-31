import Foundation
import WebKit

enum AppOrigin {
    static let launcherHost = "local"
    static let home = URL(string: "yolo://local/")!

    private static let hostPattern = try! NSRegularExpression(pattern: "\\A([a-z0-9-]+)\\.yolo\\.home\\.arpa\\z")
    private static let pathPattern = try! NSRegularExpression(pattern: "\\A/a/([a-z0-9-]+)(/|\\z)")

    static func host(of app: String) -> String { "\(app).yolo.home.arpa" }

    static func url(of app: String) -> URL? {
        URL(string: "yolo://\(host(of: app))/a/\(app)/")
    }

    static func app(host: String?) -> String? {
        host.flatMap { firstGroup(hostPattern, in: $0) }
    }

    static func isKnown(host: String?) -> Bool {
        host == launcherHost || app(host: host) != nil
    }

    static func moved(_ url: URL) -> URL? {
        guard url.scheme?.lowercased() == "yolo",
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return nil }
        let path = url.path(percentEncoded: false)
        let host: String
        var slash = false
        if let app = firstGroup(pathPattern, in: path) {
            host = self.host(of: app)
            slash = path == "/a/\(app)"
        } else if path.isEmpty || path == "/" || path == "/index.html" {
            host = launcherHost
        } else {
            return nil
        }
        guard slash || url.host != host else { return nil }
        if slash { parts.percentEncodedPath += "/" }
        parts.host = host
        return parts.url
    }

    private static func firstGroup(_ re: NSRegularExpression, in text: String) -> String? {
        guard let m = re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let r = Range(m.range(at: 1), in: text) else { return nil }
        return String(text[r])
    }
}

@MainActor
final class StorageMove {
    private static let doneKey = "storageMoved"
    private var script: WKUserScript?
    private var app: String?

    static func isDone(_ app: String) -> Bool {
        (UserDefaults.standard.stringArray(forKey: doneKey) ?? []).contains(app)
    }

    nonisolated static func owner(of key: String, among apps: Set<String>) -> String? {
        apps.filter { key.hasPrefix("\($0).") || key.hasPrefix("yolo-\($0)-") }.max { $0.count < $1.count }
    }

    func prepare(_ app: String, from launcher: WKWebView, apps: Set<String>) async -> Bool {
        #if YOLO_UITEST
        if let old = UITestLaunch.oldStorage {
            await WKWebsiteDataStore.default().removeData(ofTypes: [WKWebsiteDataTypeLocalStorage], modifiedSince: .distantPast)
            _ = try? await launcher.evaluateJavaScript("Object.assign(localStorage, \(old)); true", contentWorld: .defaultClient)
        }
        #endif
        let read = try? await launcher.evaluateJavaScript(
            "location.origin === 'yolo://local' ? Object.fromEntries(Object.entries(localStorage)) : null",
            contentWorld: .defaultClient)
        clear(launcher)
        guard let saved = read as? [String: String] else { return false }
        let own = saved.filter { Self.owner(of: $0.key, among: apps.union([app])) == app }
        self.app = app
        guard !own.isEmpty, let data = try? JSONSerialization.data(withJSONObject: own) else { return true }
        let source = """
        if (location.protocol === 'yolo:' && location.host === '\(AppOrigin.host(of: app))') {
          for (const [k, v] of Object.entries(\(String(decoding: data, as: UTF8.self)))) {
            if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
          }
        }
        """
        let script = WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient)
        launcher.configuration.userContentController.addUserScript(script)
        self.script = script
        return true
    }

    func finished(_ webView: WKWebView) {
        guard let app, let url = webView.url, url.scheme == "yolo", url.host == AppOrigin.host(of: app) else { return }
        let done = UserDefaults.standard.stringArray(forKey: Self.doneKey) ?? []
        if !done.contains(app) { UserDefaults.standard.set(done + [app], forKey: Self.doneKey) }
        clear(webView)
    }

    private func clear(_ webView: WKWebView) {
        app = nil
        guard let script else { return }
        self.script = nil
        let content = webView.configuration.userContentController
        let kept = content.userScripts.filter { $0 !== script }
        content.removeAllUserScripts()
        kept.forEach(content.addUserScript)
    }
}
