import Photos
import PhotosUI
import UIKit

struct PhotosBridge: Bridge {
    let permissions: [SystemPermission] = [.photos]
    let whenRefused: [String: Any] = ["photos.authorize": ["status": "denied"]]

    func register(_ r: inout Registry) {
        r["photos.authorize"] = { _ in
            ["status": Self.name(await Self.currentStatus())]
        }

        r["photos.pickLimited"] = { _ in
            try await Self.ensureAccess()
            guard let host = ShellViewController.shared else { throw BridgeError("photos: no host") }
            _ = await PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: host)
            PhotoQueryCache.clear()
            return ["ok": true]
        }

        r["photos.list"] = { p in
            try await Self.ensureAccess()
            let q = PhotoQuery(p)
            let snapshot = await PhotoQueryCache.ids(q)
            let total = snapshot.ids.count
            let (lo, hi) = Self.page(p, count: total, defaultLimit: 500, cap: 500)
            if lo >= hi { return ["ids": [String](), "total": total] }
            let ids = await PhotoQueryCache.ordered(q, snapshot)
            return ["ids": Array(ids[lo..<hi]), "total": total]
        }

        r["photos.groups"] = { p in
            try await Self.ensureAccess()
            let window = (p["window"] as? NSNumber)?.doubleValue ?? 3
            let includeSorted = p["includeSorted"] as? Bool ?? false
            let result = await PhotoQueryCache.groups(PhotoQuery(p), window: window.isFinite && window >= 0 ? window : 3,
                                                      includeSorted: includeSorted)
            let (lo, hi) = Self.page(p, count: result.groups.count, defaultLimit: 50, cap: 200)
            let groups = Array(result.groups[lo..<hi])
            let sorted = result.sorted.isEmpty ? [] : groups.joined().filter { result.sorted.contains($0) }
            return ["groups": groups, "total": result.groups.count, "sorted": sorted]
        }

        r["photos.meta"] = { p in
            try await Self.ensureAccess()
            let ids = p["ids"] as? [String] ?? []
            let rows: [[String: Any]] = await Task.detached(priority: .userInitiated) {
                Self.metaRows(ids)
            }.value
            return rows
        }

        r["photos.albums"] = { _ in
            try await Self.ensureAccess()
            let rows: [[String: Any]] = await Task.detached(priority: .userInitiated) {
                Self.albumRows()
            }.value
            return rows
        }

        r["photos.markSorted"] = { p in
            try await Self.ensureAccess()
            let ids = p["ids"] as? [String] ?? []
            if ids.isEmpty { return ["ok": true, "count": 0] }
            let n = try await SortedAlbum.change(ids: ids, add: true)
            PhotoQueryCache.clear()
            return ["ok": true, "count": n]
        }

        r["photos.unmarkSorted"] = { p in
            try await Self.ensureAccess()
            let ids = p["ids"] as? [String] ?? []
            if ids.isEmpty { return ["ok": true, "count": 0] }
            let n = try await SortedAlbum.change(ids: ids, add: false)
            PhotoQueryCache.clear()
            return ["ok": true, "count": n]
        }

        r["photos.play"] = { p in
            try await Self.ensureAccess()
            guard let id = p["id"] as? String,
                  let asset = PHAsset.byIDs([id]).firstObject
            else { throw BridgeError("photos: no asset") }
            try await PhotoPlayer.play(asset)
            return ["ok": true]
        }

