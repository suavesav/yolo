import Photos
import UIKit
import UniformTypeIdentifiers

@MainActor
enum PhotoShare {
    static func share(ids: [String]) async throws -> (Bool, String?) {
        if ids.count > 20 { throw BridgeError("photos: too many") }
        var byID: [String: PHAsset] = [:]
        if !ids.isEmpty {
            PHAsset.byIDs(ids).enumerateObjects { a, _, _ in
                byID[a.localIdentifier] = a
            }
        }
        var seen = Set<String>()
        let assets = ids.compactMap { id in seen.insert(id).inserted ? byID[id] : nil }
        if assets.isEmpty { throw BridgeError("photos: no asset") }
        guard ShellViewController.freeHost() != nil else { throw BridgeError("photos: busy") }

        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        for stale in (try? FileManager.default.contentsOfDirectory(at: caches, includingPropertiesForKeys: nil)) ?? []
            where stale.lastPathComponent.hasPrefix("share-") {
            try? FileManager.default.removeItem(at: stale)
        }
        let dir = caches.appendingPathComponent("share-" + UUID().uuidString, isDirectory: true)
        let cleanup = { try? FileManager.default.removeItem(at: dir) }
        let items: [Any]
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            items = try await export(assets, to: dir)
        } catch {
            cleanup()
            throw (error as? BridgeError) ?? BridgeError(error.localizedDescription)
        }
        guard let host = ShellViewController.freeHost() else {
            cleanup()
            throw BridgeError("photos: busy")
        }

        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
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
                cleanup()
                cont.resume(returning: (completed, activity?.rawValue))
            }
            host.present(sheet, animated: true)
            if host.presentedViewController !== sheet, !resumed {
                resumed = true
                sheet.completionWithItemsHandler = nil
                cleanup()
                cont.resume(throwing: BridgeError("photos: busy"))
            }
        }
    }

    private static func export(_ assets: [PHAsset], to dir: URL) async throws -> [Any] {
        var items: [Any] = []
        var names = Set<String>()
        for asset in assets {
            if asset.mediaType == .video {
                guard let resource = primaryResource(asset) else { throw BridgeError("photos: no file") }
                let url = dir.appendingPathComponent(uniqueName(asset, resource, &names))
                let options = PHAssetResourceRequestOptions()
                options.isNetworkAccessAllowed = true
                try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                    PHAssetResourceManager.default().writeData(for: resource, toFile: url, options: options) { error in
                        if let error { cont.resume(throwing: error) } else { cont.resume() }
                    }
                }
                items.append(FileItem(url: url, type: UTType(filenameExtension: url.pathExtension) ?? .movie))
            } else {
                items.append(try await image(asset))
            }
        }
        return items
    }

    private static func image(_ asset: PHAsset) async throws -> UIImage {
        let options = PHImageRequestOptions()
        options.deliveryMode = .highQualityFormat
        options.isNetworkAccessAllowed = true
        options.isSynchronous = false
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<UIImage, Error>) in
            PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, info in
                if let data, let img = UIImage(data: data) { cont.resume(returning: img); return }
                let err = info?[PHImageErrorKey] as? NSError
                cont.resume(throwing: BridgeError(err?.localizedDescription ?? "photos: no image"))
            }
        }
    }

    private static func primaryResource(_ asset: PHAsset) -> PHAssetResource? {
        let resources = PHAssetResource.assetResources(for: asset)
        let order: [PHAssetResourceType] = asset.mediaType == .video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]
        for type in order {
            if let r = resources.first(where: { $0.type == type }) { return r }
        }
        return nil
    }

    private static func uniqueName(_ asset: PHAsset, _ resource: PHAssetResource, _ names: inout Set<String>) -> String {
        let resources = PHAssetResource.assetResources(for: asset)
        let originalType: PHAssetResourceType = asset.mediaType == .video ? .video : .photo
        let original = resources.first(where: { $0.type == originalType })?.originalFilename ?? resource.originalFilename
        var base = (original as NSString).deletingPathExtension
        if base.isEmpty || base.contains("/") { base = "photo" }
        let ext = (resource.originalFilename as NSString).pathExtension
        func name(_ b: String) -> String { ext.isEmpty ? b : b + "." + ext }
        var candidate = name(base)
        var n = 2
        while names.contains(candidate.lowercased()) {
            candidate = name("\(base)-\(n)")
            n += 1
        }
        names.insert(candidate.lowercased())
        return candidate
    }
}
