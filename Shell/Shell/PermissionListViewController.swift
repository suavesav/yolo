import UIKit

final class PermissionListViewController: UIViewController {
    static let title = "App permissions"
    static let empty = "No app has asked yet"
    private static let margin: CGFloat = 20

    private let store: AppPermissions
    private let names: AppNames
    private let off = SystemPermission.allCases.filter { $0.system == .refused }

    init(store: AppPermissions, names: AppNames) {
        self.store = store
        self.names = names
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Appearance.ground
        sheetPresentationController?.prefersGrabberVisible = true

        let heading = label(Self.title, size: 17, weight: .semibold, color: Appearance.ink)
        heading.accessibilityTraits = .header
        let close = UIButton(configuration: .plain())
        close.configuration?.title = "Done"
        close.configuration?.baseForegroundColor = Appearance.on
        close.configuration?.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 0)
        close.setContentHuggingPriority(.required, for: .horizontal)
        close.setContentCompressionResistancePriority(.required, for: .horizontal)
        close.addAction(UIAction { [weak self] _ in self?.dismiss(animated: true) }, for: .primaryActionTriggered)
        let header = UIStackView(arrangedSubviews: [heading, close])
        header.alignment = .center
        header.spacing = 8

        let list = UIStackView()
        list.axis = .vertical
        list.spacing = 8
        if !off.isEmpty {
            let rows = tile(off.map(offRow))
            list.addArrangedSubview(rows)
            list.setCustomSpacing(20, after: rows)
        }
        for app in store.apps {
            let name = label(names.name(of: app), size: 15, weight: .semibold, color: Appearance.ink)
            list.addArrangedSubview(name)
            let rows = tile(SystemPermission.allCases.compactMap { row(app, $0) })
            list.addArrangedSubview(rows)
            list.setCustomSpacing(20, after: rows)
        }
        if store.apps.isEmpty, off.isEmpty { list.addArrangedSubview(label(Self.empty, size: 15, color: Appearance.dim)) }
        list.translatesAutoresizingMaskIntoConstraints = false
        let scroll = UIScrollView()
        scroll.alwaysBounceVertical = false
        scroll.addSubview(list)

        let column = UIStackView(arrangedSubviews: [header, scroll])
        column.axis = .vertical
        column.spacing = 12
        column.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(column)

        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            column.topAnchor.constraint(equalTo: safe.topAnchor, constant: 18),
            column.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: Self.margin),
            column.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -Self.margin),
            column.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            header.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            list.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            list.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -12),
            list.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            list.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            list.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
        ])
    }

    private func label(_ text: String, size: CGFloat, weight: UIFont.Weight = .regular, color: UIColor) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .systemFont(ofSize: size, weight: weight)
        label.textColor = color
        label.numberOfLines = 0
        return label
    }

    private func offRow(_ permission: SystemPermission) -> UIView {
        let open = UIButton(configuration: .plain())
        open.configuration?.title = "Settings"
        open.configuration?.baseForegroundColor = Appearance.on
        open.configuration?.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 0)
        open.accessibilityLabel = "Settings, \(permission.title)"
        open.addAction(UIAction { _ in
            guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
            UIApplication.shared.open(url)
        }, for: .primaryActionTriggered)
        return line(label("\(permission.title) is off in iOS", size: 16, color: Appearance.ink), open)
    }

    private func row(_ app: String, _ permission: SystemPermission) -> UIView? {
        guard let answer = store.answer(app, permission) else { return nil }
        let toggle = UISwitch()
        toggle.isOn = answer
        toggle.onTintColor = Appearance.on
        toggle.accessibilityLabel = "\(names.name(of: app)), \(permission.title)"
        toggle.addAction(UIAction { [store, weak toggle] _ in
            guard let toggle else { return }
            guard store.answer(app, permission) != nil else { return toggle.setOn(false, animated: true) }
            store.set(toggle.isOn, app, permission)
            if !toggle.isOn { PermissionGate.turnedOff(permission) }
        }, for: .valueChanged)
        let title = label(permission.title, size: 16, color: Appearance.ink)
        title.isAccessibilityElement = false
        return line(title, toggle)
    }

    private func line(_ title: UIView, _ control: UIView) -> UIView {
        control.setContentHuggingPriority(.required, for: .horizontal)
        control.setContentCompressionResistancePriority(.required, for: .horizontal)
        let row = UIStackView(arrangedSubviews: [title, control])
        row.alignment = .center
        row.spacing = 12
        row.isLayoutMarginsRelativeArrangement = true
        row.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 8, leading: 14, bottom: 8, trailing: 14)
        row.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
        return row
    }

    private func tile(_ rows: [UIView]) -> UIView {
        let stack = UIStackView()
        stack.axis = .vertical
        for (i, row) in rows.enumerated() {
            if i > 0 {
                let line = UIView()
                line.backgroundColor = Appearance.edge
                line.heightAnchor.constraint(equalToConstant: 1).isActive = true
                stack.addArrangedSubview(line)
            }
            stack.addArrangedSubview(row)
        }
        stack.backgroundColor = Appearance.tile
        stack.layer.cornerRadius = 14
        stack.layer.cornerCurve = .continuous
        stack.clipsToBounds = true
        return stack
    }
}
