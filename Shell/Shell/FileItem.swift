import UIKit
import UniformTypeIdentifiers

final class FileItem: NSObject, UIActivityItemSource {
    let url: URL
    let type: UTType
    init(url: URL, type: UTType) { self.url = url; self.type = type }
    func activityViewControllerPlaceholderItem(_ c: UIActivityViewController) -> Any { url }
    func activityViewController(_ c: UIActivityViewController, itemForActivityType t: UIActivity.ActivityType?) -> Any? { url }
    func activityViewController(_ c: UIActivityViewController, dataTypeIdentifierForActivityType t: UIActivity.ActivityType?) -> String { type.identifier }
}
