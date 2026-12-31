import Foundation

enum SystemPermission: String, CaseIterable {
    case photos, microphone, speech

    var title: String {
        switch self {
        case .photos: return "Photos"
        case .microphone: return "Microphone"
        case .speech: return "Speech Recognition"
        }
    }

    var asked: String {
        switch self {
        case .photos: return "Photos"
        case .microphone: return "the microphone"
        case .speech: return "speech recognition"
        }
    }

    var refusal: String {
        switch self {
        case .photos: return "photos: denied"
        case .microphone: return "microphone denied"
        case .speech: return "speech denied"
        }
    }
}

@MainActor
final class AppPermissions {
    static let shared = AppPermissions(defaults: .standard)
    private static let key = "appPermissions"

    private struct Saved: Codable {
        var answers: [String: [String: Bool]] = [:]
        var marks: [String: String] = [:]
        var server: String?
    }

    private let defaults: UserDefaults
    private var saved: Saved

    init(defaults: UserDefaults) {
        self.defaults = defaults
        saved = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Saved.self, from: $0) } ?? Saved()
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(saved) else { return }
        defaults.set(data, forKey: Self.key)
    }

    var apps: [String] { saved.answers.keys.sorted() }

    func mark(_ app: String) -> String? { saved.marks[app] }

    func answer(_ app: String, _ permission: SystemPermission) -> Bool? {
        saved.answers[app]?[permission.rawValue]
    }

    func set(_ allowed: Bool, _ app: String, _ permission: SystemPermission) {
        saved.answers[app, default: [:]][permission.rawValue] = allowed
        save()
    }

    func synced(from server: String, apps: Set<String>, marks: [String: String]?) {
        if let before = saved.server, before != server { saved = Saved() }
        saved.server = server
        let known = saved.marks
        saved.answers = saved.answers.filter { app, _ in
            guard apps.contains(app) else { return false }
            guard let before = known[app], let now = marks?[app] else { return true }
            return before == now
        }
        saved.marks = known.merging(marks ?? [:]) { $1 }.filter { apps.contains($0.key) }
        save()
    }
}

@MainActor
final class PreviewVisit {
    var answers: [SystemPermission: Bool] = [:]
}

@MainActor
enum Asker {
    case installed(app: String, mark: String?)
    case preview(app: String, visit: PreviewVisit)
    case nobody

    var app: String? {
        switch self {
        case let .installed(app, _), let .preview(app, _): return app
        case .nobody: return nil
        }
    }

    func isSame(as other: Asker) -> Bool {
        switch (self, other) {
        case let (.installed(a, m), .installed(b, n)): return a == b && m == n
        case let (.preview(_, v), .preview(_, w)): return v === w
        default: return false
        }
    }
}

struct PermissionQuestion {
    let asker: Asker
    let permission: SystemPermission
    let called: String?
}

struct EarlyTaps {
    private static let settle: TimeInterval = 0.5
    private var ready = Date.distantFuture
    private var early = false

    mutating func shown(at now: Date = Date()) { ready = now + Self.settle }

    mutating func down(at now: Date = Date()) { early = !takes(at: now) }

    mutating func cancelled() { early = false }

    mutating func up(at now: Date = Date()) -> Bool {
        guard !early else {
            early = false
            return false
        }
        return takes(at: now)
    }

    private mutating func takes(at now: Date) -> Bool {
        guard now < ready else { return true }
        shown(at: now)
        return false
    }
}

@MainActor
final class RefusalNotices {
    private struct Notice: Hashable {
        let permission: SystemPermission
        let off: PermissionDesk.Off
    }

    private final class Opening {
        let asker: Asker
        var shown: Set<Notice> = []
        var justAsked: Set<SystemPermission> = []
        init(_ asker: Asker) { self.asker = asker }
    }

    private var openings: [Opening] = []

    func wentHome() { openings = [] }

    func asked(_ question: PermissionQuestion) { opening(question.asker).justAsked.insert(question.permission) }

    func touched() { for o in openings { o.justAsked = [] } }

    func take(_ question: PermissionQuestion, _ off: PermissionDesk.Off) -> Bool {
        let opening = opening(question.asker)
        return !opening.justAsked.contains(question.permission)
            && opening.shown.insert(Notice(permission: question.permission, off: off)).inserted
    }

    private func opening(_ asker: Asker) -> Opening {
        if let known = openings.first(where: { $0.asker.isSame(as: asker) }) { return known }
        let new = Opening(asker)
        openings.append(new)
        return new
    }
}

@MainActor
final class PermissionDesk {
    enum Outcome { case allowed, refused, unasked }
    enum SystemAnswer { case none, allowed, refused }
    enum Off: Hashable { case forApp, inIOS }

