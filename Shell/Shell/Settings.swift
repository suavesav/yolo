import Foundation

enum Settings {
    private static let serverKey = "serverURL"
    private static let defaultServer: URL = {
        if let s = Bundle.main.object(forInfoDictionaryKey: "YoloServer") as? String, let url = parseServer(s) {
            return url
        }
        return URL(string: "http://localhost:4790/")!
    }()

    static var serverURL: URL {
        get {
            #if YOLO_UITEST
            if let url = UITestLaunch.server { return url }
            #endif
            guard let s = UserDefaults.standard.string(forKey: serverKey), let url = parseServer(s),
                  url.host?.lowercased() == defaultServer.host?.lowercased() else { return defaultServer }
            return url
        }
        set { UserDefaults.standard.set(newValue.absoluteString, forKey: serverKey) }
    }

    static var shellVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    static func parseServer(_ s: String) -> URL? {
        guard var parts = URLComponents(string: s.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil else { return nil }
        if parts.port == nil { parts.port = hostPort }
        if let url = parts.url, isSecure(url) { return url }
        parts.scheme = "https"
        return parts.url
    }

    private static let hostPort = 4790

    static func isSecure(_ url: URL) -> Bool {
        switch url.scheme?.lowercased() {
        case "https": return true
        #if targetEnvironment(simulator)
        case "http": return url.host == "localhost" || url.host == "127.0.0.1"
        #endif
        default: return false
        }
    }

    static func port(_ url: URL) -> Int {
        url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80)
    }

    static func checkServer(_ url: URL) throws {
        let own = serverURL.host ?? ""
        guard url.host?.lowercased() == own.lowercased() else {
            throw BridgeError("This app only connects to \(own). For another Mac, install the app from it")
        }
    }

    static func origin(_ url: URL) -> String {
        let port = url.port.map { ":\($0)" } ?? ""
        return "\(url.scheme ?? "")://\(url.host ?? "")\(port)"
    }
}
