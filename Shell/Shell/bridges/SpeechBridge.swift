import AVFoundation
import Speech
import UIKit

struct SpeechBridge: Bridge {
    let permissions: [SystemPermission] = [.speech, .microphone]
    let freeMethods: Set<String> = ["speech.stop"]

    func register(_ r: inout Registry) {
        r["speech.start"] = { params in
            ["onDevice": try await SpeechEngine.shared.start(locale: params["locale"] as? String)]
        }
        r["speech.read"] = { _ in
            try SpeechEngine.shared.read()
        }
        r["speech.stop"] = { _ in
            ["text": await SpeechEngine.shared.stop()]
        }
    }
}

@MainActor
final class SpeechEngine {
    static let shared = SpeechEngine()

    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var background: NSObjectProtocol?
    private var generation = 0
    private var cancels = 0
    private var active = false
    private var onDevice = false
    private var transcript = SpeechTranscript()
    private var final = false
    private var error: String?

    func start(locale: String?) async throws -> Bool {
        if engine != nil { return onDevice }
        PitchEngine.shared.stop()
        teardown()
        let before = cancels

        guard await Self.authorize() == .authorized else { throw BridgeError("speech denied") }
        guard await AVAudioApplication.requestRecordPermission() else { throw BridgeError("microphone denied") }
        guard cancels == before else { throw BridgeError("speech: stopped") }
        if engine != nil { return onDevice }
        let r = locale.map { SFSpeechRecognizer(locale: Locale(identifier: $0)) } ?? SFSpeechRecognizer()
        guard let r, r.isAvailable else { throw BridgeError("speech: unavailable") }

        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try s.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            throw BridgeError("speech: \(error.localizedDescription)")
        }

        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        let local = r.supportsOnDeviceRecognition
        if local { req.requiresOnDeviceRecognition = true }

        let e = AVAudioEngine()
        let input = e.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            deactivate()
            throw BridgeError("speech: no microphone input")
        }

        generation += 1
        let gen = generation
        let t = r.recognitionTask(with: req, resultHandler: Self.handler(gen))
        input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.tap(req))
        e.prepare()
        do {
            try e.start()
        } catch {
            input.removeTap(onBus: 0)
            t.cancel()
            deactivate()
            throw BridgeError("speech: \(error.localizedDescription)")
        }

        engine = e
        request = req
        task = t
        recognizer = r
        onDevice = local
        active = true
        transcript = SpeechTranscript()
        final = false
        self.error = nil
        background = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { _ in
            Task { @MainActor in SpeechEngine.shared.endAudio() }
        }
        return local
    }

    func read() throws -> [String: Any] {
        guard active else { throw BridgeError("speech: not started") }
        return ["text": transcript.text, "final": final, "error": error.map { $0 as Any } ?? NSNull()]
    }

    func stop() async -> String {
        guard active else { return "" }
        let gen = generation
        endAudio()
        for _ in 0..<40 where !final && error == nil {
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        let last = transcript.text
        if gen == generation { teardown() }
        return last
    }

    func cancel() {
        cancels += 1
        teardown()
    }

    private func update(_ gen: Int, result: Result?, isFinal: Bool, error: String?) {
        guard gen == generation, active else { return }
        if let r = result { _ = transcript.take(r.text, start: r.start, end: r.end, at: r.at) }
        if isFinal {
            final = true
            endAudio()
        } else if let error, !final {
            self.error = error
            endAudio()
        }
    }

    private func endAudio() {
        if let background { NotificationCenter.default.removeObserver(background) }
        background = nil
        guard let e = engine else { return }
        e.inputNode.removeTap(onBus: 0)
        e.stop()
        engine = nil
        request?.endAudio()
        deactivate()
    }

    private func teardown() {
        endAudio()
        generation += 1
        if !final { task?.cancel() }
        task = nil
        request = nil
        recognizer = nil
        active = false
        onDevice = false
        transcript = SpeechTranscript()
        final = false
        error = nil
    }

    private func deactivate() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private static func authorize() async -> SFSpeechRecognizerAuthorizationStatus {
        let status = SFSpeechRecognizer.authorizationStatus()
        guard status == .notDetermined else { return status }
        return await withCheckedContinuation { cont in
            SFSpeechRecognizer.requestAuthorization { cont.resume(returning: $0) }
        }
    }

    nonisolated private static func tap(_ request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        { buf, _ in request.append(buf) }
    }

    struct Result {
        let text: String
        let start: TimeInterval
        let end: TimeInterval
        let at: TimeInterval
    }

    nonisolated private static func handler(_ gen: Int) -> (SFSpeechRecognitionResult?, Error?) -> Void {
        { result, error in
            let r = result.map { res -> Result in
                let segs = res.bestTranscription.segments
                return Result(
                    text: res.bestTranscription.formattedString,
                    start: segs.first?.timestamp ?? 0,
                    end: segs.last.map { $0.timestamp + $0.duration } ?? 0,
                    at: ProcessInfo.processInfo.systemUptime)
            }
            let isFinal = result?.isFinal ?? false
            let message = error?.localizedDescription
            Task { @MainActor in
                SpeechEngine.shared.update(gen, result: r, isFinal: isFinal, error: message)
            }
        }
    }
}