    private let store: AppPermissions
    private let system: (SystemPermission) -> SystemAnswer
    private let show: @MainActor (PermissionQuestion) async -> Bool?
    private var open: (question: PermissionQuestion, answer: Task<Bool?, Never>)?

    init(store: AppPermissions, system: @escaping (SystemPermission) -> SystemAnswer,
         show: @escaping @MainActor (PermissionQuestion) async -> Bool?) {
        self.store = store
        self.system = system
        self.show = show
    }

    func ask(_ question: PermissionQuestion, inFront: @escaping @MainActor () -> Bool) async -> Outcome {
        while true {
            guard isPresent(question.asker) else { return .unasked }
            if let known = answer(question) {
                guard known else { return .refused }
                return system(question.permission) != .none || inFront() ? .allowed : .unasked
            }
            guard system(question.permission) != .refused else { return .refused }
            if let open {
                let said = await open.answer.value
                if said == nil, isSame(open.question, question) { return .unasked }
                continue
            }
            guard inFront() else { return .unasked }
            let answer = Task { () -> Bool? in
                let said = inFront() ? await self.show(question) : nil
                if let said, self.isPresent(question.asker) { self.keep(said, question) }
                self.open = nil
                return said
            }
            open = (question, answer)
            guard await answer.value != nil else { return .unasked }
        }
    }

    func off(_ question: PermissionQuestion) -> Off? {
        guard question.asker.app != nil, isPresent(question.asker) else { return nil }
        if answer(question) == false { return .forApp }
        return system(question.permission) == .refused ? .inIOS : nil
    }

    func allow(_ question: PermissionQuestion) -> Bool {
        guard question.asker.app != nil, isPresent(question.asker) else { return false }
        keep(true, question)
        return true
    }

    private func isSame(_ a: PermissionQuestion, _ b: PermissionQuestion) -> Bool {
        a.permission == b.permission && a.asker.isSame(as: b.asker)
    }

    private func isPresent(_ asker: Asker) -> Bool {
        switch asker {
        case let .installed(app, mark): return mark == nil || store.mark(app) == mark
        case .preview, .nobody: return true
        }
    }

    private func answer(_ question: PermissionQuestion) -> Bool? {
        switch question.asker {
        case let .installed(app, _): return store.answer(app, question.permission)
        case let .preview(_, visit): return visit.answers[question.permission]
        case .nobody: return false
        }
    }

    private func keep(_ allowed: Bool, _ question: PermissionQuestion) {
        switch question.asker {
        case let .installed(app, _): store.set(allowed, app, question.permission)
        case let .preview(_, visit): visit.answers[question.permission] = allowed
        case .nobody: break
        }
    }
}

struct AppNames {
    private struct Listed: Decodable {
        let dir: String
        let name: String?
    }

    private let listed: [Listed]
    private static let longest = 40
    private static let quotes: Set<Unicode.Scalar> = ["\"", "\u{201E}", "\u{FF02}", "\u{301D}", "\u{301E}", "\u{301F}"]
    private static let apostrophe: Unicode.Scalar = "\u{2019}"

    init(_ data: Data?) {
        listed = data.flatMap { try? JSONDecoder().decode([Listed].self, from: $0) } ?? []
    }

    func name(of app: String) -> String {
        name(of: app, called: listed.first { $0.dir == app }?.name)
    }

    func name(of app: String, called name: String?) -> String {
        let shown = Self.plain(name ?? "")
        guard !shown.isEmpty else { return app }
        let letters = Self.letters(shown)
        let others = listed.filter { $0.dir != app }.flatMap { [$0.dir, Self.plain($0.name ?? "")] } + ["yolo"]
        let isClear = !letters.isEmpty && letters.allSatisfy(\.isASCII) && !others.contains { Self.letters($0) == letters }
        return isClear ? shown : "\(shown) (\(app))"
    }

    private static func plain(_ name: String) -> String {
        let kept = String(String.UnicodeScalarView(name.unicodeScalars.map { scalar in
            switch scalar.properties.generalCategory {
            case .control, .format, .surrogate, .privateUse, .unassigned, .lineSeparator, .paragraphSeparator: return " "
            case .initialPunctuation, .finalPunctuation: return scalar == apostrophe ? scalar : " "
            default: return quotes.contains(scalar) ? " " : scalar
            }
        }))
        let words = kept.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let shown = words.count > longest ? words.prefix(longest - 1) + "…" : words
        return shown.unicodeScalars.count > 2 * longest ? "" : shown
    }

    private static func letters(_ name: String) -> String {
        name.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
            .filter { $0.isLetter || $0.isNumber }
    }
}
