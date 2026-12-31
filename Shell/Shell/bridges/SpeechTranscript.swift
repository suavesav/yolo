import Foundation

struct SpeechTranscript {
    private(set) var done = ""
    private(set) var live = ""
    private var liveStart: TimeInterval = 0
    private var liveEnd: TimeInterval = 0
    private var lastAt: TimeInterval = -.infinity

    mutating func take(_ text: String, start: TimeInterval, end: TimeInterval, at now: TimeInterval) -> String {
        if !live.isEmpty, opensNext(text, start: start, end: end, now: now) {
            done = Self.join(done, live)
        }
        live = text
        liveStart = start
        liveEnd = end
        lastAt = now
        return self.text
    }

    var text: String { Self.join(done, live) }

    private func opensNext(_ text: String, start: TimeInterval, end: TimeInterval, now: TimeInterval) -> Bool {
        if liveEnd > liveStart, start > 0 || end > 0 {
            return start >= liveEnd
        }
        return now - lastAt >= 0.8 && Self.firstWord(text) != Self.firstWord(live)
    }

    private static func join(_ a: String, _ b: String) -> String {
        if a.isEmpty { return b }
        if b.isEmpty { return a }
        return a + " " + b
    }

    private static func firstWord(_ s: String) -> String {
        let word = s.split(whereSeparator: { $0.isWhitespace }).first.map(String.init) ?? ""
        return word.lowercased().trimmingCharacters(in: .punctuationCharacters)
    }
}
