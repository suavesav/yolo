import UIKit

final class PreviewPill: UIView {
    var onChange: (() -> Void)?
    var onMerge: (() -> Void)?

    private let change: UIButton
    private let merge: UIButton

    override init(frame: CGRect) {
        change = Self.button("Change", color: Appearance.ink)
        merge = Self.button("Merge", color: Appearance.on)
        super.init(frame: frame)
        backgroundColor = Appearance.tile
        layer.cornerCurve = .continuous
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOffset = CGSize(width: 0, height: 10)

        change.addAction(UIAction { [weak self] _ in self?.onChange?() }, for: .primaryActionTriggered)
        merge.addAction(UIAction { [weak self] _ in self?.onMerge?() }, for: .primaryActionTriggered)

        let row = UIStackView(arrangedSubviews: [change, merge])
        row.axis = .horizontal
        row.spacing = 2
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: topAnchor, constant: 4),
            row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -4),
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 6),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -6),
            change.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            merge.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])

        isAccessibilityElement = false
        accessibilityContainerType = .semanticGroup
        accessibilityLabel = "Preview"
        accessibilityElements = [change]
        merge.isHidden = true

        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self]) {
            (self: Self, _: UITraitCollection) in
            self.traitsChanged()
        }
        traitsChanged()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func setBusy(_ busy: Bool) {
        change.isEnabled = !busy
        merge.isEnabled = !busy
        merge.configuration?.showsActivityIndicator = busy
    }

    func setReady(_ ready: Bool) {
        guard merge.isHidden == ready else { return }
        merge.isHidden = !ready
        accessibilityElements = ready ? [change, merge] : [change]
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layer.cornerRadius = bounds.height / 2
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: bounds.height / 2).cgPath
    }

    private func traitsChanged() {
        let dark = traitCollection.userInterfaceStyle == .dark
        layer.shadowOpacity = dark ? 0.5 : 0.18
        layer.shadowRadius = dark ? 12 : 15
        change.setNeedsUpdateConfiguration()
        merge.setNeedsUpdateConfiguration()
    }

    private static func button(_ title: String, color: UIColor) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.title = title
        config.baseForegroundColor = color
        config.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16)
        config.titleLineBreakMode = .byTruncatingTail
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attrs in
            var a = attrs
            a.font = UIFont.preferredFont(forTextStyle: .headline)
            return a
        }
        let b = UIButton(configuration: config)
        b.accessibilityLabel = title
        return b
    }
}
