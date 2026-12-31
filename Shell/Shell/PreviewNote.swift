import UIKit

final class PreviewNote: UIView {
    static let text = "This is a copy of your data"
    private static let ticks = 16
    private static let tick: Duration = .milliseconds(250)

    private var closing = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        maximumContentSizeCategory = .accessibilityMedium
        backgroundColor = Appearance.tile
        layer.cornerRadius = 16
        layer.cornerCurve = .continuous
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOffset = CGSize(width: 0, height: 6)
        layer.shadowRadius = 12

        let label = UILabel()
        label.text = Self.text
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = Appearance.ink
        label.textAlignment = .center
        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: topAnchor, constant: 10),
            label.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10),
            label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
        ])

        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _: UITraitCollection) in
            self.traitsChanged()
        }
        traitsChanged()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(in shell: UIViewController, below front: UIView) {
        guard let view = shell.view else { return }
        translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(self, belowSubview: front)
        let guide = view.safeAreaLayoutGuide
        let across = widthAnchor.constraint(equalTo: guide.widthAnchor, constant: -24)
        across.priority = UILayoutPriority(999)
        NSLayoutConstraint.activate([
            topAnchor.constraint(equalTo: guide.topAnchor, constant: 8),
            centerXAnchor.constraint(equalTo: guide.centerXAnchor),
            widthAnchor.constraint(lessThanOrEqualToConstant: 480),
            across,
        ])
        view.layoutIfNeeded()
        away()
        UIView.animate(withDuration: 0.25, delay: 0, options: .curveEaseOut) {
            self.transform = .identity
            self.alpha = 1
        }
        UIAccessibility.post(notification: .announcement, argument: Self.text)
        Task { [weak self, weak shell] in
            var left = Self.ticks
            while left > 0 {
                try? await Task.sleep(for: Self.tick)
                guard let self, !self.closing, let shell else { return }
                if shell.presentedViewController == nil, !PermissionGate.isOffering { left -= 1 }
            }
            self?.close()
        }
    }

    func close() {
        guard !closing else { return }
        closing = true
        UIView.animate(withDuration: 0.2, delay: 0, options: .curveEaseIn, animations: away) { _ in
            self.removeFromSuperview()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: layer.cornerRadius).cgPath
    }

    private func away() {
        alpha = 0
        if !UIAccessibility.isReduceMotionEnabled { transform = CGAffineTransform(translationX: 0, y: -bounds.height - center.y) }
    }

    private func traitsChanged() {
        layer.shadowOpacity = traitCollection.userInterfaceStyle == .dark ? 0.5 : 0.18
    }
}
