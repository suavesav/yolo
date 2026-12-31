import UIKit

struct DeviceBridge: Bridge {
    let permissions: [SystemPermission] = []

    func register(_ r: inout Registry) {
        r["device.info"] = { _ in
            let device = UIDevice.current
            let screen = ShellViewController.shared?.view.window?.windowScene?.screen
            let bounds = screen?.bounds ?? .zero
            return [
                "model": device.model,
                "name": device.name,
                "system": "iOS " + device.systemVersion,
                "shellVersion": Settings.shellVersion,
                "screen": ["w": Int(bounds.width), "h": Int(bounds.height), "scale": Double(screen?.scale ?? 1)],
            ] as [String: Any]
        }
        r["haptics.impact"] = { params in
            let style: UIImpactFeedbackGenerator.FeedbackStyle
            switch params["style"] as? String {
            case "light": style = .light
            case "heavy": style = .heavy
            default: style = .medium
            }
            UIImpactFeedbackGenerator(style: style).impactOccurred()
            return ["ok": true]
        }
    }
}
