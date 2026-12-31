import Foundation
import Photos

enum SortedAlbum {
    static let title = "Sorted by Yolo"
    private static let defaultsKey = "photos.sortedAlbumID"

    static func find() -> PHAssetCollection? {
        if let id = UserDefaults.standard.string(forKey: defaultsKey),
           let c = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [id], options: nil).firstObject {
            return c
        }
        let o = PHFetchOptions()
        o.predicate = NSPredicate(format: "title == %@", title)
        guard let c = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: o).firstObject
        else { return nil }
        UserDefaults.standard.set(c.localIdentifier, forKey: defaultsKey)
        return c
    }

    static func assetIDs() -> Set<String> {
        guard let c = find() else { return [] }
        var ids = Set<String>()
        let o = PHFetchOptions()
        o.includeAllBurstAssets = true
        PHAsset.fetchAssets(in: c, options: o).enumerateObjects { a, _, _ in ids.insert(a.localIdentifier) }
        return ids
    }

    static func findOrCreate() async throws -> PHAssetCollection {
        if let c = find() { return c }
        final class Box: @unchecked Sendable { var id: String? }
        let box = Box()
        do {
            try await PHPhotoLibrary.shared().performChanges {
                let req = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: title)
                box.id = req.placeholderForCreatedAssetCollection.localIdentifier
            }
        } catch {
            throw BridgeError(error.localizedDescription)
        }
        guard let id = box.id else { throw BridgeError("photos: could not create album") }
        UserDefaults.standard.set(id, forKey: defaultsKey)
        guard let c = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [id], options: nil).firstObject
        else { throw BridgeError("photos: album created but cannot be read with limited access") }
        return c
    }

    static func change(ids: [String], add: Bool) async throws -> Int {
        let fetched = PHAsset.byIDs(ids)
        if fetched.count == 0 { return 0 }
        let album: PHAssetCollection
        if add {
            album = try await findOrCreate()
        } else {
            guard let c = find() else { return 0 }
            album = c
        }
        do {
            try await PHPhotoLibrary.shared().performChanges {
                let req = PHAssetCollectionChangeRequest(for: album)
                if add { req?.addAssets(fetched) } else { req?.removeAssets(fetched) }
            }
        } catch {
            throw BridgeError(error.localizedDescription)
        }
        return fetched.count
    }
}
