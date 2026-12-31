import Foundation

enum ErrorPage {
    enum Mode: String { case welcome, error }

    private static let marker = "const STATE = null;"

    private static let template: String? = {
        guard let url = Bundle.main.url(forResource: "firstrun", withExtension: "html") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }()

    static func html(mode: Mode, message: String = "", url: URL? = nil, home: Bool = false) -> String {
        let state: [String: Any] = [
            "mode": mode.rawValue,
            "message": message,
            "home": home,
            "server": Settings.serverURL.absoluteString,
            "url": (url ?? Settings.serverURL).absoluteString,
        ]
        guard let template, template.contains(marker) else { return fallback(message) }
        return template.replacingOccurrences(of: marker, with: "const STATE = \(json(state));")
    }

    static func describe(_ error: Error) -> String {
        let ns = error as NSError
        guard ns.domain == NSURLErrorDomain else { return error.localizedDescription }
        return "\(error.localizedDescription) (\(ns.code))"
    }

    private static func fallback(_ message: String) -> String {
        """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
        <meta name="color-scheme" content="light dark">
        <style>html,body{margin:0;background:#f5f4f0;color:#1c1c1e;font:16px -apple-system,sans-serif}
        @media (prefers-color-scheme:dark){html,body{background:#000;color:#e6e6e6}}
        p{padding:96px 24px}</style></head>
        <body><p id="msg"></p><script>
        const msg = document.getElementById('msg');
        msg.textContent = \(jsString(message));
        window.yoloExit = () => {};
        window.yoloFail = (m) => { msg.textContent = m; };
        </script></body></html>
        """
    }

    private static func json(_ value: Any) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: value)) ?? Data("null".utf8)
        return String(decoding: data, as: UTF8.self).replacingOccurrences(of: "<", with: "\\u003c")
    }

    static func jsString(_ s: String) -> String {
        let arr = json([s])
        return String(arr.dropFirst().dropLast())
    }
}
