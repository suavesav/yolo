import Foundation

struct PrefsBridge: Bridge {
    let permissions: [SystemPermission] = []
    var defaults = UserDefaults.standard
    private static let maxBytes = 65536

    private static func key(_ params: [String: Any]) throws -> String {
        guard let key = params["key"] as? String,
              key.range(of: "^[a-z0-9.-]{1,64}\\z", options: .regularExpression) != nil else {
            throw BridgeError("bad key")
        }
        if let app = params[Grants.callerKey] as? String { return "appprefs.\(app).\(key)" }
        return "prefs." + key
    }

    func register(_ r: inout Registry) {
        r["prefs.get"] = { params in
            let key = try Self.key(params)
            let value: String?
            if let copy = try PreviewCopy.of(params) {
                value = try copy.prefs()[key]
            } else {
                value = defaults.string(forKey: key)
            }
            return ["value": value.map { $0 as Any } ?? NSNull()]
        }
        r["prefs.set"] = { params in
            let key = try Self.key(params)
            let value: String?
            switch params["value"] {
            case nil, is NSNull: value = nil
            case let text as String where text.utf8.count <= Self.maxBytes: value = text
            default: throw BridgeError("value too large")
            }
            if let copy = try PreviewCopy.of(params) {
                try copy.setPref(key, value)
            } else if let value {
                defaults.set(value, forKey: key)
            } else {
                defaults.removeObject(forKey: key)
            }
            return ["ok": true]
        }
    }
}
