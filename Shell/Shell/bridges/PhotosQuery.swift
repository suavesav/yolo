import Foundation
import Photos

extension PHAsset {
    static func byIDs(_ ids: [String]) -> PHFetchResult<PHAsset> {
        let o = PHFetchOptions()
        o.includeAllBurstAssets = true
        return fetchAssets(withLocalIdentifiers: ids, options: o)
    }
}

struct PhotoQuery: Sendable {
    var mediaType = "image"
    var subtype: String?
    var album: String?
    var year: Int?
    var month: Int?
    var excludeFavorites = false
    var excludeSorted = false
    var sort = "newest"

    init(_ p: [String: Any]) {
        switch p["mediaType"] as? String {
        case "video": mediaType = "video"
        case "any": mediaType = "any"
        default: mediaType = "image"
        }
        if let s = p["subtype"] as? String, ["screenshot", "live", "burst", "selfie"].contains(s) { subtype = s }
        if let a = p["album"] as? String, !a.isEmpty { album = a }
        year = PhotosBridge.int(p["year"])
        if let m = PhotosBridge.int(p["month"]), (1...12).contains(m) { month = m }
        excludeFavorites = p["excludeFavorites"] as? Bool ?? false
        excludeSorted = p["excludeSorted"] as? Bool ?? false
        switch p["sort"] as? String {
        case "oldest": sort = "oldest"
        case "largest": sort = "largest"
        default: sort = "newest"
        }
    }

    var filterKey: String {
        [mediaType, subtype ?? "", album ?? "", year.map(String.init) ?? "", month.map(String.init) ?? "",
         "\(excludeFavorites)", "\(excludeSorted)"].joined(separator: "|")
    }

    var dateRange: (Date, Date)? {
        guard let year else { return nil }
        let cal = Calendar.current
        var c = DateComponents()
        c.year = year
        c.month = month ?? 1
        c.day = 1
        guard let start = cal.date(from: c),
              let end = cal.date(byAdding: month == nil ? .year : .month, value: 1, to: start) else { return nil }
        return (start, end)
    }
}

enum PhotoQueryResolver {
    static func ids(_ q: PhotoQuery) -> [String] {
        guard let fetch = fetch(q, media: q.mediaType, ascending: false, allBursts: false) else { return [] }
        let keep = filter(q, excludeSorted: q.excludeSorted)
        var ids: [String] = []
        fetch.enumerateObjects { a, _, _ in if keep(a) { ids.append(a.localIdentifier) } }
        return ids
    }

    static func bySize(_ ids: [String]) -> [String] {
        var assets: [String: PHAsset] = [:]
        PHAsset.byIDs(ids).enumerateObjects { a, _, _ in
            assets[a.localIdentifier] = a
        }
        let sizes = ids.map { id in assets[id].flatMap { PhotoSizeCache.shared.bytes(for: $0) } ?? 0 }
        return ids.indices.sorted { i, j in sizes[i] != sizes[j] ? sizes[i] > sizes[j] : i < j }.map { ids[$0] }
    }

    static func groups(_ q: PhotoQuery, window: Double, includeSorted: Bool) -> PhotoGroups {
        let byBurst = q.subtype == "burst"
        let cap = byBurst ? 60 : 12
        guard let fetch = fetch(q, media: "image", ascending: true, allBursts: true) else { return PhotoGroups() }
        let keep = filter(q, excludeSorted: !includeSorted)
        let sortedIDs: Set<String> = includeSorted ? SortedAlbum.assetIDs() : []
        var sortedKept = Set<String>()
        var out: [[String]] = []
        var run: [String] = []
        var bursts = Set<String>()
        var last: Date?
        func flush() {
            var i = 0
            while i < run.count {
                let n = min(cap, run.count - i)
                let chunk = Array(run[i..<i + n])
                if chunk.count >= 2 && (sortedIDs.isEmpty || chunk.contains { !sortedIDs.contains($0) }) {
                    out.append(chunk)
                    if !sortedIDs.isEmpty { sortedKept.formUnion(chunk.filter { sortedIDs.contains($0) }) }
                }
                i += n
            }
            run.removeAll()
            bursts.removeAll()
        }
        if byBurst {
            var order: [String] = []
            var frames: [String: [String]] = [:]
            fetch.enumerateObjects { a, _, _ in
                guard keep(a), let burst = a.burstIdentifier else { return }
                if frames[burst] == nil { order.append(burst) }
                if a.representsBurst { frames[burst, default: []].insert(a.localIdentifier, at: 0) }
                else { frames[burst, default: []].append(a.localIdentifier) }
            }
            for burst in order {
                run = frames[burst] ?? []
                flush()
            }
            return PhotoGroups(groups: out.reversed(), sorted: sortedKept)
        }
        fetch.enumerateObjects { a, _, _ in
            guard keep(a) else { return }
            let date = a.creationDate
            let burst = a.burstIdentifier
            var joins = false
            if !run.isEmpty {
                if let burst, bursts.contains(burst) { joins = true }
                else if let date, let last, date.timeIntervalSince(last) <= window { joins = true }
            }
            if !joins { flush() }
            run.append(a.localIdentifier)
            if let burst { bursts.insert(burst) }
            last = date
        }
        flush()
        return PhotoGroups(groups: out.reversed(), sorted: sortedKept)
    }

