import UIKit

final class RefusalStrip: UIView {
    private static let narrow: CGFloat = 120

    let question: PermissionQuestion
    private let text: String
    private let title: String
    private let row = UIStackView()
    private let button = UIButton(configuration: .filled())
    private var gaps: [NSLayoutConstraint] = []
    private var taps = EarlyTaps()
    private var closing = false

    init(question: PermissionQuestion, text: String, button title: String, act: @escaping () -> Void) {
        self.question = question
        self.text = text
        self.title = title
        super.init(frame: .zero)
        maximumContentSizeCategory = .accessibilityMedium
        backgroundColor = Appearance.tile
        layer.cornerRadius = 16
        layer.cornerCurve = .continuous
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOffset = CGSize(width: 0, height: 6)

        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = Appearance.ink
        label.numberOfLines = 4
        label.lineBreakMode = .byTruncatingMiddle
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        label.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        label.accessibilityCustomActions = [UIAccessibilityCustomAction(name: "Dismiss") { [weak self] _ in
            self?.close()
            return true
        }]

        button.configuration?.baseBackgroundColor = Appearance.on
        button.configuration?.baseForegroundColor = Appearance.ground
        button.configuration?.cornerStyle = .large
        button.configuration?.titleLineBreakMode = .byTruncatingTail
        button.configuration?.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 12)
        button.setContentHuggingPriority(.defaultHigh, for: .horizontal)
        button.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
        button.setContentCompressionResistancePriority(.required, for: .vertical)
        button.addAction(UIAction { [weak self] _ in self?.taps.down() }, for: .touchDown)
        button.addAction(UIAction { [weak self] _ in self?.taps.cancelled() }, for: [.touchCancel, .touchUpOutside])
        button.addAction(UIAction { [weak self] _ in
            guard let self, !self.closing, self.taps.up() else { return }
            self.close()
            act()
        }, for: .primaryActionTriggered)

        row.addArrangedSubview(label)
        row.addArrangedSubview(button)
        row.spacing = 12
        row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        gaps = [
            row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
        ]
        NSLayoutConstraint.activate(gaps + [
            row.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])

        addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragged(_:))))
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self]) {
            (self: Self, _: UITraitCollection) in
            self.traitsChanged()
        }
        traitsChanged()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(over view: UIView) {
        translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(self)
        let guide = view.safeAreaLayoutGuide
        let across = widthAnchor.constraint(equalTo: guide.widthAnchor, constant: -24)
        across.priority = UILayoutPriority(999)
        NSLayoutConstraint.activate([
            topAnchor.constraint(equalTo: guide.topAnchor, constant: 8),
            bottomAnchor.constraint(lessThanOrEqualTo: guide.bottomAnchor, constant: -8),
            centerXAnchor.constraint(equalTo: guide.centerXAnchor),
            widthAnchor.constraint(lessThanOrEqualToConstant: 480),
            across,
        ])
        view.layoutIfNeeded()
        arrange()
        view.layoutIfNeeded()
        away()
        UIView.animate(withDuration: 0.25, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
            self.transform = .identity
            self.alpha = 1
        } completion: { _ in
            self.taps.shown()
        }
        UIAccessibility.post(notification: .announcement, argument: text)
    }

    func close() {
        guard !closing else { return }
        closing = true
        UIView.animate(withDuration: 0.2, delay: 0, options: .curveEaseIn, animations: away) { _ in
            self.removeFromSuperview()
        }
    }

    override func accessibilityPerformEscape() -> Bool {
        close()
        return true
    }

    override func layoutSubviews() {
        arrange()
        super.layoutSubviews()
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: layer.cornerRadius).cgPath
    }

    private func arrange() {
        let left = bounds.width - row.spacing - 22 - button.intrinsicContentSize.width
        let stacked = traitCollection.preferredContentSizeCategory.isAccessibilityCategory || (bounds.width > 0 && left < Self.narrow)
        let axis: NSLayoutConstraint.Axis = stacked ? .vertical : .horizontal
        guard row.axis != axis else { return }
        row.axis = axis
        row.alignment = stacked ? .fill : .center
        for gap in gaps { gap.constant = stacked ? -14 : -8 }
    }

    private func away() {
        alpha = 0
        if !UIAccessibility.isReduceMotionEnabled { transform = CGAffineTransform(translationX: 0, y: -bounds.height - center.y) }
    }

    @objc private func dragged(_ g: UIPanGestureRecognizer) {
        guard !closing else { return }
        let moved = g.translation(in: superview)
        switch g.state {
        case .changed:
            transform = CGAffineTransform(translationX: moved.x, y: min(0, moved.y))
        case .ended where moved.y < -16 || abs(moved.x) > 60:
            close()
        case .ended, .cancelled, .failed:
            UIView.animate(withDuration: 0.2) { self.transform = .identity }
        default:
            break
        }
    }

    private func traitsChanged() {
        let dark = traitCollection.userInterfaceStyle == .dark
        layer.shadowOpacity = dark ? 0.5 : 0.18
        layer.shadowRadius = 12
        let font = UIFontMetrics(forTextStyle: .subheadline)
            .scaledFont(for: .systemFont(ofSize: 15, weight: .semibold), compatibleWith: traitCollection)
        button.configuration?.attributedTitle = AttributedString(title, attributes: AttributeContainer([.font: font]))
        setNeedsLayout()
    }
}
