import UIKit

final class PairViewController: UIViewController, UITextFieldDelegate {
    static let fieldLabel = "Pairing code"
    static let title = "Pair this phone"
    static let hint = "Code from your Mac"
    private static let margin: CGFloat = 20
    private static let gap: CGFloat = 6
    private static let dashWidth: CGFloat = 14
    private static let rowMax: CGFloat = 8 * 44 + 8 * gap + dashWidth

    private let server: URL
    private let onPaired: (Bool) -> Void
    private let onRefused: (String) -> Void
    private var code = PairCode()
    private var busy = false
    private var settled = false

    private let heading = UILabel()
    private let host = UILabel()
    private let message = UILabel()
    private let close = UIButton(configuration: .plain())
    private let field = CodeField()
    private let row = UIStackView()
    private let holder = UIView()
    private var boxes: [CodeBox] = []
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let status = UILabel()
    private var rowHeight: NSLayoutConstraint!
    private var rowWidth: NSLayoutConstraint!

    init(server: URL, onPaired: @escaping (Bool) -> Void, onRefused: @escaping (String) -> Void) {
        self.server = server
        self.onPaired = onPaired
        self.onRefused = onRefused
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Appearance.ground
        sheetPresentationController?.prefersGrabberVisible = true

        heading.text = Self.title
        heading.font = .systemFont(ofSize: 17, weight: .semibold)
        heading.textColor = Appearance.ink
        heading.accessibilityTraits = .header

        host.text = [server.host, server.port.map(String.init)].compactMap { $0 }.joined(separator: ":")
        host.font = .systemFont(ofSize: 13)
        host.textColor = Appearance.dim
        host.lineBreakMode = .byTruncatingMiddle
        host.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        let titles = UIStackView(arrangedSubviews: [heading, host])
        titles.axis = .vertical
        titles.spacing = 2

        close.configuration?.title = "Not now"
        close.configuration?.baseForegroundColor = Appearance.on
        close.configuration?.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 0)
        close.setContentHuggingPriority(.required, for: .horizontal)
        close.setContentCompressionResistancePriority(.required, for: .horizontal)
        close.addAction(UIAction { [weak self] _ in self?.dismiss(animated: true) }, for: .primaryActionTriggered)

        let header = UIStackView(arrangedSubviews: [titles, close])
        header.axis = .horizontal
        header.alignment = .center
        header.spacing = 8

        message.text = Self.hint
        message.font = .systemFont(ofSize: 15)
        message.textColor = Appearance.dim

        row.axis = .horizontal
        row.spacing = Self.gap
        row.accessibilityElementsHidden = true
        row.translatesAutoresizingMaskIntoConstraints = false
        holder.addSubview(row)
        let dash = UIView()
        let bar = UIView()
        bar.backgroundColor = Appearance.dim
        bar.layer.cornerRadius = 1
        bar.translatesAutoresizingMaskIntoConstraints = false
        dash.addSubview(bar)
        for i in 0..<PairCode.length {
            if i == PairCode.group { row.addArrangedSubview(dash) }
            let box = CodeBox()
            boxes.append(box)
            row.addArrangedSubview(box)
        }
        rowHeight = row.heightAnchor.constraint(equalToConstant: 48)
        rowWidth = row.widthAnchor.constraint(equalToConstant: 280)

        spinner.hidesWhenStopped = true
        spinner.color = Appearance.dim
        status.font = .systemFont(ofSize: 15)
        status.numberOfLines = 0
        let statusRow = UIStackView(arrangedSubviews: [spinner, status])
        statusRow.axis = .horizontal
        statusRow.alignment = .center
        statusRow.spacing = 8

        let column = UIStackView(arrangedSubviews: [header, message, holder, statusRow])
        column.axis = .vertical
        column.spacing = 12
        column.setCustomSpacing(4, after: holder)
        column.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(column)

        field.delegate = self
        field.keyboardType = .asciiCapable
        field.autocapitalizationType = .allCharacters
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartDashesType = .no
        field.smartQuotesType = .no
        field.smartInsertDeleteType = .no
        field.inlinePredictionType = .no
        field.textContentType = .oneTimeCode
        field.textColor = .clear
        field.tintColor = .clear
        field.accessibilityLabel = Self.fieldLabel
        field.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(field)

