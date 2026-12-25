import AVFoundation
import Foundation
import UIKit

/// Ultra-low-latency (~8ms) synthesized tactile micro-clicks + optional hardware haptics.
/// Note: iPad Pro M2 + Apple Pencil 2 have no internal vibration motor, so rich synthesized
/// acoustic detents provide physical feedback; devices with Taptic / Pencil Pro haptics also
/// receive UIImpactFeedbackGenerator pulses automatically.
final class MicroAudioEngine {
    enum ClickKind: String {
        case snap
        case dragTick
        case angleLock
        case drillStep
        case radialTick
        case commit
    }

    var isEnabled: Bool = true
    var volume: Float = 0.52 {
        didSet {
            let clamped = max(0.0, min(1.0, volume))
            engine.mainMixerNode.outputVolume = clamped
        }
    }

    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var buffers: [ClickKind: AVAudioPCMBuffer] = [:]
    private let format: AVAudioFormat
    private var isStarted = false
    private let lightHaptic = UIImpactFeedbackGenerator(style: .light)
    private let mediumHaptic = UIImpactFeedbackGenerator(style: .medium)

    init() {
        self.format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        engine.mainMixerNode.outputVolume = volume
        buildProceduralBuffers()
        configureAudioSession()
        lightHaptic.prepare()
        mediumHaptic.prepare()
    }

    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            // Use .playback + .mixWithOthers so tactile micro-clicks remain audible even when
            // iPadOS Control Center Silent Mode is toggled on (controlled via app Sound On/Off toggle).
            try session.setCategory(.playback, options: [.mixWithOthers])
            try session.setPreferredIOBufferDuration(0.005)
            try session.setActive(true)
            try engine.start()
            isStarted = true
        } catch {
            isStarted = false
        }
    }

    private func buildProceduralBuffers() {
        buffers[.snap] = makeDetent(freq: 1480, bodyFreq: 420, durationMs: 9, gain: 0.58)
        buffers[.dragTick] = makeDetent(freq: 1080, bodyFreq: 310, durationMs: 5, gain: 0.28)
        buffers[.angleLock] = makeDetent(freq: 2150, bodyFreq: 560, durationMs: 8, gain: 0.62)
        buffers[.drillStep] = makeDetent(freq: 1220, bodyFreq: 360, durationMs: 9, gain: 0.54)
        buffers[.radialTick] = makeDetent(freq: 1780, bodyFreq: 480, durationMs: 7, gain: 0.46)
        buffers[.commit] = makeDetent(freq: 980, bodyFreq: 290, durationMs: 14, gain: 0.68)
    }

    private func makeDetent(freq: Double, bodyFreq: Double, durationMs: Double, gain: Float) -> AVAudioPCMBuffer {
        let sampleRate = format.sampleRate
        let count = AVAudioFrameCount(sampleRate * (durationMs / 1000.0))
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count)!
        buffer.frameLength = count
        guard let ptr = buffer.floatChannelData?[0] else { return buffer }

        for i in 0..<Int(count) {
            let t = Double(i) / sampleRate
            let crispEnv = exp(-t * 580.0)
            let bodyEnv = exp(-t * 280.0)
            let sample = (
                sin(2.0 * .pi * freq * t) * crispEnv * 0.65 +
                sin(2.0 * .pi * (freq * 1.88) * t) * crispEnv * 0.22 +
                sin(2.0 * .pi * bodyFreq * t) * bodyEnv * 0.45
            )
            ptr[i] = Float(sample) * gain
        }
        return buffer
    }

    func play(_ kind: ClickKind) {
        guard isEnabled, volume > 0.01 else { return }

        // Fire hardware haptics on supported iPad/Pencil Pro/iPhone hardware
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            switch kind {
            case .commit, .angleLock:
                self.mediumHaptic.impactOccurred(intensity: CGFloat(self.volume))
            default:
                self.lightHaptic.impactOccurred(intensity: CGFloat(self.volume))
            }
        }

        guard isStarted, let buf = buffers[kind] else { return }
        if !engine.isRunning {
            try? engine.start()
        }
        player.scheduleBuffer(buf, at: nil, options: .interrupts, completionHandler: nil)
        if !player.isPlaying {
            player.play()
        }
    }
}
