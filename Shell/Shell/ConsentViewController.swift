import UIKit

final class ConsentViewController: UIViewController {
    private static let margin: CGFloat = 20
    private static let maxWidth: CGFloat = 560

    private let wording: ConsentWording
    private let onAccept: () -> Void
    private let scroll = UIScrollView()
    private let accept = UIButton(configuration: .filled())

    init(wording: ConsentWording, onAccept: @escaping () -> Void) {
        self.wording = wording
        self.onAccept = onAccept
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Appearance.ground

        let list = UIStackView(arrangedSubviews: [heading(wording.title, size: 24, weight: .bold)] + wording.items.map(row))
        list.axis = .vertical
        list.spacing = 14
        list.setCustomSpacing(18, after: list.arrangedSubviews[0])
        list.translatesAutoresizingMaskIntoConstraints = false
        scroll.alwaysBounceVertical = false
        scroll.addSubview(list)

        accept.configuration?.title = wording.accept
        accept.configuration?.titleAlignment = .center
        accept.configuration?.baseBackgroundColor = Appearance.ink
        accept.configuration?.baseForegroundColor = Appearance.ground
        accept.configuration?.cornerStyle = .fixed
        accept.configuration?.background.cornerRadius = 12
        accept.configuration?.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { [weak self] old in
            var new = old
            new.font = UIFontMetrics(forTextStyle: .body).scaledFont(
                for: .systemFont(ofSize: 17, weight: .semibold), maximumPointSize: 28,
                compatibleWith: self?.traitCollection)
            return new
        }
        accept.titleLabel?.textAlignment = .center
        accept.setContentCompressionResistancePriority(.required, for: .vertical)
        accept.addAction(UIAction { [weak self] _ in self?.accepted() }, for: .primaryActionTriggered)
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (self: Self, _: UITraitCollection) in
            self.accept.setNeedsUpdateConfiguration()
        }

        for part in [scroll, accept] {
            part.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(part)
        }
        let safe = view.safeAreaLayoutGuide
        let width = accept.widthAnchor.constraint(equalTo: safe.widthAnchor, constant: -2 * Self.margin)
        width.priority = UILayoutPriority(999)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: safe.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: accept.topAnchor, constant: -12),
            accept.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            accept.leadingAnchor.constraint(greaterThanOrEqualTo: safe.leadingAnchor, constant: Self.margin),
            accept.widthAnchor.constraint(lessThanOrEqualToConstant: Self.maxWidth),
            width,
            accept.heightAnchor.constraint(greaterThanOrEqualToConstant: 50),
            accept.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -12),
            list.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
            list.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -12),
            list.centerXAnchor.constraint(equalTo: scroll.contentLayoutGuide.centerXAnchor),
            list.widthAnchor.constraint(equalTo: accept.widthAnchor),
            scroll.contentLayoutGuide.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        scroll.flashScrollIndicators()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in self?.scroll.flashScrollIndicators() }
    }

    private func label(_ text: String, size: CGFloat, weight: UIFont.Weight = .regular, color: UIColor) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: size, weight: weight))
        label.adjustsFontForContentSizeCategory = true
        label.textColor = color
        label.numberOfLines = 0
        return label
    }

    private func heading(_ text: String, size: CGFloat, weight: UIFont.Weight) -> UILabel {
        let label = label(text, size: size, weight: weight, color: Appearance.ink)
        label.accessibilityTraits = .header
        return label
    }

    private func row(_ item: ConsentWording.Item) -> UIView {
        let line = UIView()
        line.backgroundColor = Appearance.edge
        line.heightAnchor.constraint(equalToConstant: 1).isActive = true
        let row = UIStackView(arrangedSubviews: [
            line,
            heading(item.title, size: 16, weight: .semibold),
            label(item.text, size: 15, color: Appearance.dim),
        ])
        row.axis = .vertical
        row.spacing = 4
        row.setCustomSpacing(14, after: line)
        return row
    }

    private func accepted() {
        accept.isEnabled = false
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        onAccept()
    }
}