        r["photos.createAlbum"] = { p in
            try await Self.ensureAccess()
            let title = (p["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if title.isEmpty { throw BridgeError("photos: empty title") }
            let row = try await PhotoAlbums.create(title: title)
            PhotoQueryCache.clear()
            return row
        }

        r["photos.addToAlbum"] = { p in
            try await Self.ensureAccess()
            let n = try await PhotoAlbums.change(ids: p["ids"] as? [String] ?? [], album: p["album"] as? String ?? "", add: true)
            PhotoQueryCache.clear()
            return ["ok": true, "count": n]
        }

        r["photos.removeFromAlbum"] = { p in
            try await Self.ensureAccess()
            let n = try await PhotoAlbums.change(ids: p["ids"] as? [String] ?? [], album: p["album"] as? String ?? "", add: false)
            PhotoQueryCache.clear()
            return ["ok": true, "count": n]
        }

        r["photos.share"] = { p in
            try await Self.ensureAccess()
            let (completed, activity) = try await PhotoShare.share(ids: p["ids"] as? [String] ?? [])
            return ["completed": completed, "activity": activity.map { $0 as Any } ?? NSNull()]
        }

        r["photos.favorite"] = { p in
            try await Self.ensureAccess()
            let ids = p["ids"] as? [String] ?? []
            let value = p["value"] as? Bool ?? true
            if ids.isEmpty { return ["ok": true, "count": 0] }
            let fetched = PHAsset.byIDs(ids)
            let n = fetched.count
            do {
                try await PHPhotoLibrary.shared().performChanges {
                    fetched.enumerateObjects { asset, _, _ in
                        PHAssetChangeRequest(for: asset).isFavorite = value
                    }
                }
            } catch {
                throw BridgeError(error.localizedDescription)
            }
            PhotoQueryCache.clear()
            return ["ok": true, "count": n]
        }

        r["photos.delete"] = { p in
            try await Self.ensureAccess()
            let ids = p["ids"] as? [String] ?? []
            if ids.isEmpty { return ["deleted": 0] }
            let fetched = PHAsset.byIDs(ids)
            if fetched.count == 0 { return ["deleted": 0] }
            do {
                try await PHPhotoLibrary.shared().performChanges {
                    PHAssetChangeRequest.deleteAssets(fetched)
                }
            } catch let e as PHPhotosError where e.code == .userCancelled {
                throw BridgeError("cancelled")
            } catch {
                throw BridgeError(error.localizedDescription)
            }
            PhotoQueryCache.clear()
            return ["deleted": fetched.count]
        }

        r["photos.thumbnail"] = { p in
            try await Self.ensureAccess()
            guard let id = p["id"] as? String else { throw BridgeError("photos: missing id") }
            let w = Self.int(p["w"]) ?? 800
            let data: Data? = await withCheckedContinuation { cont in
                PhotoSchemeHandler.requestJPEG(id: id, w: w) { cont.resume(returning: $0) }
            }
            guard let data else { throw BridgeError("photos: no image") }
            return ["dataURL": "data:image/jpeg;base64," + data.base64EncodedString()]
        }
    }

    static func int(_ v: Any?) -> Int? {
        (v as? NSNumber)?.intValue
    }

    private static func page(_ p: [String: Any], count: Int, defaultLimit: Int, cap: Int) -> (Int, Int) {
        let offset = min(max(int(p["offset"]) ?? 0, 0), count)
        let limit = min(max(int(p["limit"]) ?? defaultLimit, 0), cap)
        return (offset, min(offset + limit, count))
    }

    nonisolated private static func metaRows(_ ids: [String]) -> [[String: Any]] {
        var byID: [String: PHAsset] = [:]
        PHAsset.byIDs(ids).enumerateObjects { a, _, _ in
            byID[a.localIdentifier] = a
        }
        let iso = ISO8601DateFormatter()
        let sortedID = SortedAlbum.find()?.localIdentifier
        return ids.compactMap { id -> [String: Any]? in
            guard let a = byID[id] else { return nil }
            let type: String
            switch a.mediaType {
            case .image: type = "image"
            case .video: type = "video"
            default: type = "other"
            }
            return [
                "id": id,
                "created": a.creationDate.map { iso.string(from: $0) as Any } ?? NSNull(),
                "width": a.pixelWidth,
                "height": a.pixelHeight,
                "favorite": a.isFavorite,
                "mediaType": type,
                "duration": a.mediaType == .video ? a.duration : 0.0,
                "live": a.mediaSubtypes.contains(.photoLive),
                "screenshot": a.mediaSubtypes.contains(.photoScreenshot),
                "burstId": a.burstIdentifier.map { $0 as Any } ?? NSNull(),
                "bytes": PhotoSizeCache.shared.bytes(for: a).map { NSNumber(value: $0) as Any } ?? NSNull(),
                "albums": userAlbums(holding: a, sortedID: sortedID),
            ]
        }
    }

    nonisolated private static func userAlbums(holding a: PHAsset, sortedID: String?) -> [[String: Any]] {
        var rows: [[String: Any]] = []
        PHAssetCollection.fetchAssetCollectionsContaining(a, with: .album, options: nil).enumerateObjects { c, _, _ in
            guard c.localIdentifier != sortedID else { return }
            rows.append(["id": c.localIdentifier, "title": c.localizedTitle ?? ""])
        }
        return rows
    }

    nonisolated private static func albumRows() -> [[String: Any]] {
        let sortedID = SortedAlbum.find()?.localIdentifier
        var rows: [[String: Any]] = []
        func add(_ c: PHAssetCollection, kind: String) {
            guard c.localIdentifier != sortedID else { return }
            let count = PHAsset.fetchAssets(in: c, options: nil).count
            guard count > 0 else { return }
            rows.append(["id": c.localIdentifier, "title": c.localizedTitle ?? "", "count": count, "kind": kind])
        }
        let smart: [PHAssetCollectionSubtype] = [
            .smartAlbumUserLibrary, .smartAlbumFavorites, .smartAlbumScreenshots, .smartAlbumVideos,
            .smartAlbumLivePhotos, .smartAlbumBursts, .smartAlbumSelfPortraits,
        ]
        for subtype in smart {
            PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: subtype, options: nil)
                .enumerateObjects { c, _, _ in add(c, kind: "smart") }
        }
        var user: [PHAssetCollection] = []
        PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: nil)
            .enumerateObjects { c, _, _ in user.append(c) }
        user.sort { ($0.localizedTitle ?? "").localizedStandardCompare($1.localizedTitle ?? "") == .orderedAscending }
        for c in user { add(c, kind: "user") }
        return rows
    }

    private static func currentStatus() async -> PHAuthorizationStatus {
        let s = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        if s != .notDetermined { return s }
        return await PHPhotoLibrary.requestAuthorization(for: .readWrite)
    }

    private static func ensureAccess() async throws {
        let s = await currentStatus()
        guard s == .authorized || s == .limited else { throw BridgeError("photos: \(name(s))") }
    }

    private static func name(_ s: PHAuthorizationStatus) -> String {
        switch s {
        case .authorized: return "authorized"
        case .limited: return "limited"
        case .denied: return "denied"
        case .restricted: return "restricted"
        case .notDetermined: return "notDetermined"
        @unknown default: return "denied"
        }
    }
}