    private static func fetch(_ q: PhotoQuery, media: String, ascending: Bool, allBursts: Bool) -> PHFetchResult<PHAsset>? {
        let o = PHFetchOptions()
        var preds: [NSPredicate] = []
        switch media {
        case "image": preds.append(NSPredicate(format: "mediaType == %@", NSNumber(value: PHAssetMediaType.image.rawValue)))
        case "video": preds.append(NSPredicate(format: "mediaType == %@", NSNumber(value: PHAssetMediaType.video.rawValue)))
        default: break
        }
        if q.excludeFavorites { preds.append(NSPredicate(format: "isFavorite == NO")) }
        if let (start, end) = q.dateRange {
            preds.append(NSPredicate(format: "creationDate >= %@ AND creationDate < %@", start as NSDate, end as NSDate))
        }
        if !preds.isEmpty { o.predicate = NSCompoundPredicate(andPredicateWithSubpredicates: preds) }
        o.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: ascending)]
        o.includeAllBurstAssets = allBursts
        if let album = q.album {
            guard let c = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [album], options: nil).firstObject
            else { return nil }
            return PHAsset.fetchAssets(in: c, options: o)
        }
        return PHAsset.fetchAssets(with: o)
    }

    private static func filter(_ q: PhotoQuery, excludeSorted: Bool) -> (PHAsset) -> Bool {
        let sorted: Set<String> = excludeSorted ? SortedAlbum.assetIDs() : []
        let selfies: Set<String>? = q.subtype == "selfie" ? smartAlbumIDs(.smartAlbumSelfPortraits) : nil
        let monthOnly = q.year == nil ? q.month : nil
        let cal = Calendar.current
        let subtype = q.subtype
        return { a in
            switch subtype {
            case "screenshot": if !a.mediaSubtypes.contains(.photoScreenshot) { return false }
            case "live": if !a.mediaSubtypes.contains(.photoLive) { return false }
            case "burst": if !a.representsBurst && a.burstIdentifier == nil { return false }
            case "selfie": if selfies?.contains(a.localIdentifier) != true { return false }
            default: break
            }
            if let monthOnly {
                guard let d = a.creationDate, cal.component(.month, from: d) == monthOnly else { return false }
            }
            if !sorted.isEmpty && sorted.contains(a.localIdentifier) { return false }
            return true
        }
    }

    private static func smartAlbumIDs(_ subtype: PHAssetCollectionSubtype) -> Set<String> {
        var ids = Set<String>()
        let o = PHFetchOptions()
        o.includeAllBurstAssets = true
        PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: subtype, options: nil).enumerateObjects { c, _, _ in
            PHAsset.fetchAssets(in: c, options: o).enumerateObjects { a, _, _ in ids.insert(a.localIdentifier) }
        }
        return ids
    }
}

struct PhotoGroups: Sendable {
    var groups: [[String]] = []
    var sorted: Set<String> = []
}

