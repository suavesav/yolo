import Foundation
import UIKit
import UniformTypeIdentifiers

struct StoreBridge: Bridge {
    let permissions: [SystemPermission] = []
    private static let maxBytes = 8 * 1024 * 1024
    private static let namePattern = "^[a-z0-9][a-z0-9._-]{0,63}(/[a-z0-9][a-z0-9._-]{0,63}){0,3}\\z"

    @MainActor
    private static func root(_ params: [String: Any]) throws -> URL {
        if let copy = try PreviewCopy.of(params) { return copy.store }
        return try PreviewData.standard().store
    }

    private static func owns(_ params: [String: Any], _ name: String) -> Bool {
        guard let app = params[Grants.callerKey] as? String else { return true }
        return name.split(separator: "/", maxSplits: 1).first.map(String.init) == app
    }

    @MainActor
    private static func file(_ params: [String: Any]) throws -> URL {
        guard let name = params["name"] as? String,
              name.range(of: namePattern, options: .regularExpression) != nil else {
            throw BridgeError("bad name")
        }
        guard owns(params, name) else { throw BridgeError("not this app's store") }
        return try root(params).appendingPathComponent(name, isDirectory: false)
    }

    private static func text(_ params: [String: Any]) throws -> Data? {
        switch params["text"] {
        case nil, is NSNull:
            return nil
        case let text as String:
            let data = Data(text.utf8)
            guard data.count <= maxBytes else { throw BridgeError("value too large") }
            return data
        default:
            throw BridgeError("bad text")
        }
    }

    private static func size(_ url: URL) -> Int {
        let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
        return (attrs?[.size] as? NSNumber)?.intValue ?? 0
    }

    private static func makeParent(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    }

    private static func shareType(_ url: URL) -> UTType {
        let ext = url.pathExtension.lowercased()
        if let t = UTType(filenameExtension: ext) { return t }
        return ext == "jsonl" ? .plainText : .data
    }

    @MainActor
    private static func share(_ url: URL) async throws -> (Bool, String?) {
        guard FileManager.default.fileExists(atPath: url.path) else { throw BridgeError("store: no file") }
        guard let host = ShellViewController.freeHost() else { throw BridgeError("store: busy") }
        let sheet = UIActivityViewController(activityItems: [FileItem(url: url, type: shareType(url))], applicationActivities: nil)
        if let pop = sheet.popoverPresentationController {
            pop.sourceView = host.view
            pop.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY, width: 0, height: 0)
            pop.permittedArrowDirections = []
        }
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<(Bool, String?), Error>) in
            var resumed = false
            sheet.completionWithItemsHandler = { activity, completed, _, _ in
                if resumed { return }
                if !completed && activity != nil { return }
                resumed = true
                sheet.completionWithItemsHandler = nil
                cont.resume(returning: (completed, activity?.rawValue))
            }
            host.present(sheet, animated: true)
            if host.presentedViewController !== sheet, !resumed {
                resumed = true
                sheet.completionWithItemsHandler = nil
                cont.resume(throwing: BridgeError("store: busy"))
            }
        }
    }

    func register(_ r: inout Registry) {
        r["store.read"] = { params in
            let url = try Self.file(params)
            guard FileManager.default.fileExists(atPath: url.path) else {
                return ["text": NSNull(), "bytes": 0] as [String: Any]
            }
            do {
                let data = try Data(contentsOf: url)
                return ["text": String(decoding: data, as: UTF8.self), "bytes": data.count] as [String: Any]
            } catch {
                throw BridgeError("store: \(error.localizedDescription)")
            }
        }
        r["store.append"] = { params in
            let url = try Self.file(params)
            guard let data = try Self.text(params) else { throw BridgeError("bad text") }
            do {
                try Self.makeParent(url)
                if FileManager.default.fileExists(atPath: url.path) {
                    let handle = try FileHandle(forWritingTo: url)
                    defer { try? handle.close() }
                    try handle.seekToEnd()
                    try handle.write(contentsOf: data)
                } else {
                    try data.write(to: url, options: .atomic)
                }
            } catch {
                throw BridgeError("store: \(error.localizedDescription)")
            }
            return ["bytes": Self.size(url)]
        }
        r["store.write"] = { params in
            let url = try Self.file(params)
            do {
                guard let data = try Self.text(params) else {
                    if FileManager.default.fileExists(atPath: url.path) {
                        try FileManager.default.removeItem(at: url)
                    }
                    return ["bytes": 0]
                }
                try Self.makeParent(url)
                try data.write(to: url, options: .atomic)
                return ["bytes": data.count]
            } catch let error as BridgeError {
                throw error
            } catch {
                throw BridgeError("store: \(error.localizedDescription)")
            }
        }
        r["store.share"] = { params in
            let url = try Self.file(params)
            let (completed, activity) = try await Self.share(url)
            return ["completed": completed, "activity": activity.map { $0 as Any } ?? NSNull()]
        }
        r["store.list"] = { params in
            let prefix = params["prefix"] as? String ?? ""
            let root = try Self.root(params)
            guard let walk = FileManager.default.enumerator(atPath: root.path) else { return [Any]() }
            let iso = ISO8601DateFormatter()
            var out: [[String: Any]] = []
            while let name = walk.nextObject() as? String {
                guard let attrs = walk.fileAttributes,
                      attrs[.type] as? FileAttributeType == .typeRegular,
                      name.hasPrefix(prefix), Self.owns(params, name) else { continue }
                let modified = (attrs[.modificationDate] as? Date).map { iso.string(from: $0) as Any } ?? NSNull()
                out.append([
                    "name": name,
                    "bytes": (attrs[.size] as? NSNumber)?.intValue ?? 0,
                    "modified": modified,
                ])
            }
            out.sort { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
            return out
        }
    }
}
