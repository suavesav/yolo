import UIKit
import WebKit

final class LogViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, UIGestureRecognizerDelegate {
    private let url: URL
    private(set) var webView: WKWebView!

    init(url: URL) {
        self.url = url
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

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

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Appearance.ground
        webView = ShellViewController.makeWebView(in: view)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        groundWatch = Appearance.watch(webView) { [weak self] in self?.groundChanged() }
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _: UITraitCollection) in
            self.groundChanged()
        }
        groundChanged()

        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeSwipe(_:)))
        edge.edges = .left
        edge.delegate = self
        edge.cancelsTouchesInView = true
        webView.addGestureRecognizer(edge)

        webView.load(URLRequest(url: url))
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        becomeFirstResponder()
    }

    @objc private func edgeSwipe(_ g: UIScreenEdgePanGestureRecognizer) {
        guard g.state == .ended, g.translation(in: view).x >= 60 else { return }
        _ = ShellViewController.shared?.closeLog()
    }

    override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        if motion == .motionShake, let shell = ShellViewController.shared {
            shell.motionEnded(motion, with: event)
        } else {
            super.motionEnded(motion, with: event)
        }
    }

    func gestureRecognizer(_ g: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame?.isMainFrame ?? true, let target = action.request.url {
            let own = target.scheme?.lowercased() == url.scheme?.lowercased()
                && target.host?.lowercased() == url.host?.lowercased()
                && target.port == url.port
                && target.path(percentEncoded: true) == url.path(percentEncoded: true)
            if action.navigationType == .backForward || (!own && ShellViewController.isBridgeOrigin(target)) {
                decisionHandler(.cancel)
                #if YOLO_UITEST
                ShellLog.historyRefused(view: "log", target)
                #endif
                if action.navigationType == .linkActivated, ShellViewController.previewTarget(target) != nil {
                    ShellViewController.shared?.openPreviewFromLog(target)
                }
                return
            }
        }
        ShellViewController.decidePolicy(for: action, decisionHandler: decisionHandler)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        ShellViewController.didCommit(webView)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        _ = ShellViewController.answer(challenge, in: webView, completionHandler: completionHandler)
    }

    #if YOLO_UITEST
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        ShellLog.loadFailed("provisional", view: "log", error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        ShellLog.loadFailed("load", view: "log", error)
    }
    #endif

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        #if YOLO_UITEST
        ShellLog.processGone(view: "log")
        #endif
        webView.reload()
    }
}
