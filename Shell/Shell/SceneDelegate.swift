import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.backgroundColor = Appearance.ground
        window.overrideUserInterfaceStyle = Appearance.current.style
        window.rootViewController = Consent.accepted ? ShellViewController() : Self.consentScreen(in: window)
        window.makeKeyAndVisible()
        self.window = window
    }

    private static func consentScreen(in window: UIWindow) -> UIViewController {
        ConsentViewController(wording: Consent.wording) { [weak window] in
            Consent.accept()
            guard let window else { return }
            UIView.transition(with: window, duration: 0.3, options: .transitionCrossDissolve) {
                window.rootViewController = ShellViewController()
            }
        }
    }
}
