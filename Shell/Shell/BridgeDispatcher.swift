import Foundation
import WebKit

typealias BridgeHandler = @MainActor ([String: Any]) async throws -> Any?
typealias Registry = [String: BridgeHandler]

protocol Bridge {
    var permissions: [SystemPermission] { get }
    var freeMethods: Set<String> { get }
    var whenRefused: [String: Any] { get }
    func register(_ r: inout Registry)
}

extension Bridge {
    var freeMethods: Set<String> { [] }
    var whenRefused: [String: Any] { [:] }
}

struct BridgeError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

final class BridgeDispatcher: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "bridge"

    static let bridges: [Bridge] = [ShellBridge(), DeviceBridge(), PhotosBridge(), PitchBridge(), PrefsBridge(), StoreBridge(), SpeechBridge()]

    private struct Method {
        let handler: BridgeHandler
        let permissions: [SystemPermission]
        let whenRefused: Any?
    }

    private var methods: [String: Method] = [:]

    override init() {
        super.init()
        for b in Self.bridges {
            var own: Registry = [:]
            b.register(&own)
            for (name, handler) in own {
                methods[name] = Method(handler: handler, permissions: b.freeMethods.contains(name) ? [] : b.permissions,
                                       whenRefused: b.whenRefused[name])
            }
        }
    }

    func userContentController(_ controller: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        let caller = message.webView.map(Grants.caller)
        Task { @MainActor in
            let (value, error) = await self.handle(message, caller: caller)
            replyHandler(value, error)
        }
    }

    private func handle(_ message: WKScriptMessage, caller: Grants.Caller?) async -> (Any?, String?) {
        guard let caller else { return (nil, "origin not allowed") }
        guard let body = message.body as? [String: Any],
              let method = body["method"] as? String else {
            return (nil, "bad message")
        }
        guard message.frameInfo.isMainFrame else { return (nil, "origin not allowed") }
        let origin = message.frameInfo.securityOrigin
        let proto = origin.protocol.lowercased()
        let host = origin.host.lowercased()
        let isLocal = proto == "yolo" && AppOrigin.isKnown(host: host)
        let server = Settings.serverURL
        let isServer = proto == server.scheme?.lowercased() && host == server.host?.lowercased()
        let isErrorPage = !isLocal && !isServer
        if isErrorPage {
            guard host.isEmpty, proto != "yolo", method.hasPrefix("shell.") else {
                return (nil, "origin not allowed")
            }
        } else {
            guard caller.origin == Grants.originKey(scheme: proto, host: host, port: origin.port) else {
                return (nil, "origin not allowed")
            }
        }
        let launcher = caller.launcher
        if method == "shell.hostToken", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.attachScreen", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.appChanged" || method == "shell.reloadApp", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.saveBrief", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.welcome", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.setAppearance", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.pair", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.permissions", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.approveMerge", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.unlockYolo", !launcher {
            return (nil, "not the launcher")
        }
        if method == "shell.setServer", !launcher, !isErrorPage {
            return (nil, "not the launcher")
        }
        var params = body["params"] as? [String: Any] ?? [:]
        guard let known = methods[method] else {
            return (nil, "unknown method \(method)")
        }
        params.removeValue(forKey: PreviewCopy.key)
        params.removeValue(forKey: Grants.callerKey)
        if !launcher && !isErrorPage {
            let area = Grants.area(of: method)
            guard let app = caller.app, await caller.allows(area) else {
                return (nil, "not granted: \(area)")
            }
            params[Grants.callerKey] = app
            if PreviewData.areas.contains(area) {
                do {
                    if let copy = try await caller.previewCopy() { params[PreviewCopy.key] = copy }
                } catch {
                    return (nil, (error as? BridgeError)?.message ?? error.localizedDescription)
                }
            }
        }
        for permission in known.permissions {
            switch await caller.ask(permission) {
            case .allowed: continue
            case .refused: return known.whenRefused.map { ($0, nil) } ?? (nil, permission.refusal)
            case .unasked: return (nil, "busy")
            }
        }
        do {
            let value = try await known.handler(params)
            return (value ?? NSNull(), nil)
        } catch {
            return (nil, (error as? BridgeError)?.message ?? error.localizedDescription)
        }
    }
}
