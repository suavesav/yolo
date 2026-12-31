import AVFoundation
import Accelerate
import UIKit

struct PitchBridge: Bridge {
    let permissions: [SystemPermission] = [.microphone]
    let freeMethods: Set<String> = ["pitch.stop", "pitch.tone"]

    func register(_ r: inout Registry) {
        r["pitch.start"] = { _ in
            ["sampleRate": try await PitchEngine.shared.start()]
        }
        r["pitch.read"] = { params in
            let gate = (params["gate"] as? Double).map(Float.init) ?? 0.005
            return try PitchEngine.shared.read(gate: gate)
        }
        r["pitch.stop"] = { _ in
            PitchEngine.shared.stop()
            return ["ok": true]
        }
        r["pitch.tone"] = { params in
            guard let freq = params["freq"] as? Double, freq >= 20, freq <= 4000 else {
                throw BridgeError("pitch: bad freq")
            }
            let seconds = min(max(params["seconds"] as? Double ?? 2.5, 0.1), 10)
            try PitchEngine.shared.tone(freq: freq, seconds: seconds)
            return ["ok": true]
        }
    }
}

final class SampleRing: @unchecked Sendable {
    private let lock = NSLock()
    private var data: [Float]
    private var head = 0
    private var filled = 0
    let capacity: Int

    init(capacity: Int) {
        self.capacity = capacity
        data = [Float](repeating: 0, count: capacity)
    }

    func write(_ p: UnsafePointer<Float>, count: Int) {
        lock.lock(); defer { lock.unlock() }
        for i in 0..<count {
            data[head] = p[i]
            head = (head + 1) % capacity
        }
        filled = min(capacity, filled + count)
    }

    func snapshot() -> [Float]? {
        lock.lock(); defer { lock.unlock() }
        guard filled == capacity else { return nil }
        return Array(data[head...] + data[..<head])
    }

    func clear() {
        lock.lock(); defer { lock.unlock() }
        head = 0
        filled = 0
    }
}

final class ToneState: @unchecked Sendable {
    private let lock = NSLock()
    private var freq = 0.0
    private var phase = 0.0
    private var t = 0.0
    private var length = 0.0

    func trigger(freq: Double, seconds: Double) {
        lock.lock(); defer { lock.unlock() }
        self.freq = freq
        t = 0
        length = seconds
    }

    func render(_ out: UnsafeMutablePointer<Float>, frames: Int, sampleRate: Double) {
        lock.lock(); defer { lock.unlock() }
        let dt = 1 / sampleRate
        for i in 0..<frames {
            guard t < length, freq > 0 else { out[i] = 0; continue }
            let attack = min(1, t / 0.02)
            let decay = pow(0.0003, t / length)
            let tri = 4 * abs(phase - 0.5) - 1
            out[i] = Float(0.35 * attack * decay * tri)
            phase += freq * dt
            if phase >= 1 { phase -= 1 }
            t += dt
        }
    }
}

@MainActor
final class PitchEngine {
    static let shared = PitchEngine()

    private let ring = SampleRing(capacity: 4096)
    private var engine: AVAudioEngine?
    private var sampleRate = 48000.0
    private let toneState = ToneState()
    private var toneEngine: AVAudioEngine?
    private var toneEnd: DispatchWorkItem?
    private var background: NSObjectProtocol?
    private var cancels = 0

