#if YOLO_UITEST
import Foundation
import os
import WebKit

enum ShellLog {
    static let subsystem = "yolo.shell"
    private static let logger = Logger(subsystem: subsystem, category: "shell")
    private static let maxLength = 600
    private static let consoleLevels: Set<String> = ["log", "info", "warn", "error", "jserror", "rejection", "capped"]
    static let pageCut = 2000

    static func syncStarted(_ server: URL) { write("sync start \(place(server))") }
    static func syncEnded(changed: Int) { write("sync end ok changed=\(changed)") }
    static func syncFailed(_ error: Error) { write("sync end error: \(describe(error))", error: true) }

    static func bridge(_ method: String, error: String?) {
        if let error { write("bridge \(method) error: \(error)", error: true) } else { write("bridge \(method) ok") }
    }

    static func scheme(_ name: String, status: Int, url: URL?) {
        write("scheme \(name) \(status)\(url.map { " " + place($0) } ?? "")", error: true)
    }

    static func loadFailed(_ stage: String, view: String, _ error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }
        let failing = (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL
        write("page \(view) \(stage) failed: \(describe(error))\(failing.map { " at " + place($0) } ?? "")", error: true)
    }

    static func committed(view: String, _ url: URL?) { write("page \(view) commit \(place(url))") }
    static func historyRefused(view: String, _ url: URL?) { write("page \(view) navigation refused \(place(url))") }

    static func hostRefused() { write("host refused: not the key of this app", error: true) }

    static func processGone(view: String) { write("page \(view) web content process ended", error: true) }

    static func console(level: String, text: String, page: URL?) {
        guard consoleLevels.contains(level) else { return }
        var text = text
        if text.count >= pageCut {
            text = text.replacingOccurrences(of: #"[A-Za-z0-9_-]+$"#, with: "", options: .regularExpression)
        }
        write("console \(level) \(place(page)): \(text)", error: level != "log" && level != "info")
    }

    static func install(on content: WKUserContentController) {
        content.add(ConsoleLog(), contentWorld: .page, name: ConsoleLog.name)
        content.addUserScript(WKUserScript(source: ConsoleLog.script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    static func methodName(_ message: Any) -> String {
        guard let named = (message as? [String: Any])?["method"] as? String else { return "?" }
        let kept = named.unicodeScalars.prefix(64).filter {
            ($0.isASCII && CharacterSet.alphanumerics.contains($0)) || $0 == "." || $0 == "_" || $0 == "-"
        }
        return kept.isEmpty ? "?" : String(String.UnicodeScalarView(kept))
    }

    static func place(_ url: URL?) -> String {
        guard let url, var c = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return "-" }
        c.user = nil
        c.password = nil
        c.query = nil
        c.fragment = nil
        return c.string ?? "-"
    }

    private static func describe(_ error: Error) -> String {
        let ns = error as NSError
        return "\(ns.domain) \(ns.code) \(ns.localizedDescription)"
    }

    static func clean(_ text: String) -> String {
        var s = text
        if let secret = UITestLaunch.token, !secret.isEmpty { s = s.replacingOccurrences(of: secret, with: "<redacted>") }
        let rules: [(String, String)] = [
            (#"([A-Za-z][A-Za-z0-9+.-]*://[^\s?#"'<>]*)[?#][^\s"'<>]*"#, "$1"),
            (#"\?[^\s"'<>]*=[^\s"'<>]*"#, ""),
            (#"[A-Za-z0-9_-]{24,}"#, "<long>"),
            (#"\s+"#, " "),
        ]
        for (pattern, with) in rules {
            s = s.replacingOccurrences(of: pattern, with: with, options: .regularExpression)
        }
        return String(s.prefix(maxLength))
    }

    private static func write(_ text: String, error: Bool = false) {
        let line = clean(text)
        if error {
            logger.error("\(line, privacy: .public)")
        } else {
            logger.notice("\(line, privacy: .public)")
        }
    }
}

final class LoggedBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let inner: WKScriptMessageHandlerWithReply

    init(_ inner: WKScriptMessageHandlerWithReply) {
        self.inner = inner
        super.init()
    }

    func userContentController(_ controller: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        let method = ShellLog.methodName(message.body)
        inner.userContentController(controller, didReceive: message) { value, error in
            ShellLog.bridge(method, error: error)
            replyHandler(value, error)
        }
    }
}

final class ConsoleLog: NSObject, WKScriptMessageHandler {
    static let name = "shellLog"

    static let script = #"""
    (() => {
      const h = window.webkit?.messageHandlers?.shellLog;
      if (!h) return;
      const left = { console: 200, error: 50 };
      const show = (a) => {
        try { return a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : JSON.stringify(a); } catch { return String(a); }
      };
      const send = (level, parts) => {
        const kind = level === 'jserror' || level === 'rejection' ? 'error' : 'console';
        if (left[kind] <= 0) return;
        left[kind]--;
        try {
          h.postMessage({ level, text: parts.map(show).join(' ').slice(0, 2000) });
          if (left[kind] === 0) h.postMessage({ level: 'capped', text: kind });
        } catch {}
      };
      for (const level of ['log', 'info', 'warn', 'error']) {
        const was = console[level];
        console[level] = (...a) => { send(level, a); return was.apply(console, a); };
      }
      addEventListener('error', (e) => send('jserror', [`${e.message} at ${e.filename || ''}:${e.lineno || 0}`]));
      addEventListener('unhandledrejection', (e) => send('rejection', [e.reason]));
    })();
    """#

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let sent = message.body as? [String: Any],
              let level = sent["level"] as? String, let text = sent["text"] as? String else { return }
        ShellLog.console(level: level, text: text, page: message.frameInfo.request.url)
    }
}
#endif
