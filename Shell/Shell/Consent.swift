import Foundation

struct ConsentWording: Decodable {
    struct Item: Decodable {
        let title: String
        let text: String
    }

    let version: Int
    let title: String
    let items: [Item]
    let accept: String
}

@MainActor
enum Consent {
    private static let key = "consent"
    private static let tries = 20
    private static let retry: UInt64 = 30_000_000_000

    static let wording: ConsentWording = {
        guard let url = Bundle.main.url(forResource: "consent", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let wording = try? JSONDecoder().decode(ConsentWording.self, from: data) else {
            fatalError("consent.json is not in the app")
        }
        return wording
    }()

    static var accepted: Bool {
        let settings = UserDefaults.standard
        guard settings.volatileDomain(forName: UserDefaults.argumentDomain)[key] == nil else { return false }
        return settings.integer(forKey: key) == wording.version
    }

    static func accept() { UserDefaults.standard.set(wording.version, forKey: key) }

    private static var told: URL?
    private static var telling: Task<Void, Never>?

    static func tellMac() {
        telling?.cancel()
        telling = Task {
            for _ in 0..<tries {
                let server = Settings.serverURL
                guard accepted, told != server, DeviceToken.get(server) != nil else { return }
                if await tell(), Settings.serverURL == server {
                    told = server
                    return
                }
                try? await Task.sleep(nanoseconds: retry)
                if Task.isCancelled { return }
            }
        }
    }

    private static func tell() async -> Bool {
        guard let body = try? JSONSerialization.data(withJSONObject: ["version": wording.version]),
              let (status, _) = try? await HostAPI.exchange("api/consent", method: "POST", body: body,
                                                            type: "application/json", shell: true) else { return false }
        return status == 200
    }
}
