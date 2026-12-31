import Foundation
import UIKit

struct MergeRequest: Decodable {
    struct File: Decodable {
        let path: String
        let add: Int
        let del: Int
        let binary: Bool?
    }

    let id: String
    let head: String
    let request: String
    let files: [File]
    let more: Int
    let nonce: String

    static let prefix = "yolo merge v1\n"

    static func read(_ text: String, build: String, nonce: String) -> MergeRequest? {
        guard text.hasPrefix(prefix),
              let read = try? JSONDecoder().decode(MergeRequest.self, from: Data(text.dropFirst(prefix.count).utf8)),
              read.id == build, read.nonce == nonce, !read.files.isEmpty else { return nil }
        return read
    }
}

@MainActor
enum MergeApproval {
    nonisolated static let cancelled = "cancelled"
    private static let purpose = "merge changes to yolo"
    private static let reason = "Merge a change to yolo"
    private static var asking = false

    static func isBuildID(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 100 && id.allSatisfy { $0.isASCII && ($0.isLowercase || $0.isNumber || $0 == "-") }
    }

    static func merge(_ build: String) async throws {
        guard isBuildID(build) else { throw BridgeError("bad build") }
        let path = "api/build/\(build)/merge"
        let (status, reply) = try await HostAPI.exchange(path, method: "POST", body: Data("{}".utf8),
                                                         type: "application/json", shell: false, timeout: 600)
        guard status == 409, reply?["approve"] as? Bool == true else {
            _ = try HostAPI.accepted(status, reply)
            return
        }
        try await approve(build)
    }

    static func approve(_ build: String) async throws {
        guard isBuildID(build) else { throw BridgeError("bad build") }
        guard !asking else { throw BridgeError("busy") }
        asking = true
        defer { asking = false }
        let server = Settings.serverURL
        let (status, reply) = try await HostAPI.exchange("api/build/\(build)/approval", method: "POST", body: Data("{}".utf8),
                                                         type: "application/json", shell: true)
        if status == 409, reply?["error"] as? String == "no key" { throw BridgeError(MergeKey.missing(to: purpose)) }
        let asked = try HostAPI.accepted(status, reply)
        var body: [String: Any] = [:]
        if asked["needed"] as? Bool != false {
            guard let text = asked["text"] as? String, let nonce = asked["nonce"] as? String,
                  let request = MergeRequest.read(text, build: build, nonce: nonce) else { throw BridgeError("bad reply") }
            guard MergeKey.has(server) else { throw BridgeError(MergeKey.missing(to: purpose)) }
            let signature = try await signature(for: request, text: text, server: server)
            guard server == Settings.serverURL else { throw BridgeError(cancelled) }
            body = ["approval": ["nonce": nonce, "signature": signature]]
        }
        _ = try await HostAPI.post("api/build/\(build)/merge", json: body, timeout: 600)
    }

    private static func signature(for request: MergeRequest, text: String, server: URL) async throws -> String {
        guard let shell = ShellViewController.shared else { throw BridgeError("no shell") }
        return try await withCheckedThrowingContinuation { cont in
            let sheet = ApproveViewController(
                request: request,
                sign: { try await MergeKey.sign(text, server: server, to: purpose, reason: reason) },
                done: { cont.resume(with: $0) })
            if !shell.presentOnTop(sheet) { sheet.finish(.failure(BridgeError("busy"))) }
        }
    }
}
