import UIKit

final class AskViewController: UIViewController {
    private static let margin: CGFloat = 20

    let question: PermissionQuestion
    private let name: String
    private var done: ((Bool?) -> Void)?
    private var choice: Bool?
    private var closed = false
    private var taps = EarlyTaps()

    private let column = UIStackView()
    private let refuse = UIButton(configuration: .filled())
    private let allow = UIButton(configuration: .filled())

    init(question: PermissionQuestion, name: String, done: @escaping (Bool?) -> Void) {
        self.question = question
        self.name = name
        self.done = done
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
        isModalInPresentation = true
        preferredContentSize = CGSize(width: 420, height: 0)
        guard let sheet = sheetPresentationController else { return }
        sheet.detents = [.custom { [weak self] _ in self?.height }]
        sheet.prefersEdgeAttachedInCompactHeight = true
        sheet.widthFollowsPreferredContentSizeWhenEdgeAttached = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit { done?(nil) }

    func finish(_ answer: Bool?) {
        let report = done
        done = nil
        report?(answer)
    }

    func close() {
        guard choice == nil else { return }
        closed = true
        if !isBeingPresented { presentingViewController?.dismiss(animated: true) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Appearance.ground

        let symbol = UIImageView(image: UIImage(systemName: question.permission.symbol))
        symbol.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 22, weight: .medium)
        symbol.tintColor = Appearance.on
        symbol.contentMode = .center
        symbol.backgroundColor = Appearance.tile
        symbol.layer.cornerRadius = 12
        symbol.layer.cornerCurve = .continuous
        symbol.isAccessibilityElement = false

        let heading = UILabel()
        heading.text = "Allow “\(name)” to use \(question.permission.asked)?"
        heading.font = .systemFont(ofSize: 20, weight: .semibold)
        heading.textColor = Appearance.ink
        heading.numberOfLines = 0
        heading.accessibilityTraits = .header
        let titles = UIStackView(arrangedSubviews: [heading])
        titles.axis = .vertical
        titles.spacing = 4
        if case .preview = question.asker {
            let sub = UILabel()
            sub.text = "Preview"
            sub.font = .systemFont(ofSize: 15)
            sub.textColor = Appearance.dim
            titles.addArrangedSubview(sub)
        }
        let top = UIStackView(arrangedSubviews: [symbol, titles])
        top.alignment = .center
        top.spacing = 14

        dress(refuse, "Don't Allow", back: Appearance.tile, ink: Appearance.ink)
        dress(allow, "Allow", back: Appearance.on, ink: Appearance.ground)
        for button in [refuse, allow] {
            button.addAction(UIAction { [weak self] _ in self?.taps.down() }, for: .touchDown)
            button.addAction(UIAction { [weak self] _ in self?.taps.cancelled() }, for: [.touchCancel, .touchUpOutside])
            button.isExclusiveTouch = true
        }
        refuse.addAction(UIAction { [weak self] _ in self?.choose(false) }, for: .primaryActionTriggered)
        allow.addAction(UIAction { [weak self] _ in self?.choose(true) }, for: .primaryActionTriggered)
        let buttons = UIStackView(arrangedSubviews: [refuse, allow])
        buttons.distribution = .fillEqually
        buttons.spacing = 12

        column.addArrangedSubview(top)
        column.addArrangedSubview(buttons)
        column.axis = .vertical
        column.spacing = 24
        column.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(column)

        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            column.topAnchor.constraint(equalTo: safe.topAnchor, constant: 24),
            column.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: Self.margin),
            column.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -Self.margin),
            symbol.widthAnchor.constraint(equalToConstant: 48),
            symbol.heightAnchor.constraint(equalToConstant: 48),
            refuse.heightAnchor.constraint(equalToConstant: 50),
        ])
    }

    private var height: CGFloat {
        let across = laidOut > 0 ? view.safeAreaLayoutGuide.layoutFrame.width : preferredContentSize.width
        let fitted = column.systemLayoutSizeFitting(CGSize(width: across - 2 * Self.margin, height: UIView.layoutFittingCompressedSize.height),
                                                    withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
        return 24 + fitted.height + 12
    }

    private var laidOut: CGFloat = 0

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard view.bounds.width != laidOut else { return }
        laidOut = view.bounds.width
        sheetPresentationController?.invalidateDetents()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if closed { return close() }
        taps.shown()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if choice == nil, isBeingDismissed || presentingViewController == nil { finish(nil) }
    }

    private func choose(_ allowed: Bool) {
        guard !closed else { return close() }
        guard taps.up() else { return }
        guard choice == nil else { return }
        choice = allowed
        dismiss(animated: true) { self.finish(allowed) }
    }

    private func dress(_ button: UIButton, _ title: String, back: UIColor, ink: UIColor) {
        button.configuration?.title = title
        button.configuration?.baseBackgroundColor = back
        button.configuration?.baseForegroundColor = ink
        button.configuration?.cornerStyle = .large
    }
}

extension SystemPermission {
    var symbol: String {
        switch self {
        case .photos: return "photo.on.rectangle"
        case .microphone: return "mic.fill"
        case .speech: return "waveform"
        }
    }
}
