import AVFoundation
import Foundation

/// Ultra-low-latency (~8ms) synthesized mechanical micro-clicks for iPad Pro
/// (compensating for the absence of a Taptic Engine on iPad Pro M2).
final class MicroAudioEngine {
    enum ClickKind: String {
        case snap
        case angleLock
        case drillStep
        case radialTick
        case commit
    }

    var isEnabled: Bool = true

    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var buffers: [ClickKind: AVAudioPCMBuffer] = [:]
    private let format: AVAudioFormat
    private var isStarted = false

    init() {
        self.format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        engine.mainMixerNode.outputVolume = 0.28
        buildProceduralBuffers()
        configureAudioSession()
    }

    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.ambient, options: [.mixWithOthers])
            try session.setPreferredIOBufferDuration(0.005)
            try session.setActive(true)
            try engine.start()
            isStarted = true
        } catch {
            isStarted = false
        }
    }

    private func buildProceduralBuffers() {
        buffers[.snap] = makeImpulse(freq: 1450, durationMs: 7, gain: 0.35)
        buffers[.angleLock] = makeImpulse(freq: 2100, durationMs: 6, gain: 0.42)
        buffers[.drillStep] = makeImpulse(freq: 1180, durationMs: 8, gain: 0.38)
        buffers[.radialTick] = makeImpulse(freq: 1720, durationMs: 6, gain: 0.30)
        buffers[.commit] = makeImpulse(freq: 920, durationMs: 11, gain: 0.45)
    }

    private func makeImpulse(freq: Double, durationMs: Double, gain: Float) -> AVAudioPCMBuffer {
        let sampleRate = format.sampleRate
        let count = AVAudioFrameCount(sampleRate * (durationMs / 1000.0))
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count)!
        buffer.frameLength = count
        guard let ptr = buffer.floatChannelData?[0] else { return buffer }

        for i in 0..<Int(count) {
            let t = Double(i) / sampleRate
            let env = exp(-t * 620.0)
            let tone = sin(2.0 * .pi * freq * t) + 0.35 * sin(2.0 * .pi * (freq * 1.92) * t)
            ptr[i] = Float(tone * env) * gain
        }
        return buffer
    }

    func play(_ kind: ClickKind) {
        guard isEnabled, isStarted, let buf = buffers[kind] else { return }
        if !engine.isRunning {
            try? engine.start()
        }
        player.scheduleBuffer(buf, at: nil, options: .interrupts, completionHandler: nil)
        if !player.isPlaying {
            player.play()
        }
    }
}
