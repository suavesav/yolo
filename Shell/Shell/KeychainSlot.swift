import Foundation
import Security

struct KeychainSlot {
    let service: String

    private func account(_ server: URL) -> String { "http://\(server.host ?? ""):\(Settings.port(server))".lowercased() }

    #if YOLO_UITEST
    private static var held: [String: Data] = [:]

    private func name(_ server: URL) -> String { "\(service) \(account(server))" }

    func get(_ server: URL) -> Data? { Self.held[name(server)] }

    func set(_ value: Data, for server: URL, accessible: CFString) -> Bool {
        Self.held[name(server)] = value
        return true
    }

    func remove(_ server: URL) { Self.held[name(server)] = nil }

    func removeAll() { Self.held = Self.held.filter { !$0.key.hasPrefix("\(service) ") } }
    #else
    private var all: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
        ]
    }

    private func query(_ server: URL) -> [String: Any] {
        var q = all
        q[kSecAttrAccount as String] = account(server)
        return q
    }

    func get(_ server: URL) -> Data? {
        var q = query(server)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    func set(_ value: Data, for server: URL, accessible: CFString) -> Bool {
        remove(server)
        var q = query(server)
        q[kSecValueData as String] = value
        q[kSecAttrAccessible as String] = accessible
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    func remove(_ server: URL) { SecItemDelete(query(server) as CFDictionary) }

    func removeAll() { SecItemDelete(all as CFDictionary) }
    #endif
}