@MainActor
enum PhotoQueryCache {
    private static var lists: [String: [String]] = [:]
    private static var bySize: [String: [String]] = [:]
    private static var groupLists: [String: PhotoGroups] = [:]
    private static var listTasks: [String: Task<[String], Never>] = [:]
    private static var sizeTasks: [String: Task<[String], Never>] = [:]
    private static var groupTasks: [String: Task<PhotoGroups, Never>] = [:]
    private static var generation = 0
    private static var observer: LibraryObserver?

    struct Snapshot {
        let ids: [String]
        let generation: Int
    }

    static func ids(_ q: PhotoQuery) async -> Snapshot {
        observe()
        let key = q.filterKey
        if let c = lists[key] { return Snapshot(ids: c, generation: generation) }
        let gen = generation
        let task = listTasks[key] ?? Task.detached(priority: .userInitiated) { PhotoQueryResolver.ids(q) }
        listTasks[key] = task
        let ids = await task.value
        if gen == generation {
            lists[key] = ids
            listTasks[key] = nil
        }
        return Snapshot(ids: ids, generation: gen)
    }

    static func ordered(_ q: PhotoQuery, _ s: Snapshot) async -> [String] {
        switch q.sort {
        case "oldest": return s.ids.reversed()
        case "largest": break
        default: return s.ids
        }
        let ids = s.ids
        guard s.generation == generation else {
            return await Task.detached(priority: .userInitiated) { PhotoQueryResolver.bySize(ids) }.value
        }
        let key = q.filterKey
        if let c = bySize[key] { return c }
        let task = sizeTasks[key] ?? Task.detached(priority: .userInitiated) { PhotoQueryResolver.bySize(ids) }
        sizeTasks[key] = task
        let sorted = await task.value
        if s.generation == generation {
            bySize[key] = sorted
            sizeTasks[key] = nil
        }
        return sorted
    }

    static func groups(_ q: PhotoQuery, window: Double, includeSorted: Bool) async -> PhotoGroups {
        observe()
        var gq = q
        gq.mediaType = "image"
        gq.excludeSorted = !includeSorted
        let key = gq.filterKey + "|\(window)|\(includeSorted)"
        if let c = groupLists[key] { return c }
        let gen = generation
        let task = groupTasks[key] ?? Task.detached(priority: .userInitiated) {
            PhotoQueryResolver.groups(gq, window: window, includeSorted: includeSorted)
        }
        groupTasks[key] = task
        let groups = await task.value
        if gen == generation {
            groupLists[key] = groups
            groupTasks[key] = nil
        }
        return groups
    }

    static func clear() {
        generation += 1
        lists.removeAll()
        bySize.removeAll()
        groupLists.removeAll()
        listTasks.removeAll()
        sizeTasks.removeAll()
        groupTasks.removeAll()
    }

    private static func observe() {
        if observer == nil {
            let o = LibraryObserver()
            PHPhotoLibrary.shared().register(o)
            observer = o
        }
    }
}

private final class LibraryObserver: NSObject, PHPhotoLibraryChangeObserver {
    func photoLibraryDidChange(_ changeInstance: PHChange) {
        Task { @MainActor in PhotoQueryCache.clear() }
    }
}

final class PhotoSizeCache: @unchecked Sendable {
    static let shared = PhotoSizeCache()
    private let lock = NSLock()
    private var sizes: [String: Int64] = [:]

    func cached(_ id: String) -> Int64? {
        lock.lock(); defer { lock.unlock() }
        guard let s = sizes[id], s >= 0 else { return nil }
        return s
    }

    func bytes(for asset: PHAsset) -> Int64? {
        let id = asset.localIdentifier
        lock.lock()
        let hit = sizes[id]
        lock.unlock()
        if let hit { return hit >= 0 ? hit : nil }
        let size = Self.read(asset)
        lock.lock()
        sizes[id] = size ?? -1
        lock.unlock()
        return size
    }

    private static func read(_ asset: PHAsset) -> Int64? {
        let resources = PHAssetResource.assetResources(for: asset)
        let primary: PHAssetResourceType = asset.mediaType == .video ? .video : .photo
        guard let r = resources.first(where: { $0.type == primary }) ?? resources.first else { return nil }
        guard r.responds(to: NSSelectorFromString("fileSize")),
              let n = r.value(forKey: "fileSize") as? NSNumber else { return nil }
        return n.int64Value
    }
}