        let safe = view.safeAreaLayoutGuide
        var all = [
            column.topAnchor.constraint(equalTo: safe.topAnchor, constant: 18),
            column.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: Self.margin),
            column.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -Self.margin),
            header.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            row.topAnchor.constraint(equalTo: holder.topAnchor),
            row.bottomAnchor.constraint(equalTo: holder.bottomAnchor),
            row.leadingAnchor.constraint(equalTo: holder.leadingAnchor),
            rowHeight!,
            rowWidth!,
            statusRow.heightAnchor.constraint(greaterThanOrEqualToConstant: 36),
            dash.widthAnchor.constraint(equalToConstant: Self.dashWidth),
            bar.widthAnchor.constraint(equalToConstant: 10),
            bar.heightAnchor.constraint(equalToConstant: 2),
            bar.centerXAnchor.constraint(equalTo: dash.centerXAnchor),
            bar.centerYAnchor.constraint(equalTo: dash.centerYAnchor),
            field.topAnchor.constraint(equalTo: row.topAnchor),
            field.bottomAnchor.constraint(equalTo: row.bottomAnchor),
            field.leadingAnchor.constraint(equalTo: row.leadingAnchor),
            field.trailingAnchor.constraint(equalTo: row.trailingAnchor),
        ]
        for box in boxes.dropFirst() { all.append(box.widthAnchor.constraint(equalTo: boxes[0].widthAnchor)) }
        NSLayoutConstraint.activate(all)

        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitVerticalSizeClass.self]) {
            (self: Self, _: UITraitCollection) in
            self.fit()
            self.paint()
        }
        fit()
        paint()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let width = min(holder.bounds.width, Self.rowMax)
        if width > 0, rowWidth.constant != width { rowWidth.constant = width }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        field.becomeFirstResponder()
    }

    private func fit() {
        let short = traitCollection.verticalSizeClass == .compact
        message.isHidden = short
        rowHeight.constant = short ? 44 : 48
    }

    private func paint() {
        field.text = code.text
        let chars = Array(code.text)
        for (i, box) in boxes.enumerated() {
            box.show(i < chars.count ? chars[i] : nil, current: !busy && !settled && i == chars.count)
        }
    }

    private func say(_ text: String?, color: UIColor? = nil) {
        status.text = text
        status.textColor = color ?? Appearance.dim
    }

    func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange,
                   replacementString string: String) -> Bool {
        guard !busy, !settled else { return false }
        let changed = string.isEmpty ? code.deleteBackward() : code.insert(string)
        guard changed else { return false }
        say(nil)
        paint()
        if code.isComplete { send() }
        return false
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool { false }

    func textFieldDidChangeSelection(_ textField: UITextField) {
        let end = textField.endOfDocument
        guard let now = textField.selectedTextRange, now.start != end || now.end != end else { return }
        textField.selectedTextRange = textField.textRange(from: end, to: end)
    }

    private func send() {
        busy = true
        isModalInPresentation = true
        spinner.startAnimating()
        say("Pairing")
        paint()
        let entered = code.text
        Task {
            let result = await LocalApps.shared.pair(code: entered, server: server)
            finish(result)
        }
    }

    private func finish(_ result: LocalApps.PairResult) {
        busy = false
        isModalInPresentation = false
        spinner.stopAnimating()
        switch result {
        case .paired:
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            let done = onPaired
            guard let presenter = presentingViewController else { return done(false) }
            guard presentedViewController == nil else {
                settled = true
                say("Paired", color: Appearance.ok)
                close.configuration?.title = "Done"
                field.resignFirstResponder()
                paint()
                return done(true)
            }
            presenter.dismiss(animated: true) { done(false) }
        case .wrongCode:
            refuse("Wrong code")
        case .failed(let why):
            refuse(why)
        case .busy:
            refuse("Pairing in progress")
        }
    }

    private func refuse(_ why: String) {
        guard presentingViewController != nil else { return onRefused(why) }
        code.clear()
        say(why, color: Appearance.bad)
        paint()
        UINotificationFeedbackGenerator().notificationOccurred(.error)
        UIAccessibility.post(notification: .announcement, argument: why)
        field.becomeFirstResponder()
    }
}

private final class CodeBox: UIView {
    private let label = UILabel()

    init() {
        super.init(frame: .zero)
        backgroundColor = Appearance.tile
        layer.cornerRadius = 10
        layer.cornerCurve = .continuous
        label.font = .monospacedSystemFont(ofSize: 26, weight: .semibold)
        label.textColor = Appearance.ink
        label.textAlignment = .center
        label.adjustsFontSizeToFitWidth = true
        label.minimumScaleFactor = 0.6
        label.translatesAutoresizingMaskIntoConstraints = false
        addSubview(label)
        NSLayoutConstraint.activate([
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
            label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 2),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -2),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(_ character: Character?, current: Bool) {
        label.text = character.map { String($0) }
        layer.borderWidth = current ? 2 : 1
        layer.borderColor = (current ? Appearance.on : Appearance.edge).resolvedColor(with: traitCollection).cgColor
    }
}

private final class CodeField: UITextField {
    override func caretRect(for position: UITextPosition) -> CGRect { .zero }

    override func selectionRects(for range: UITextRange) -> [UITextSelectionRect] { [] }

    override func closestPosition(to point: CGPoint) -> UITextPosition? { endOfDocument }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        action == #selector(paste(_:)) && UIPasteboard.general.hasStrings
    }

    override var accessibilityValue: String? {
        get { (text ?? "").map { String($0) }.joined(separator: " ") }
        set {}
    }
}
