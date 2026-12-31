import UIKit
import WebKit

@MainActor enum Appearance: String {
    case auto, light, dark

    private static let key = "appearance"

    static var current: Appearance {
        get { UserDefaults.standard.string(forKey: key).flatMap(Appearance.init(rawValue:)) ?? .auto }
        set {
            UserDefaults.standard.set(newValue.rawValue, forKey: key)
            apply()
        }
    }

    var style: UIUserInterfaceStyle {
        switch self {
        case .auto: return .unspecified
        case .light: return .light
        case .dark: return .dark
        }
    }

    static func apply() {
        for scene in UIApplication.shared.connectedScenes {
            for window in (scene as? UIWindowScene)?.windows ?? [] {
                window.overrideUserInterfaceStyle = current.style
            }
        }
    }

    static let ground = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0x1c / 255.0, green: 0x1c / 255.0, blue: 0x1e / 255.0, alpha: 1)
            : UIColor(red: 0xf5 / 255.0, green: 0xf4 / 255.0, blue: 0xf0 / 255.0, alpha: 1)
    }

    static let tile = pair(0xffffff, 0x2c2c2e)
    static let ink = pair(0x1c1c1e, 0xf2f2f5)
    static let on = pair(0x1a64c0, 0x8ab4ff)
    static let edge = pair(0xcfcdc5, 0x3a3a3d)
    static let dim = pair(0x6f6f78, 0x9a9aa3)
    static let bad = pair(0xc2402e, 0xff7b74)
    static let ok = pair(0x14804f, 0x5fd39b)

    private static func pair(_ light: UInt32, _ dark: UInt32) -> UIColor {
        let rgb = { (v: UInt32) in
            UIColor(red: CGFloat(v >> 16 & 0xff) / 255, green: CGFloat(v >> 8 & 0xff) / 255,
                    blue: CGFloat(v & 0xff) / 255, alpha: 1)
        }
        let l = rgb(light), d = rgb(dark)
        return UIColor { $0.userInterfaceStyle == .dark ? d : l }
    }

    static func pageGround(_ webView: WKWebView, traits: UITraitCollection) -> UIColor {
        guard let color = webView.underPageBackgroundColor?.resolvedColor(with: traits),
              color.cgColor.alpha >= 0.5,
              color != UIColor.systemBackground.resolvedColor(with: traits) else { return ground }
        return color
    }

    static func isDark(_ color: UIColor, traits: UITraitCollection) -> Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a) else {
            return traits.userInterfaceStyle == .dark
        }
        return 0.299 * r + 0.587 * g + 0.114 * b < 0.5
    }

    static func watch(_ webView: WKWebView,
                      _ changed: @escaping @MainActor @Sendable () -> Void) -> NSKeyValueObservation {
        webView.observe(\.underPageBackgroundColor, options: [.initial]) { _, _ in
            Task { @MainActor in changed() }
        }
    }
}
