import UIKit
import WebKit

final class ShellViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, UIGestureRecognizerDelegate {
    static weak var shared: ShellViewController?
    static let home = AppOrigin.home
    private static let activeSyncInterval: TimeInterval = 30

    private(set) var webView: WKWebView!
    private var failedURL: URL?
    private var lastActiveSync: Date?
    private var shaking = false

    override var canBecomeFirstResponder: Bool { true }
    override var preferredStatusBarStyle: UIStatusBarStyle { darkGround ? .lightContent : .darkContent }

    private var darkGround = false
    private var groundWatch: NSKeyValueObservation?

    private func groundChanged() {
        let ground = Appearance.pageGround(webView, traits: traitCollection)
        view.backgroundColor = ground
        darkGround = Appearance.isDark(ground, traits: traitCollection)
        setNeedsStatusBarAppearanceUpdate()
    }

    private let shellView = ShellView()

    override func loadView() { view = shellView }

    override func viewDidLoad() {
        super.viewDidLoad()
        Self.shared = self
        view.backgroundColor = Appearance.ground

        let webView = Self.makeWebView(in: view)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        self.webView = webView
        shellView.page = webView
        shellView.onPageTouch = { PermissionGate.pageTouched() }
        groundWatch = Appearance.watch(webView) { [weak self] in self?.groundChanged() }
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _: UITraitCollection) in
            self.groundChanged()
        }
        groundChanged()

        let pill = PreviewPill()
        pill.isHidden = true
        pill.onChange = { [weak self] in self?.changePreview() }
        pill.onMerge = { [weak self] in self?.mergePreview() }
        pill.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(pill)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            pill.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -12),
            pill.centerXAnchor.constraint(equalTo: guide.centerXAnchor),
            pill.leadingAnchor.constraint(greaterThanOrEqualTo: guide.leadingAnchor, constant: 16),
        ])
        self.pill = pill

        let press = UILongPressGestureRecognizer(target: self, action: #selector(serverPress(_:)))
        press.numberOfTouchesRequired = 3
        press.delegate = self
        webView.addGestureRecognizer(press)

        for side in [UIRectEdge.left, .right] {
            let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeSwipe(_:)))
            edge.edges = side
            edge.delegate = self
            edge.cancelsTouchesInView = true
            webView.addGestureRecognizer(edge)
            edgeRecognizers.append(edge)
        }

        let apps = LocalApps.shared
        apps.onChange = { [weak self] n, event in self?.didSync(changed: n, event: event) }
        apps.onNeedsPairing = { [weak self] in self?.askToPairIfNeeded() }
        NotificationCenter.default.addObserver(self, selector: #selector(willEnterForeground),
                                               name: UIApplication.willEnterForegroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(didBecomeActive),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(didEnterBackground),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
        lastActiveSync = Date()
        if apps.hasHome {
            loadHome()
            Task { _ = try? await apps.sync() }
        } else {
            showWelcome()
        }
    }

    private static let welcomeMin: TimeInterval = 2.2
    private static let welcomeExit: TimeInterval = 0.55
    private static let welcomeLoad: TimeInterval = 10
    private var welcoming = false
    private var welcomePage: WKNavigation?
    private var welcomeUntil = Date.distantPast

    private func loadWelcome() {
        welcomeUntil = Date(timeIntervalSinceNow: Self.welcomeLoad)
        welcomePage = webView.loadHTMLString(ErrorPage.html(mode: .welcome), baseURL: nil)
    }

    func showWelcome() {
        guard !welcoming else { return }
        welcoming = true
        _ = closeLog()
        loadWelcome()
        failedURL = Self.home
        Task {
            var failure: String?
            do {
                _ = try await LocalApps.shared.sync()
            } catch {
                if !LocalApps.shared.hasHome { failure = error.localizedDescription }
            }
            while Date() < welcomeUntil { try? await Task.sleep(nanoseconds: 50_000_000) }
            welcoming = false
            guard failedURL == Self.home else { return }
            if let failure {
                webView.evaluateJavaScript("yoloFail(\(ErrorPage.jsString(failure)))") { _, error in
                    guard error != nil, self.failedURL == Self.home else { return }
                    self.showError(message: failure, url: Self.home)
                }
                return
            }
            guard LocalApps.shared.hasHome else {
                webView.evaluateJavaScript("yoloFail(\"bad manifest\")", completionHandler: nil)
                return
            }
            webView.evaluateJavaScript("yoloExit()", completionHandler: nil)
            try? await Task.sleep(nanoseconds: UInt64(Self.welcomeExit * 1_000_000_000))
            guard failedURL == Self.home else { return }
            loadHome()
        }
    }

    static func makeConfiguration() -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(PhotoSchemeHandler(), forURLScheme: "photo")
        config.setURLSchemeHandler(YoloSchemeHandler(), forURLScheme: "yolo")
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let content = config.userContentController
        #if YOLO_UITEST
        content.addScriptMessageHandler(LoggedBridge(BridgeDispatcher()), contentWorld: .page, name: BridgeDispatcher.name)
        ShellLog.install(on: content)
        #else
        content.addScriptMessageHandler(BridgeDispatcher(), contentWorld: .page, name: BridgeDispatcher.name)
        #endif
        if let path = Bundle.main.path(forResource: "native", ofType: "js"),
           let source = try? String(contentsOfFile: path, encoding: .utf8) {
            content.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        content.addUserScript(WKUserScript(source: noWebSpeech, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        return config
    }

    private static let noWebSpeech = "delete window.SpeechRecognition; delete window.webkitSpeechRecognition;"

    static func makeWebView(in view: UIView) -> WKWebView {
        let webView = WKWebView(frame: view.bounds, configuration: makeConfiguration())
        webView.isInspectable = true
        webView.allowsBackForwardNavigationGestures = false
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        return webView
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        becomeFirstResponder()
    }

    private let storageMove = StorageMove()
    private var opening: URL?

    private func open(_ url: URL) {
        guard let app = Self.appDir(url), !StorageMove.isDone(app), Self.isLauncherView(webView),
              Grants.committedOrigin(of: webView) == Grants.originKey(Self.home) else {
            load(url)
            return
        }
        guard opening != url else { return }
        opening = url
        let apps = Set(LocalApps.shared.files.compactMap { file -> String? in
            let parts = file.path.split(separator: "/")
            return parts.count > 2 && parts[0] == "a" ? String(parts[1]) : nil
        })
        Task {
            let ready = await storageMove.prepare(app, from: webView, apps: apps)
            guard opening == url else { return }
            opening = nil
            guard ready else { return }
            load(url)
        }
    }

    func load(_ url: URL) {
        opening = nil
        failedURL = nil
        webView.load(URLRequest(url: url))
    }

    func loadHome() {
        setPreview(nil)
        guard LocalApps.shared.hasHome else {
            if !welcoming { showWelcome() }
            return
        }
        load(Self.home)
    }

    func reloadFront() {
        if let log = logController { log.webView.reload() } else { reload() }
    }

    func reload() {
        if let url = failedURL {
            if url == Self.home { loadHome() } else { load(url) }
        } else if webView.url == nil {
            loadHome()
        } else {
            webView.reload()
        }
    }

    private func didSync(changed n: Int, event: Bool) {
        tellLog()
        guard !shaking, failedURL == nil, let url = webView.url else { return }
        if Self.isLauncher(url) {
            if Self.isLauncherView(webView) { reloadLauncher() } else { load(url) }
        } else if event {
            webView.evaluateJavaScript(
                "window.dispatchEvent(new CustomEvent('yolo:updated', { detail: { changed: \(n) } }))")
        }
    }

    private func reloadLauncher() {
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('yolo:synced', { cancelable: true }))") { [weak self] go, _ in
            guard let self, go as? Bool != false, !self.shaking, self.failedURL == nil,
                  Self.isLauncherView(self.webView), let url = self.webView.url, Self.isLauncher(url) else { return }
            self.webView.reload()
        }
    }

    private var filesAtStart: [LocalApps.Entry] = []
    private var loadedApp: (dir: String, files: [String: String])?

    var appChanged: Bool {
        guard let loadedApp else { return false }
        let now = LocalApps.hashes(of: loadedApp.dir, in: LocalApps.shared.files)
        return !now.isEmpty && now != loadedApp.files
    }

    func reloadApp() -> Bool {
        guard closeLog() else { return false }
        if let dir = loadedApp?.dir, webView.url.flatMap(Self.appDir) != dir,
           let url = AppOrigin.url(of: dir) {
            load(url)
        } else {
            reload()
        }
        return true
    }

    private func tellLog() {
        logController?.webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('yolo:app'))",
                                                   completionHandler: nil)
    }

    @objc private func didEnterBackground() {
        for page in [webView, logController?.webView] where Self.isLauncherView(page) {
            page?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('yolo:left'))", completionHandler: nil)
        }
    }

    @objc private func didBecomeActive() {
        askToPairIfNeeded()
        let retrying = failedURL != nil && !welcoming
        if !retrying, let last = lastActiveSync, Date().timeIntervalSince(last) < Self.activeSyncInterval { return }
        lastActiveSync = Date()
        Task {
            guard (try? await LocalApps.shared.sync()) != nil, failedURL != nil, !welcoming else { return }
            reload()
        }
    }

    override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        guard motion == .motionShake else {
            super.motionEnded(motion, with: event)
            return
        }
        guard !shaking, !welcoming else { return }
        shaking = true
        _ = closeLog()
        Task {
            _ = try? await LocalApps.shared.sync()
            shaking = false
            if failedURL.map({ $0 != Self.home }) ?? webView.url.map({ !Self.isLauncher($0) }) ?? false { loadHome() } else { reload() }
        }
    }

    private static func isLauncher(_ url: URL) -> Bool {
        if url.scheme?.lowercased() == "yolo", url.host != AppOrigin.launcherHost { return false }
        let p = url.path(percentEncoded: true)
        return p == "/" || p == "/index.html"
    }

    private static let launcherViews = NSHashTable<WKWebView>.weakObjects()

    static func isLauncherView(_ webView: WKWebView?) -> Bool {
        guard let webView else { return false }
        return launcherViews.contains(webView)
    }

    static func didCommit(_ webView: WKWebView, openedPreview: Bool = false, handOff: Bool = false, cardAt: String? = nil) {
        if let url = webView.url, isLauncher(url), isBridgeOrigin(url) {
            launcherViews.add(webView)
        } else {
            launcherViews.remove(webView)
        }
        if let url = webView.url, isBridgeOrigin(url) {
            Grants.didCommit(webView, url: url, openedPreview: openedPreview, handOff: handOff, cardAt: cardAt)
        } else {
            Grants.forget(webView)
        }
    }

    static func isBridgeOrigin(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return false }
        if scheme == "yolo" { return AppOrigin.isKnown(host: url.host) }
        let server = Settings.serverURL
        return scheme == server.scheme?.lowercased() && host == server.host?.lowercased()
            && Settings.port(url) == Settings.port(server)
    }

    static func answer(_ challenge: URLAuthenticationChallenge, in webView: WKWebView,
                       completionHandler: @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) -> Bool {
        guard MacKey.guards(challenge.protectionSpace, server: Settings.serverURL) else {
            completionHandler(.performDefaultHandling, nil)
            return true
        }
        let (answer, credential) = MacKey.answer(challenge)
        completionHandler(answer, credential)
        guard answer != .useCredential else { return true }
        #if YOLO_UITEST
        ShellLog.hostRefused()
        #endif
        if isLauncherView(webView) {
            webView.evaluateJavaScript(
                "window.dispatchEvent(new CustomEvent('yolo:refused', { detail: { error: \(ErrorPage.jsString(MacKey.refusal)) } }))",
                completionHandler: nil)
        }
        return false
    }

    private var refusedLoad = false

    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if !Self.answer(challenge, in: webView, completionHandler: completionHandler) { refusedLoad = true }
    }

    private(set) weak var logController: LogViewController?
    private var edgeRecognizers: [UIScreenEdgePanGestureRecognizer] = []

    func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard edgeRecognizers.contains(where: { $0 === g }) else { return true }
        return failedURL != Self.home && !Self.isLauncherView(webView)
    }

    private static let appPaths = [
        try! NSRegularExpression(pattern: "^/a/([a-z0-9-]+)/"),
        try! NSRegularExpression(pattern: "^/preview/[a-z0-9-]+/a/([a-z0-9-]+)/"),
    ]

    static func appDir(_ url: URL) -> String? {
        let path = url.path(percentEncoded: true)
        let range = NSRange(path.startIndex..., in: path)
        for re in appPaths {
            if let m = re.firstMatch(in: path, range: range), let r = Range(m.range(at: 1), in: path) {
                let app = String(path[r])
                if url.scheme?.lowercased() == "yolo", AppOrigin.app(host: url.host) != app { return nil }
                return app
            }
        }
        return nil
    }

    @objc private func edgeSwipe(_ g: UIScreenEdgePanGestureRecognizer) {
        guard g.state == .ended, failedURL != Self.home, !Self.isLauncherView(webView) else { return }
        let dx = g.translation(in: view).x
        if g.edges == .left, dx >= 60 {
            loadHome()
            Task { _ = try? await LocalApps.shared.syncAfresh() }
        } else if g.edges == .right, dx <= -60, failedURL == nil, let app = Grants.app(of: webView) {
            openLog(app: app)
        }
    }

    func openLog(app: String, build: String? = nil) {
        let hash = "#log/" + app + (build.map { "/" + $0 } ?? "")
        guard logController == nil, presentedViewController == nil,
              let url = URL(string: "?over=1" + hash, relativeTo: Self.home)?.absoluteURL else { return }
        let vc = LogViewController(url: url)
        vc.modalPresentationStyle = .overFullScreen
        vc.modalPresentationCapturesStatusBarAppearance = true
        Self.slide(view.window, from: .fromRight)
        present(vc, animated: false)
        logController = vc
    }

    func closeLog() -> Bool {
        guard let log = logController, log.presentingViewController != nil else { return false }
        Self.slide(view.window, from: .fromLeft)
        settleServerConfirm(false)
        dismiss(animated: false) { [weak self] in _ = self?.becomeFirstResponder() }
        logController = nil
        return true
    }

    private static func slide(_ window: UIWindow?, from subtype: CATransitionSubtype) {
        let t = CATransition()
        t.type = .push
        t.subtype = subtype
        t.duration = 0.3
        t.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        window?.layer.add(t, forKey: kCATransition)
    }

    struct PreviewTarget: Equatable {
        let build: String
        let app: String
    }

    private var pill: PreviewPill!
    private(set) var preview: PreviewTarget?
    private weak var note: PreviewNote?
    private var responseURL: URL?
    private var merging = false
    private var readyCheck: Task<Void, Never>?
    private var launcherTap: PreviewTarget?
    private var launcherOpening: (target: PreviewTarget, navigation: WKNavigation)?
    private var previewFromLog: (target: PreviewTarget, navigation: WKNavigation)?

    func openPreviewFromLog(_ url: URL) {
        guard let target = Self.previewTarget(url) else { return }
        _ = closeLog()
        failedURL = nil
        guard let navigation = webView.load(URLRequest(url: url)) else { return }
        previewFromLog = (target, navigation)
    }

    private static let previewPath = try! NSRegularExpression(pattern: "^/preview/([a-z0-9-]+)/a/([a-z0-9-]+)/")

    static func previewTarget(_ url: URL) -> PreviewTarget? {
        guard isBridgeOrigin(url) else { return nil }
        let path = url.path(percentEncoded: true)
        guard let m = previewPath.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)),
              let b = Range(m.range(at: 1), in: path), let a = Range(m.range(at: 2), in: path) else { return nil }
        return PreviewTarget(build: String(path[b]), app: String(path[a]))
    }

    private func setPreview(_ target: PreviewTarget?) {
        if preview != target { pill.setReady(false) }
        if preview != target { closeNote() }
        preview = target
        pill.setBusy(merging)
        pill.isHidden = target == nil
        readyCheck?.cancel()
        readyCheck = target.map { target in
            Task { [weak self] in
                while !Task.isCancelled {
                    let builds = await HostAPI.list("api/builds")
                    guard !Task.isCancelled, let self, self.preview == target else { return }
                    if let builds, !self.merging { self.pill.setReady(Self.canMerge(target.build, in: builds)) }
                    try? await Task.sleep(for: .seconds(2))
                }
            }
        }
    }

    func sayItIsACopy(_ target: PreviewTarget) {
        guard preview == target else { return }
        closeNote()
        let made = PreviewNote()
        note = made
        made.show(in: self, below: pill)
    }

    private func closeNote() {
        note?.close()
        note = nil
    }

    private static func canMerge(_ build: String, in builds: [[String: Any]]) -> Bool {
        guard let state = builds.first(where: { $0["id"] as? String == build })?["state"] as? String else { return false }
        return state == "pending" || state == "laptop-only"
    }

    private func changePreview() {
        guard let target = preview else { return }
        openLog(app: target.app, build: target.build)
    }

    private func mergePreview() {
        guard !merging, let target = preview else { return }
        merging = true
        pill.setBusy(true)
        Task {
            do {
                try await MergeApproval.merge(target.build)
                _ = try? await LocalApps.shared.syncAfresh(event: false)
                merging = false
                if preview == target { loadHome() } else { pill.setBusy(false) }
            } catch {
                merging = false
                pill.setBusy(false)
                let why = (error as? BridgeError)?.message ?? error.localizedDescription
                if why != MergeApproval.cancelled { showAlert(why) }
            }
        }
    }

    func changeServer(_ url: URL) async throws {
        try Settings.checkServer(url)
        _ = try await LocalApps.shared.sync(server: url, event: false)
        Settings.serverURL = url
        loadHome()
        askToPairIfNeeded()
    }

    private var pairingAsked: URL?

    @objc private func willEnterForeground() { pairingAsked = nil }

    private func askToPairIfNeeded() {
        let server = Settings.serverURL
        guard LocalApps.shared.needsPairing, !LocalApps.shared.isPairing, pairingAsked != server,
              presentedViewController == nil else { return }
        if askToPair(server: server) { pairingAsked = server }
    }

    func askToPairFromLauncher() -> Bool {
        guard !LocalApps.shared.isPairing else { return false }
        return askToPair(server: Settings.serverURL)
    }

    private weak var pairSheet: PairViewController?

    @discardableResult
    private func askToPair(server: URL) -> Bool {
        guard pairSheet?.presentingViewController == nil else { return false }
        let sheet = PairViewController(
            server: server,
            onPaired: { [weak self] said in self?.didPair(server: server, said: said) },
            onRefused: { [weak self] why in self?.showAlert(why) })
        guard presentOnTop(sheet) else { return false }
        pairSheet = sheet
        return true
    }

    private func didPair(server: URL, said: Bool) {
        guard server == Settings.serverURL else { return }
        if !welcoming, failedURL != nil || webView.url.map(Self.isLauncher) == true {
            reload()
        } else if !said {
            showAlert("Paired with \(Settings.origin(server))")
        }
    }

    private var serverConfirm: CheckedContinuation<Bool, Never>?

    func confirmServer(_ url: URL) async throws -> Bool {
        try Settings.checkServer(url)
        guard serverConfirm == nil else { throw BridgeError("busy") }
        let alert = UIAlertController(
            title: "Switch server?",
            message: "From \(Settings.origin(Settings.serverURL))\nto \(Settings.origin(url))",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in self?.settleServerConfirm(false) })
        alert.addAction(UIAlertAction(title: "Switch", style: .default) { [weak self] _ in self?.settleServerConfirm(true) })
        return await withCheckedContinuation { cont in
            serverConfirm = cont
            if !presentOnTop(alert) { settleServerConfirm(false) }
        }
    }

    private func settleServerConfirm(_ ok: Bool) {
        serverConfirm?.resume(returning: ok)
        serverConfirm = nil
    }

    func isInFront(_ page: WKWebView) -> Bool {
        page === webView && view.window != nil && presentedViewController == nil
            && UIApplication.shared.applicationState != .background
    }

    private static var isSigning: Bool {
        var next = shared?.presentedViewController
        while let shown = next, !(shown is SignSheet) { next = shown.presentedViewController }
        return next != nil
    }

    static func freeHost() -> UIViewController? {
        guard !PermissionGate.isAsking, !isSigning else { return nil }
        var top: UIViewController? = shared
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        return top?.presentedViewController == nil ? top : nil
    }

    func presentOnTop(_ vc: UIViewController) -> Bool {
        var top: UIViewController = self
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        top.present(vc, animated: true)
        return vc.presentingViewController != nil
    }

    @objc private func serverPress(_ g: UILongPressGestureRecognizer) {
        guard g.state == .began, presentedViewController == nil else { return }
        let alert = UIAlertController(title: "Server", message: nil, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = Settings.serverURL.absoluteString
            field.keyboardType = .URL
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            field.clearButtonMode = .whileEditing
        }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Pair", style: .default) { [weak self] _ in
            guard !LocalApps.shared.isPairing else {
                self?.showAlert("Pairing in progress")
                return
            }
            _ = self?.askToPair(server: Settings.serverURL)
        })
        alert.addAction(UIAlertAction(title: "Save", style: .default) { [weak self, weak alert] _ in
            let text = alert?.textFields?.first?.text ?? ""
            guard let url = Settings.parseServer(text) else {
                self?.showAlert("Bad URL")
                return
            }
            Task { [weak self] in
                do {
                    try await self?.changeServer(url)
                } catch {
                    self?.showAlert("Could not switch server. \(error.localizedDescription)")
                }
            }
        })
        present(alert, animated: true)
    }

    private func showAlert(_ message: String) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        _ = presentOnTop(alert)
    }

    func gestureRecognizer(_ g: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if action.navigationType == .backForward, action.targetFrame?.isMainFrame ?? true {
            decisionHandler(.cancel)
            #if YOLO_UITEST
            let stepURL = action.request.url
            ShellLog.historyRefused(view: "main", stepURL)
            #endif
            return
        }
        if action.targetFrame?.isMainFrame ?? true {
            if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
               Self.isLauncherView(webView), let url = action.request.url,
               let target = Self.previewTarget(url) {
                launcherTap = target
            } else {
                launcherTap = nil
            }
        }
        if action.targetFrame?.isMainFrame == true, let target = action.request.url.flatMap(AppOrigin.moved) {
            decisionHandler(.cancel)
            open(target)
            return
        }
        Self.decidePolicy(for: action, decisionHandler: decisionHandler)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        filesAtStart = LocalApps.shared.files
        refusedLoad = false
        if let target = launcherTap, let navigation {
            launcherOpening = (target, navigation)
        }
        launcherTap = nil
    }

    static func decidePolicy(for action: WKNavigationAction,
                             decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else {
            decisionHandler(.cancel)
            return
        }
        if scheme == "about" || scheme == "photo" || scheme == "yolo" {
            decisionHandler(.allow)
            return
        }
        let isWeb = scheme == "http" || scheme == "https"
        let mainFrame = action.targetFrame?.isMainFrame ?? true
        if isWeb, let host = url.host?.lowercased(), host == Settings.serverURL.host?.lowercased(),
           mainFrame ? isBridgeOrigin(url) : Settings.isSecure(url) {
            decisionHandler(.allow)
            return
        }
        if scheme == "https", let frame = action.targetFrame, !frame.isMainFrame {
            decisionHandler(.allow)
            return
        }
        if isWeb, action.navigationType == .linkActivated {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        #if YOLO_UITEST
        ShellLog.loadFailed("provisional", view: "main", error)
        #endif
        responseURL = nil
        if let navigation, previewFromLog?.navigation === navigation { previewFromLog = nil }
        if let navigation, launcherOpening?.navigation === navigation { launcherOpening = nil }
        showError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        #if YOLO_UITEST
        ShellLog.loadFailed("load", view: "main", error)
        #endif
        showError(error)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame { responseURL = navigationResponse.response.url }
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        let response = responseURL
        responseURL = nil
        let tapped = navigation.flatMap { n in launcherOpening.flatMap { o in o.navigation === n ? o.target : nil } }
        let fromLog = navigation.flatMap { n in previewFromLog.flatMap { o in o.navigation === n ? o.target : nil } }
        launcherOpening = nil
        previewFromLog = nil
        if webView.url?.scheme?.lowercased() != "about" { failedURL = nil }
        var opened: PreviewTarget?
        var handOff = false
        var cardAt: String?
        if let r = response, let u = webView.url,
           let target = Self.previewTarget(r), Self.previewTarget(u) == target,
           tapped == target || fromLog == target || preview == target {
            opened = target
            handOff = tapped == target || fromLog == target
            if handOff {
                cardAt = URLComponents(url: r, resolvingAgainstBaseURL: false)?
                    .queryItems?.first(where: { $0.name == "at" })?.value
            }
        }
        Self.didCommit(webView, openedPreview: opened != nil, handOff: handOff, cardAt: cardAt)
        PermissionGate.pageChanged(to: Grants.asker(of: webView), home: Self.isLauncherView(webView))
        PermissionGate.stopListening()
        setPreview(opened)
        loadedApp = webView.url?.scheme?.lowercased() == "yolo"
            ? Grants.app(of: webView).map { ($0, LocalApps.hashes(of: $0, in: filesAtStart)) } : nil
        tellLog()
        #if YOLO_UITEST
        let committedURL = webView.url
        ShellLog.committed(view: "main", committedURL)
        #endif
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        storageMove.finished(webView)
        if let welcomePage, navigation === welcomePage { welcomeUntil = Date(timeIntervalSinceNow: Self.welcomeMin) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        #if YOLO_UITEST
        ShellLog.processGone(view: "main")
        #endif
        if welcoming {
            loadWelcome()
        } else {
            reload()
        }
    }

    private func showError(_ error: Error) {
        let ns = error as NSError
        let failing = ns.userInfo[NSURLErrorFailingURLErrorKey] as? URL
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled {
            if refusedLoad, let failing, failing.scheme?.lowercased() != "yolo", Self.isBridgeOrigin(failing) {
                showError(message: MacKey.refusal, url: failing)
            }
            return
        }
        if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }
        let url = failing ?? webView.url ?? Self.home
        showError(message: ErrorPage.describe(error), url: url)
    }

    private func showError(message: String, url: URL) {
        let wasPreview = Self.previewTarget(url) != nil
        setPreview(nil)
        webView.loadHTMLString(ErrorPage.html(mode: .error, message: message,
                                              url: url == Self.home ? Settings.serverURL : url,
                                              home: wasPreview && LocalApps.shared.hasHome),
                               baseURL: nil)
        failedURL = wasPreview ? Self.home : url
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

    private func presentPanel(_ alert: UIAlertController) -> Bool {
        !PermissionGate.isAsking && !Self.isSigning && presentOnTop(alert)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        if !presentPanel(alert) { completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        if !presentPanel(alert) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = defaultText
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
        }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in
            completionHandler(alert?.textFields?.first?.text)
        })
        if !presentPanel(alert) { completionHandler(nil) }
    }
}
