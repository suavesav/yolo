import Foundation
import UIKit

struct ShellBridge: Bridge {
    let permissions: [SystemPermission] = []

    func register(_ r: inout Registry) {
        r["shell.reload"] = { _ in
            ShellViewController.shared?.reloadFront()
            return ["ok": true]
        }
        r["shell.closeLog"] = { _ in
            ["closed": ShellViewController.shared?.closeLog() ?? false]
        }
        r["shell.appChanged"] = { _ in
            ["changed": ShellViewController.shared?.appChanged ?? false]
        }
        r["shell.reloadApp"] = { _ in
            ["reloaded": ShellViewController.shared?.reloadApp() ?? false]
        }
        r["shell.welcome"] = { _ in
            ShellViewController.shared?.showWelcome()
            return ["ok": true]
        }
        r["shell.getAppearance"] = { _ in
            ["mode": Appearance.current.rawValue]
        }
        r["shell.setAppearance"] = { params in
            guard let s = params["mode"] as? String, let mode = Appearance(rawValue: s) else {
                throw BridgeError("bad mode")
            }
            Appearance.current = mode
            return ["mode": mode.rawValue]
        }
        r["shell.pair"] = { _ in
            guard let vc = ShellViewController.shared else { throw BridgeError("no shell") }
            guard vc.askToPairFromLauncher() else { throw BridgeError("busy") }
            return ["ok": true]
        }
        r["shell.permissions"] = { _ in
            guard PermissionGate.showList() else { throw BridgeError("busy") }
            return ["ok": true]
        }
        r["shell.approveMerge"] = { params in
            guard let id = params["id"] as? String else { throw BridgeError("bad build") }
            try await MergeApproval.approve(id)
            return ["ok": true]
        }
        r["shell.unlockYolo"] = { params in
            try await EditUnlock.ask(appsInside: params["apps"] as? Bool ?? false)
        }
        r["shell.getServer"] = { _ in
            ["url": Settings.serverURL.absoluteString]
        }
        r["shell.hostToken"] = { params in
            let refresh = params["refresh"] as? Bool ?? false
            guard let token = await LocalApps.shared.hostToken(refresh: refresh) else { throw BridgeError("no host token") }
            return ["token": token]
        }
        r["shell.attachScreen"] = { _ in
            guard let webView = ShellViewController.shared?.webView else { throw BridgeError("no shell") }
            let image: UIImage = try await withCheckedThrowingContinuation { cont in
                webView.takeSnapshot(with: nil) { image, _ in
                    if let image { cont.resume(returning: image) } else { cont.resume(throwing: BridgeError("snapshot failed")) }
                }
            }
            guard let jpeg = Self.jpeg(image) else { throw BridgeError("snapshot failed") }
            let reply = try await HostAPI.post("api/attach", body: jpeg, type: "image/jpeg")
            guard let id = reply["id"] as? String, !id.isEmpty else { throw BridgeError("bad reply") }
            return ["id": id]
        }
        r["shell.saveBrief"] = { params in
            guard let owner = params["owner"] as? String, let base = params["base"] as? String else {
                throw BridgeError("bad params")
            }
            let body = try JSONSerialization.data(withJSONObject: ["owner": owner, "base": base])
            let (status, reply) = try await HostAPI.exchange("api/brief", method: "PUT", body: body,
                                                             type: "application/json", shell: true)
            return ["status": status, "body": reply ?? [:]]
        }
        r["shell.setServer"] = { params in
            guard let s = params["url"] as? String, let url = Settings.parseServer(s) else {
                throw BridgeError("bad url")
            }
            guard let vc = ShellViewController.shared else { throw BridgeError("no shell") }
            guard try await vc.confirmServer(url) else { throw BridgeError("cancelled") }
            try await vc.changeServer(url)
            return ["url": url.absoluteString]
        }
        r["shell.sync"] = { _ in
            let changed = try await LocalApps.shared.syncAfresh(event: false)
            return ["changed": changed, "at": LocalApps.shared.lastSync ?? ""]
        }
        r["shell.status"] = { _ in
            let s = LocalApps.shared.status()
            return [
                "server": s.server,
                "lastSync": s.lastSync.map { $0 as Any } ?? NSNull(),
                "files": s.fileCount,
                "pending": s.pending,
                "paired": DeviceToken.get(Settings.serverURL) != nil,
                "needsPair": LocalApps.shared.needsPairing,
                "asksPerApp": true,
            ]
        }
    }

    @MainActor private static func jpeg(_ image: UIImage) -> Data? {
        let px = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let longest = max(px.width, px.height)
        guard longest > 0 else { return nil }
        let k = min(1, 1600 / longest)
        let size = CGSize(width: (px.width * k).rounded(), height: (px.height * k).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let scaled = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        return scaled.jpegData(compressionQuality: 0.8)
    }
}
