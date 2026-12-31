import UIKit

struct UnlockRequest: Decodable {
    let messages: Int
    let nonce: String

    static let prefix = "yolo unlock v1\n"

    static func read(_ text: String, nonce: String) -> UnlockRequest? {
        guard text.hasPrefix(prefix),
              let read = try? JSONDecoder().decode(UnlockRequest.self, from: Data(text.dropFirst(prefix.count).utf8)),
              read.messages == 1, read.nonce == nonce else { return nil }
        return read
    }
}

@MainActor
enum EditUnlock {
    private static let purpose = "change Yolo"
    private static let reason = "Make changes to Yolo"
    private static var asking = false

    static func ask(appsInside: Bool) async throws -> [String: Any] {
        guard !asking else { throw BridgeError("busy") }
        asking = true
        defer { asking = false }
        let server = Settings.serverURL
        guard MergeKey.has(server) else { throw BridgeError(MergeKey.missing(to: purpose)) }
        guard let shell = ShellViewController.shared else { throw BridgeError("no shell") }
        var unlock: [String: Any] = [:]
        let signature: String = try await withCheckedThrowingContinuation { cont in
            let sheet = UnlockViewController(
                appsInside: appsInside,
                sign: {
                    let (text, nonce, seconds) = try await issue()
                    let signature = try await MergeKey.sign(text, server: server, to: purpose, reason: reason)
                    unlock = ["nonce": nonce, "seconds": seconds]
                    return signature
                },
                done: { cont.resume(with: $0) })
            if !shell.presentOnTop(sheet) { sheet.finish(.failure(BridgeError("busy"))) }
        }
        guard server == Settings.serverURL else { throw BridgeError(MergeApproval.cancelled) }
        unlock["signature"] = signature
        return unlock
    }

    private static func issue() async throws -> (text: String, nonce: String, seconds: Int) {
        let (status, reply) = try await HostAPI.exchange("api/unlock", method: "POST", body: Data("{}".utf8),
                                                         type: "application/json", shell: true)
        if status == 409, reply?["error"] as? String == "no key" { throw BridgeError(MergeKey.missing(to: purpose)) }
        let asked = try HostAPI.accepted(status, reply)
        guard let text = asked["text"] as? String, let nonce = asked["nonce"] as? String,
              let seconds = asked["seconds"] as? Int, UnlockRequest.read(text, nonce: nonce) != nil else {
            throw BridgeError("bad reply")
        }
        return (text, nonce, seconds)
    }
}

final class UnlockViewController: SignSheet {
    private static let risk = "A bad change can break Yolo and you may need your computer to fix it. This also might make installing new versions of Yolo a bit harder."
    private let why: String

    init(appsInside: Bool, sign: @escaping @MainActor () async throws -> String,
         done: @escaping (Result<String, Error>) -> Void) {
        why = (appsInside
            ? "Your apps are still part of Yolo until you finish the update on your Mac. "
            : "This isn't one of your apps. ") + Self.risk
        super.init(heading: "Make Changes to Yolo", action: "Unlock with \(MergeKey.unlockName)",
                   fitsContent: true, sign: sign, done: done)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func fill(_ list: UIStackView) {
        list.addArrangedSubview(label(why, size: 15, color: Appearance.ink))
    }
}
