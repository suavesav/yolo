import Foundation
import Photos

enum PhotoAlbums {
    static func create(title: String) async throws -> [String: Any] {
        var existing: PHAssetCollection?
        PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: nil)
            .enumerateObjects { c, _, stop in
                if c.localizedTitle == title { existing = c; stop.pointee = true }
            }
        if let existing { return ["id": existing.localIdentifier, "title": existing.localizedTitle ?? title] }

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
        return ["id": id, "title": title]
    }

    static func change(ids: [String], album: String, add: Bool) async throws -> Int {
        guard !album.isEmpty,
              let c = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [album], options: nil).firstObject
        else { throw BridgeError("photos: no album") }
        if c.localIdentifier == SortedAlbum.find()?.localIdentifier { throw BridgeError("photos: use markSorted") }
        guard c.canPerform(add ? .addContent : .removeContent) else { throw BridgeError("photos: album is read-only") }
        if ids.isEmpty { return 0 }
        let fetched = PHAsset.byIDs(ids)
        if fetched.count == 0 { return 0 }
        do {
            try await PHPhotoLibrary.shared().performChanges {
                let req = PHAssetCollectionChangeRequest(for: c)
                if add { req?.addAssets(fetched) } else { req?.removeAssets(fetched) }
            }
        } catch {
            throw BridgeError(error.localizedDescription)
        }
        return fetched.count
    }
}
