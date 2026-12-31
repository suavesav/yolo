import Foundation

@MainActor
enum HostAPI {
    static func post(_ path: String, body: Data, type: String,
                     timeout: TimeInterval = 30) async throws -> [String: Any] {
        let (status, reply) = try await exchange(path, method: "POST", body: body, type: type, shell: false, timeout: timeout)
        return try accepted(status, reply)
    }

    static func accepted(_ status: Int, _ reply: [String: Any]?) throws -> [String: Any] {
        let ok = reply?["ok"] as? Bool
        guard (200..<300).contains(status), ok != false else {
            let message = reply?["error"] as? String
            throw BridgeError(message.flatMap { $0.isEmpty ? nil : $0 } ?? "HTTP \(status)")
        }
        guard let reply else { throw BridgeError("bad reply") }
        return reply
    }

    static func post(_ path: String, json: [String: Any], timeout: TimeInterval = 30) async throws -> [String: Any] {
        let body = try JSONSerialization.data(withJSONObject: json)
        return try await post(path, body: body, type: "application/json", timeout: timeout)
    }

    static func list(_ path: String, timeout: TimeInterval = 10) async -> [[String: Any]]? {
        guard let bearer = await LocalApps.shared.bearer(refresh: false),
              let url = LocalApps.remoteURL(path, server: bearer.server) else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.setValue("Bearer \(bearer.value)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await HostSession.api.data(for: request, limit: HostSession.replyLimit),
              response.statusCode == 200 else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]]
    }

    static func exchange(_ path: String, method: String, body: Data, type: String, shell: Bool,
                         timeout: TimeInterval = 30) async throws -> (Int, [String: Any]?) {
        var (status, reply, used) = try await send(path, method: method, body: body, type: type, shell: shell, timeout: timeout, refresh: false)
        if status == 401 {
            let refusedDevice = used.device && reply?["error"] as? String == "device"
            if refusedDevice { LocalApps.shared.deviceRefused(used.value, server: used.server) }
            if refusedDevice || !used.device {
                (status, reply, _) = try await send(path, method: method, body: body, type: type, shell: shell, timeout: timeout, refresh: true)
            }
        }
        return (status, reply)
    }

    private static func send(_ path: String, method: String, body: Data, type: String, shell: Bool,
                             timeout: TimeInterval, refresh: Bool) async throws -> (Int, [String: Any]?, LocalApps.Bearer) {
        guard let bearer = await LocalApps.shared.bearer(refresh: refresh) else {
            throw BridgeError("no host token")
        }
        guard let url = LocalApps.remoteURL(path, server: bearer.server) else {
            throw BridgeError("bad server url")
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue("Bearer \(bearer.value)", forHTTPHeaderField: "Authorization")
        request.setValue("1", forHTTPHeaderField: "X-Yolo-Build")
        if shell { request.setValue("1", forHTTPHeaderField: "X-Yolo-Shell") }
        request.setValue(type, forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (data, response): (Data, HTTPURLResponse)
        do {
            (data, response) = try await HostSession.api.data(for: request, limit: HostSession.replyLimit)
        } catch {
            throw BridgeError(HostSession.message(error))
        }
        return (response.statusCode, (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], bearer)
    }
}
