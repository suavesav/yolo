import UIKit

final class ShellView: UIView {
    weak var page: UIView?
    var onPageTouch: (() -> Void)?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        if event?.type == .touches, let page, hit?.isDescendant(of: page) == true { onPageTouch?() }
        return hit
    }
}
