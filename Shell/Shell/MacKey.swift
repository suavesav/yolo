import Foundation
import Security

enum MacKey {
    static let refused = "This is not your Mac"
    static let missing = "This app has no key for your Mac"

    static let installed: Data? = (Bundle.main.object(forInfoDictionaryKey: "YoloKey") as? String)
        .flatMap { Data(base64Encoded: $0) }
        .flatMap { $0.count == 65 ? $0 : nil }

    static var refusal: String { installed == nil ? missing : refused }

    static func answer(_ challenge: URLAuthenticationChallenge) -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust, holds(trust) else {
            return (.cancelAuthenticationChallenge, nil)
        }
        return (.useCredential, URLCredential(trust: trust))
    }

    static func guards(_ space: URLProtectionSpace, server: URL) -> Bool {
        space.authenticationMethod == NSURLAuthenticationMethodServerTrust
            && space.host.lowercased() == server.host?.lowercased()
            && space.port == Settings.port(server)
    }

    private static func holds(_ trust: SecTrust) -> Bool {
        guard let installed,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              let key = SecCertificateCopyKey(leaf),
              let point = SecKeyCopyExternalRepresentation(key, nil) as Data? else { return false }
        return point == installed
    }
}