    func start() async throws -> Double {
        if engine != nil { return sampleRate }
        let before = cancels
        guard await AVAudioApplication.requestRecordPermission() else { throw BridgeError("microphone denied") }
        guard cancels == before else { throw BridgeError("pitch: stopped") }
        try configureSession(record: true)
        let e = AVAudioEngine()
        let input = e.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw BridgeError("pitch: no microphone input") }
        sampleRate = format.sampleRate
        ring.clear()
        input.installTap(onBus: 0, bufferSize: 2048, format: format, block: Self.tap(ring))
        do {
            try e.start()
        } catch {
            input.removeTap(onBus: 0)
            throw BridgeError("pitch: \(error.localizedDescription)")
        }
        engine = e
        background = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { _ in
            Task { @MainActor in PitchEngine.shared.stop() }
        }
        return sampleRate
    }

    func read(gate: Float) throws -> [String: Any] {
        guard engine != nil else { throw BridgeError("pitch: not started") }
        guard let buf = ring.snapshot() else { return ["freq": NSNull(), "clarity": 0, "rms": 0] }
        var rms: Float = 0
        vDSP_rmsqv(buf, 1, &rms, vDSP_Length(buf.count))
        guard rms >= gate, let p = Self.yin(buf, sampleRate: sampleRate) else {
            return ["freq": NSNull(), "clarity": 0, "rms": Double(rms)]
        }
        return ["freq": p.freq, "clarity": p.clarity, "rms": Double(rms)]
    }

    func cancel() {
        cancels += 1
        stop()
    }

    func stop() {
        if let background { NotificationCenter.default.removeObserver(background) }
        background = nil
        guard let e = engine else { return }
        e.inputNode.removeTap(onBus: 0)
        e.stop()
        engine = nil
        ring.clear()
        if toneEngine == nil { deactivate() }
    }

    func tone(freq: Double, seconds: Double) throws {
        if toneEngine == nil {
            if engine == nil { try configureSession(record: false) }
            let e = AVAudioEngine()
            let rate = e.outputNode.outputFormat(forBus: 0).sampleRate
            let format = AVAudioFormat(standardFormatWithSampleRate: rate > 0 ? rate : 48000, channels: 1)!
            let source = AVAudioSourceNode(format: format, renderBlock: Self.render(toneState, sampleRate: format.sampleRate))
            e.attach(source)
            e.connect(source, to: e.mainMixerNode, format: format)
            do { try e.start() } catch { throw BridgeError("pitch: \(error.localizedDescription)") }
            toneEngine = e
        }
        toneState.trigger(freq: freq, seconds: seconds)
        toneEnd?.cancel()
        let end = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.toneEngine?.stop()
            self.toneEngine = nil
            if self.engine == nil { self.deactivate() }
        }
        toneEnd = end
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds + 0.1, execute: end)
    }

    private func configureSession(record: Bool) throws {
        let s = AVAudioSession.sharedInstance()
        do {
            if record {
                try s.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .mixWithOthers])
            } else {
                try s.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            }
            try s.setActive(true)
        } catch {
            throw BridgeError("pitch: \(error.localizedDescription)")
        }
    }

    private func deactivate() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    nonisolated private static func tap(_ ring: SampleRing) -> AVAudioNodeTapBlock {
        { buf, _ in
            guard let ch = buf.floatChannelData?[0] else { return }
            ring.write(ch, count: Int(buf.frameLength))
        }
    }

    nonisolated private static func render(_ state: ToneState, sampleRate: Double) -> AVAudioSourceNodeRenderBlock {
        { _, _, frameCount, abl in
            let list = UnsafeMutableAudioBufferListPointer(abl)
            for b in list {
                guard let p = b.mData?.assumingMemoryBound(to: Float.self) else { continue }
                state.render(p, frames: Int(frameCount), sampleRate: sampleRate)
            }
            return noErr
        }
    }

    nonisolated static func yin(_ buf: [Float], sampleRate: Double, minHz: Double = 60, maxHz: Double = 1100,
                                threshold: Float = 0.15) -> (freq: Double, clarity: Double)? {
        let w = buf.count / 2
        let tauMin = max(2, Int(sampleRate / maxHz))
        let tauMax = min(w - 1, Int((sampleRate / minHz).rounded(.up)))
        guard tauMax > tauMin else { return nil }
        var d = [Float](repeating: 0, count: tauMax + 2)
        buf.withUnsafeBufferPointer { p in
            let base = p.baseAddress!
            for tau in 1...(tauMax + 1) {
                var s: Float = 0
                vDSP_distancesq(base, 1, base + tau, 1, &s, vDSP_Length(w))
                d[tau] = s
            }
        }
        var cmnd = [Float](repeating: 1, count: tauMax + 2)
        var running: Float = 0
        for tau in 1...(tauMax + 1) {
            running += d[tau]
            cmnd[tau] = running == 0 ? 1 : d[tau] * Float(tau) / running
        }
        var found = -1
        var t = tauMin
        while t <= tauMax {
            if cmnd[t] < threshold {
                while t + 1 <= tauMax && cmnd[t + 1] < cmnd[t] { t += 1 }
                found = t
                break
            }
            t += 1
        }
        guard found > 0 else { return nil }
        let a = Double(cmnd[found - 1]), b = Double(cmnd[found]), c = Double(cmnd[found + 1])
        let den = a + c - 2 * b
        let shift = den == 0 ? 0 : (a - c) / (2 * den)
        let period = Double(found) + max(-1, min(1, shift))
        return (sampleRate / period, 1 - b)
    }
}
