import Foundation

enum SyncLimits {
    static let manifestBytes = 4 * 1024 * 1024
    static let files = 5000
    static let fileBytes = 50 * 1024 * 1024
    static let totalBytes = 500 * 1024 * 1024

    static func check(_ entries: [LocalApps.Entry]) throws {
        guard entries.count <= files else { throw BridgeError("manifest lists \(entries.count) files, over \(files)") }
        var total = 0
        for e in entries {
            guard let size = e.size, size >= 0 else { throw BridgeError("bad manifest size \(e.path)") }
            guard size <= fileBytes else { throw BridgeError("\(e.path) is over \(fileBytes / 1024 / 1024) MB") }
            total += size
        }
        guard total <= totalBytes else { throw BridgeError("the apps are over \(totalBytes / 1024 / 1024) MB together") }
    }
}
