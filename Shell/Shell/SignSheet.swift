import UIKit

class SignSheet: UIViewController {
    private static let margin: CGFloat = 20
    private static let top: CGFloat = 18
    private static let bottom: CGFloat = 12

    private let heading: String
    private let sub: String?
    private let action: String
    private let fitsContent: Bool
    private let sign: @MainActor () async throws -> String
    private var done: ((Result<String, Error>) -> Void)?
    private var outcome: Result<String, Error> = .failure(BridgeError(MergeApproval.cancelled))

    private let column = UIStackView()
    private let status = UILabel()
    private let close = UIButton(configuration: .plain())
    private let go = UIButton(configuration: .filled())

    init(heading: String, sub: String? = nil, action: String, fitsContent: Bool = false,
         sign: @escaping @MainActor () async throws -> String, done: @escaping (Result<String, Error>) -> Void) {
        self.heading = heading
        self.sub = sub
        self.action = action
        self.fitsContent = fitsContent
        self.sign = sign
        self.done = done
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit { done?(outcome) }

    func fill(_ list: UIStackView) {}

    func finish(_ result: Result<String, Error>) {
        let report = done
        done = nil
        report?(result)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Appearance.ground
        sheetPresentationController?.prefersGrabberVisible = true

        let title = label(heading, size: 17, weight: .semibold, color: Appearance.ink)
        title.accessibilityTraits = .header
        let titles = UIStackView(arrangedSubviews: [title])
        if let sub { titles.addArrangedSubview(label(sub, size: 13, color: Appearance.dim)) }
        titles.axis = .vertical
        titles.spacing = 2

        close.configuration?.title = "Not now"
        close.configuration?.baseForegroundColor = Appearance.on
        close.configuration?.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 0)
        close.setContentHuggingPriority(.required, for: .horizontal)
        close.setContentCompressionResistancePriority(.required, for: .horizontal)
        close.addAction(UIAction { [weak self] _ in self?.dismiss(animated: true) }, for: .primaryActionTriggered)

        let header = UIStackView(arrangedSubviews: [titles, close])
        header.alignment = .center
        header.spacing = 8

        let list = UIStackView()
        list.axis = .vertical
        list.spacing = 8
        fill(list)
        list.translatesAutoresizingMaskIntoConstraints = false
        let scroll = UIScrollView()
        scroll.alwaysBounceVertical = false
        scroll.addSubview(list)

        status.font = .systemFont(ofSize: 15)
        status.textColor = Appearance.bad
        status.numberOfLines = 0
        status.isHidden = true

        go.configuration?.title = action
        go.configuration?.baseBackgroundColor = Appearance.on
        go.configuration?.baseForegroundColor = Appearance.ground
        go.configuration?.cornerStyle = .large
        go.addAction(UIAction { [weak self] _ in self?.approve() }, for: .primaryActionTriggered)

        for part in [header, scroll, status, go] { column.addArrangedSubview(part) }
        column.axis = .vertical
        column.spacing = 12
        column.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(column)

        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            column.topAnchor.constraint(equalTo: safe.topAnchor, constant: Self.top),
            column.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: Self.margin),
            column.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -Self.margin),
            column.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -Self.bottom),
            header.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            go.heightAnchor.constraint(equalToConstant: 50),
            list.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            list.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            list.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            list.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            list.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
        ])
        guard fitsContent else { return }
        let whole = scroll.frameLayoutGuide.heightAnchor.constraint(equalTo: list.heightAnchor)
        whole.priority = .defaultLow
        whole.isActive = true
        sheetPresentationController?.detents = [.custom { [weak self] context in
            self.map { min($0.fittingHeight, context.maximumDetentValue) }
        }]
        sheetPresentationController?.prefersEdgeAttachedInCompactHeight = true
    }

    private var laidOut: CGFloat = 0

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let width = view.safeAreaLayoutGuide.layoutFrame.width
        guard fitsContent, width != laidOut else { return }
        laidOut = width
        sheetPresentationController?.invalidateDetents()
    }

    private var fittingHeight: CGFloat {
        let safe = view.safeAreaLayoutGuide.layoutFrame.width
        let width = (safe > 0 ? safe : view.bounds.width) - 2 * Self.margin
        let fitted = column.systemLayoutSizeFitting(CGSize(width: width, height: 0),
                                                    withHorizontalFittingPriority: .required,
                                                    verticalFittingPriority: .fittingSizeLevel)
        return fitted.height + Self.top + Self.bottom
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || presentingViewController == nil { finish(outcome) }
    }

    func label(_ text: String, size: CGFloat, weight: UIFont.Weight = .regular, color: UIColor) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .systemFont(ofSize: size, weight: weight)
        label.textColor = color
        label.numberOfLines = 0
        return label
    }

    private func say(_ why: String?) {
        status.text = why
        status.isHidden = why == nil
        if fitsContent { sheetPresentationController?.animateChanges { sheetPresentationController?.invalidateDetents() } }
        if let why { UIAccessibility.post(notification: .announcement, argument: why) }
    }

    private func leave() {
        presentingViewController?.dismiss(animated: true)
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard let self, done != nil else { return }
            close.isEnabled = true
            isModalInPresentation = false
            finish(outcome)
        }
    }

    private func approve() {
        go.isEnabled = false
        close.isEnabled = false
        isModalInPresentation = true
        say(nil)
        Task {
            do {
                outcome = .success(try await sign())
                leave()
            } catch {
                go.isEnabled = true
                close.isEnabled = true
                isModalInPresentation = false
                let why = (error as? BridgeError)?.message ?? error.localizedDescription
                if why != MergeApproval.cancelled { say(why) }
            }
        }
    }
}
