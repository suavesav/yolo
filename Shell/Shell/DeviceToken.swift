import Foundation
import Security

enum DeviceToken {
    private static let slot = KeychainSlot(service: "yolo.device")

    static func get(_ server: URL) -> String? {
        guard let data = slot.get(server), let token = String(data: data, encoding: .utf8), !token.isEmpty else { return nil }
        return token
    }

    @discardableResult
    static func set(_ token: String, for server: URL) -> Bool {
        slot.set(Data(token.utf8), for: server, accessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly)
    }

    static func remove(_ server: URL) {
        slot.remove(server)
        MergeKey.remove(server)
    }

    static func removeAll() {
        slot.removeAll()
        MergeKey.removeAll()
    }

    private static let installedKey = "installed"

    static func forgetOnFreshInstall(synced: Bool, defaults: UserDefaults = .standard) {
        guard !defaults.bool(forKey: installedKey) else { return }
        defaults.set(true, forKey: installedKey)
        if !synced { removeAll() }
    }
}
