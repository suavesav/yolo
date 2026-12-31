import AVFoundation
import Photos
import Speech
import UIKit
import WebKit

extension SystemPermission {
    @MainActor var system: PermissionDesk.SystemAnswer {
        switch self {
        case .photos:
            switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
            case .notDetermined: return .none
            case .authorized, .limited: return .allowed
            default: return .refused
            }
        case .microphone:
            switch AVAudioApplication.shared.recordPermission {
            case .undetermined: return .none
            case .granted: return .allowed
            default: return .refused
            }
        case .speech:
            switch SFSpeechRecognizer.authorizationStatus() {
            case .notDetermined: return .none
            case .authorized: return .allowed
            default: return .refused
            }
        }
    }
}

@MainActor
enum PermissionGate {
    private static weak var sheet: AskViewController?
    private static weak var strip: RefusalStrip?
    private static let notices = RefusalNotices()
    private static let desk = PermissionDesk(store: .shared, system: \.system, show: show)

    static var isAsking: Bool { sheet?.presentingViewController != nil }
    static var isOffering: Bool { strip != nil }

    static func ask(_ question: PermissionQuestion, inFront: @escaping @MainActor () -> Bool) async -> PermissionDesk.Outcome {
        let outcome = await desk.ask(question, inFront: inFront)
        if outcome == .allowed, question.permission.system == .none { notices.asked(question) }
        if outcome != .unasked, inFront() { offer(question) }
        return outcome
    }

    static func pageChanged(to asker: Asker?, home: Bool) {
        if home { notices.wentHome() }
        if let strip, asker?.isSame(as: strip.question.asker) != true { strip.close() }
        if let sheet, asker?.isSame(as: sheet.question.asker) != true { sheet.close() }
    }

    static func pageTouched() { notices.touched() }

    static func stopListening() {
        PitchEngine.shared.cancel()
        SpeechEngine.shared.cancel()
    }

    static func turnedOff(_ permission: SystemPermission) {
        stopListening()
        guard permission == .photos else { return }
        WKWebsiteDataStore.default().removeData(ofTypes: [WKWebsiteDataTypeMemoryCache], modifiedSince: .distantPast) {}
    }

    static func showList() -> Bool {
        guard let shell = ShellViewController.shared else { return false }
        return shell.presentOnTop(PermissionListViewController(store: .shared, names: LocalApps.shared.names))
    }

    private static func offer(_ question: PermissionQuestion) {
        guard strip == nil, let shell = ShellViewController.shared, let app = question.asker.app,
              let off = desk.off(question), notices.take(question, off) else { return }
        let made: RefusalStrip
        switch off {
        case .inIOS:
            made = RefusalStrip(question: question, text: "\(question.permission.title) is off in iOS", button: "Settings") {
                guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                UIApplication.shared.open(url)
            }
        case .forApp:
            var whose = "“\(LocalApps.shared.names.name(of: app, called: question.called))”"
            if case .preview = question.asker { whose = "this preview" }
            made = RefusalStrip(question: question, text: "\(question.permission.title) is off for \(whose)", button: "Allow and reload") {
                guard Grants.asker(of: shell.webView)?.isSame(as: question.asker) == true, desk.allow(question) else { return }
                shell.reload()
            }
        }
        strip = made
        made.show(over: shell.view)
    }

    private static func show(_ question: PermissionQuestion) async -> Bool? {
        guard let shell = ShellViewController.shared, let app = question.asker.app else { return nil }
        let name = LocalApps.shared.names.name(of: app, called: question.called)
        return await withCheckedContinuation { cont in
            let asking = AskViewController(question: question, name: name) {
                if $0 == false { notices.asked(question) }
                cont.resume(returning: $0)
            }
            sheet = asking
            if !shell.presentOnTop(asking) { asking.finish(nil) }
        }
    }
}
