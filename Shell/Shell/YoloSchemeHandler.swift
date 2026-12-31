import Foundation
import WebKit

final class YoloSchemeHandler: NSObject, WKURLSchemeHandler {
    private static let types: [String: String] = [
        "html": "text/html; charset=utf-8",
        "js": "text/javascript; charset=utf-8",
        "mjs": "text/javascript; charset=utf-8",
        "css": "text/css; charset=utf-8",
        "json": "application/json; charset=utf-8",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
        "svg": "image/svg+xml",
        "webp": "image/webp",
        "mp4": "video/mp4",
        "wasm": "application/wasm",
        "woff2": "font/woff2",
        "ico": "image/x-icon",
        "txt": "text/plain; charset=utf-8",
        "webmanifest": "application/manifest+json",
    ]

    private var live: Set<ObjectIdentifier> = []

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url
        guard let url, let rel = Self.relativePath(url) else {
            respond(task, url: url ?? AppOrigin.home, data: nil, type: nil)
            return
        }
        let root = LocalApps.shared.current
        let file = root.appendingPathComponent(rel)
        let type = rel == "api/apps"
            ? "application/json; charset=utf-8"
            : Self.types[(rel as NSString).pathExtension.lowercased()] ?? "application/octet-stream"
        let key = ObjectIdentifier(task)
        live.insert(key)
        DispatchQueue.global(qos: .userInitiated).async {
            let policy = Self.appPolicy(rel, root: root) ?? Self.launcherPolicy(rel, root: root)
            var isDir: ObjCBool = false
            let exists = FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir)
            let page = exists && isDir.boolValue ? Self.slashRedirect(url) : nil
            let data = page.map { Data($0.utf8) } ?? (try? Data(contentsOf: file))
            DispatchQueue.main.async {
                guard self.live.remove(key) != nil else { return }
                self.respond(task, url: url, data: data, type: page == nil ? type : Self.types["html"], policy: policy)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        live.remove(ObjectIdentifier(task))
    }

    private static func slashRedirect(_ url: URL) -> String? {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        var target = comps.percentEncodedPath + "/"
        if let q = comps.percentEncodedQuery { target += "?" + q }
        let attr = target.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        return "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"refresh\" content=\"0;url=\(attr)\">"
    }

    private static func relativePath(_ url: URL) -> String? {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        var encoded = comps.percentEncodedPath
        if encoded.isEmpty || encoded.hasSuffix("/") { encoded += "index.html" }
        guard encoded.hasPrefix("/") else { return nil }
        let segments = encoded.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
        var parts: [String] = []
        for s in segments {
            guard let d = s.removingPercentEncoding, !d.contains("/") else { return nil }
            parts.append(d)
        }
        let path = parts.joined(separator: "/")
        guard LocalApps.isSafe(path), !LocalApps.isHidden(path), serves(path, host: url.host) else { return nil }
        return path
    }

    private static func serves(_ path: String, host: String?) -> Bool {
        if let app = AppOrigin.app(host: host) { return path.hasPrefix("a/\(app)/") }
        guard host == AppOrigin.launcherHost else { return false }
        guard path.lowercased().hasPrefix("a/") else { return true }
        return types[(path as NSString).pathExtension.lowercased()]?.hasPrefix("image/") == true
    }

    private static func appPolicy(_ rel: String, root: URL) -> String? {
        let parts = rel.split(separator: "/", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].lowercased() == "a", !parts[1].isEmpty else { return nil }
        let manifest = root.appendingPathComponent("a/\(parts[1])/manifest.json")
        return Grants.policy(hosts: Grants.hosts(try? Data(contentsOf: manifest)))
    }

    private static func launcherPolicy(_ rel: String, root: URL) -> String? {
        guard rel.lowercased() == "index.html",
              FileManager.default.fileExists(atPath: root.appendingPathComponent("launcher/launcher.js").path) else { return nil }
        return Grants.launcherPolicy
    }

    private func respond(_ task: WKURLSchemeTask, url: URL, data: Data?, type: String?, policy: String? = nil) {
        #if YOLO_UITEST
        if data == nil { ShellLog.scheme("yolo", status: 404, url: url) }
        #endif
        let body = data ?? Data()
        var headers = ["Content-Length": "\(body.count)", "Cache-Control": "no-store"]
        if data != nil, let type { headers["Content-Type"] = type }
        if let policy { headers["Content-Security-Policy"] = policy }
        let response = HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200,
                                       httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        if !body.isEmpty { task.didReceive(body) }
        task.didFinish()
    }
}
