#if YOLO_UITEST
import Foundation

enum UITestLaunch {
    static let serverFlag = "-yoloUITestServer"
    static let tokenFlag = "-yoloUITestToken"
    static let oldStorageFlag = "-yoloUITestOldStorage"

    private static func value(_ flag: String) -> String? {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
        return args[i + 1]
    }

    static let server: URL? = value(serverFlag).flatMap(Settings.parseServer)

    static let token: String? = server == nil ? nil : value(tokenFlag)

    static let oldStorage: String? = server == nil ? nil : value(oldStorageFlag)

    static let appsRoot: URL? = server == nil ? nil
        : FileManager.default.temporaryDirectory.appendingPathComponent("uitest-apps-\(UUID().uuidString)", isDirectory: true)

    static func resetSavedData() {
        guard server != nil, let id = Bundle.main.bundleIdentifier else { return }
        UserDefaults.standard.removePersistentDomain(forName: id)
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return }
        for folder in ["store", "previews"] {
            try? FileManager.default.removeItem(at: support.appendingPathComponent(folder, isDirectory: true))
        }
    }
}
#endif
