import Foundation

struct PairCode: Equatable {
    static let alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    static let length = 8
    static let group = 4

    private(set) var text = ""

    var isComplete: Bool { text.count == Self.length }

    private static let whole = try! NSRegularExpression(
        pattern: "(?<![A-Z0-9])([\(alphabet)]{\(group)})[\\s-]?([\(alphabet)]{\(group)})(?![A-Z0-9])")

    static func normalize(_ s: String) -> String {
        let upper = s.uppercased()
        if let m = whole.firstMatch(in: upper, range: NSRange(upper.startIndex..., in: upper)),
           let a = Range(m.range(at: 1), in: upper), let b = Range(m.range(at: 2), in: upper) {
            return String(upper[a]) + String(upper[b])
        }
        return String(upper.filter { alphabet.contains($0) }.prefix(length))
    }

    @discardableResult
    mutating func insert(_ s: String) -> Bool {
        let add = Self.normalize(s)
        guard !add.isEmpty else { return false }
        let next = add.count == Self.length ? add : String((text + add).prefix(Self.length))
        guard next != text else { return false }
        text = next
        return true
    }

    @discardableResult
    mutating func deleteBackward() -> Bool {
        guard !text.isEmpty else { return false }
        text.removeLast()
        return true
    }

    mutating func clear() { text = "" }
}
