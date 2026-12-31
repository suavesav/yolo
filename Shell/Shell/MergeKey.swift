import CryptoKit
import Foundation
import LocalAuthentication
import Security

enum MergeKey {
    struct Fresh {
        let stored: Data
        let publicKey: String
    }

    private static let slot = KeychainSlot(service: "yolo.merge")

    static func has(_ server: URL) -> Bool { slot.get(server) != nil }

    @discardableResult
    static func keep(_ fresh: Fresh?, for server: URL) -> Bool {
        guard let fresh else {
            slot.remove(server)
            return false
        }
        return slot.set(fresh.stored, for: server, accessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly)
    }

    static func remove(_ server: URL) { slot.remove(server) }

    static func removeAll() { slot.removeAll() }

    #if YOLO_UITEST
    static func missing(to purpose: String) -> String { "Pair this phone again to \(purpose)" }
    static var unlockName: String { "Face ID" }

    static func make() -> Fresh? {
        let key = P256.Signing.PrivateKey()
        return Fresh(stored: key.rawRepresentation, publicKey: key.publicKey.x963Representation.base64EncodedString())
    }

    static func sign(_ text: String, server: URL, to purpose: String, reason: String) async throws -> String {
        guard let stored = slot.get(server) else { throw BridgeError(missing(to: purpose)) }
        return try P256.Signing.PrivateKey(rawRepresentation: stored)
            .signature(for: Data(text.utf8)).derRepresentation.base64EncodedString()
    }
    #else
    static func missing(to purpose: String) -> String {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
            ? "Pair this phone again to \(purpose)"
            : "Set up Face ID, then pair this phone again"
    }

    static var unlockName: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        return context.biometryType == .touchID ? "Touch ID" : "Face ID"
    }

    private static func access() -> SecAccessControl? {
        SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                                        [.privateKeyUsage, .biometryCurrentSet], nil)
    }

    static func make() -> Fresh? {
        guard SecureEnclave.isAvailable, let access = access(),
              let key = try? SecureEnclave.P256.Signing.PrivateKey(accessControl: access) else { return nil }
        return Fresh(stored: key.dataRepresentation, publicKey: key.publicKey.x963Representation.base64EncodedString())
    }

    static func sign(_ text: String, server: URL, to purpose: String, reason: String) async throws -> String {
        guard let stored = slot.get(server), let access = access() else { throw BridgeError(missing(to: purpose)) }
        let context = LAContext()
        context.localizedFallbackTitle = ""
        do {
            _ = try await context.evaluateAccessControl(access, operation: .useKeySign, localizedReason: reason)
        } catch let error as LAError {
            switch error.code {
            case .userCancel, .systemCancel, .appCancel: throw BridgeError(MergeApproval.cancelled)
            case .biometryNotAvailable: throw BridgeError("Allow Face ID for Yolo in the iPhone's Settings")
            case .biometryNotEnrolled, .passcodeNotSet: throw BridgeError("Set up Face ID, then pair this phone again")
            case .biometryLockout: throw BridgeError("Face ID is locked. Unlock the phone with its passcode")
            default: throw BridgeError(error.localizedDescription)
            }
        }
        do {
            let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: stored, authenticationContext: context)
            return try key.signature(for: Data(text.utf8)).derRepresentation.base64EncodedString()
        } catch {
            throw BridgeError("Face ID changed on this phone. Pair it again")
        }
    }
    #endif
}
