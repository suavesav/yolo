import Security
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        #if YOLO_UITEST
        UITestLaunch.resetSavedData()
        #endif
        PreviewData.existing()?.finishMoves()
        Self.forgetCloudCredentials()
        DeviceToken.forgetOnFreshInstall(synced: UserDefaults.standard.string(forKey: LocalApps.lastSyncKey) != nil)
        return true
    }

    private static func forgetCloudCredentials() {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "yolo.cloud",
            kSecAttrAccount: "token",
        ]
        SecItemDelete(query as CFDictionary)
        UserDefaults.standard.removeObject(forKey: "cloud.url")
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
