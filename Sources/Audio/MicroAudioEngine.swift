import AVFoundation
import Foundation
import UIKit

/// Studio-grade ultra-low-latency (~5ms) physical-modeling tactile audio & haptic engine.
///
/// Design principles (inspired by Apple Watch Digital Crown, Leica aperture detents, and Paper):
/// - Zero shrill sine beeps: every detent blends a 0.15ms raised-cosine attack, a biquad-filtered
///   ceramic/wood micro-transient, and a pitch-dropping sub-tactile low-end membrane thump (95-210Hz).
/// - 6-voice AVAudioPlayerNode round-robin pool: rapid detents overlap cleanly with zero `.interrupts` DC pops.
/// - Progressive pitch-stepped `drillStep` (levels 0..5) so your ear feels descending through DOM depth.
/// - Automatic UIKit Taptic feedback (`UISelectionFeedbackGenerator` + `.rigid`/`.soft` impact) on supported hardware.
final class MicroAudioEngine {
    enum ClickKind: String {
        case snap
        case dragTick
        case angleLock
        case drillStep
        case radialTick
        case commit
    }

    enum SoundProfile: String {
        case tactile // Crisp machined ceramic + warm sub-thump (default)
        case paper   // Whisper-soft matte paper & graphite thock
        case off     // Silent
    }

    var isEnabled: Bool = true
    var profile: SoundProfile = .tactile {
        didSet {
            if oldValue != profile {
                buildAllBuffers()
            }
        }
    }
    var volume: Float = 0.65 {
        didSet {
            let clamped = max(0.0, min(1.0, volume))
            engine.mainMixerNode.outputVolume = clamped
        }
    }

    private let engine = AVAudioEngine()
    private let voices: [AVAudioPlayerNode]
    private var voiceIndex: Int = 0
    private var buffers: [ClickKind: AVAudioPCMBuffer] = [:]
    private var drillBuffers: [AVAudioPCMBuffer] = []
    private let format: AVAudioFormat
    private var isStarted = false

    private let selectionHaptic = UISelectionFeedbackGenerator()
    private let rigidHaptic = UIImpactFeedbackGenerator(style: .rigid)
    private let softHaptic = UIImpactFeedbackGenerator(style: .soft)

    init() {
        self.format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
        var pool: [AVAudioPlayerNode] = []
        for _ in 0..<6 {
            let node = AVAudioPlayerNode()
            engine.attach(node)
            engine.connect(node, to: engine.mainMixerNode, format: format)
            pool.append(node)
        }
        self.voices = pool
        engine.mainMixerNode.outputVolume = volume

        buildAllBuffers()
        configureAudioSession()

        selectionHaptic.prepare()
        rigidHaptic.prepare()
        softHaptic.prepare()
    }

    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            // .playback + .mixWithOthers keeps tactile clicks consistent regardless of iPadOS Silent Mode
            // (and never pauses user's background music/podcasts).
            try session.setCategory(.playback, options: [.mixWithOthers])
            try session.setPreferredIOBufferDuration(0.005)
            try session.setActive(true)
            try engine.start()
            isStarted = true
        } catch {
            isStarted = false
        }
    }

    private func buildAllBuffers() {
        let isSoft = (profile == .paper)
        let brightScale: Double = isSoft ? 0.68 : 1.0
        let gainScale: Float = isSoft ? 0.72 : 1.0

        // 1. Snap: Crisp dry magnetic block kiss (no beep — filtered wood/ceramic tap + 175->92Hz body)
        buffers[.snap] = makePhysicalDetent(
            durationMs: isSoft ? 9.5 : 8.0,
            bodyStartHz: 185 * brightScale,
            bodyEndHz: 88,
            bodyDecay: 240,
            bodyMix: 0.72,
            clickCenterHz: 1180 * brightScale,
            clickQ: 2.2,
            clickDecay: 820,
            clickMix: isSoft ? 0.24 : 0.42,
            gain: 0.78 * gainScale,
            seed: 11
        )

        // 2. Drag Tick: Ultra-subtle watch crown micro-tick (barely audible whisper)
        buffers[.dragTick] = makePhysicalDetent(
            durationMs: 5.5,
            bodyStartHz: 150 * brightScale,
            bodyEndHz: 85,
            bodyDecay: 380,
            bodyMix: 0.48,
            clickCenterHz: 940 * brightScale,
            clickQ: 1.8,
            clickDecay: 1150,
            clickMix: 0.22,
            gain: 0.34 * gainScale,
            seed: 23
        )

        // 3. Angle Lock (45° shader notch): Machined Leica aperture detent (focused warm resonant knock)
        buffers[.angleLock] = makePhysicalDetent(
            durationMs: 11.0,
            bodyStartHz: 245 * brightScale,
            bodyEndHz: 115,
            bodyDecay: 210,
            bodyMix: 0.62,
            clickCenterHz: 1520 * brightScale,
            clickQ: 4.2,
            clickDecay: 520,
            clickMix: isSoft ? 0.28 : 0.46,
            gain: 0.74 * gainScale,
            seed: 37
        )

        // 4. Radial Wheel Open: Airy spring-loaded mechanical shutter (upward subtle pitch bloom)
        buffers[.radialTick] = makePhysicalDetent(
            durationMs: 13.0,
            bodyStartHz: 135 * brightScale,
            bodyEndHz: 205 * brightScale,
            bodyDecay: 180,
            bodyMix: 0.68,
            clickCenterHz: 1040 * brightScale,
            clickQ: 2.6,
            clickDecay: 640,
            clickMix: 0.30,
            gain: 0.68 * gainScale,
            seed: 51
        )

        // 5. Commit (Create / Sketch-to-DOM / MCP / Export): Luxurious warm two-stage wooden double-thock
        buffers[.commit] = makeDoubleThock(
            firstBodyHz: 155 * brightScale,
            secondBodyHz: 275 * brightScale,
            secondClickHz: 1260 * brightScale,
            delayMs: 22.0,
            gain: 0.80 * gainScale,
            isSoft: isSoft
        )

        // 6. Force-to-Drill Depth Steps (Levels 0..5): Progressive pentatonic wooden/glass thocks
        //    As you press firmer from Artboard -> Container -> Row -> Button, each deeper layer steps up warmly.
        let ratios: [Double] = [1.0, 1.125, 1.26, 1.414, 1.587, 1.78]
        drillBuffers = ratios.enumerated().map { idx, ratio in
            makePhysicalDetent(
                durationMs: 10.5,
                bodyStartHz: 165.0 * ratio * brightScale,
                bodyEndHz: 96.0 * ratio * brightScale,
                bodyDecay: 230,
                bodyMix: 0.68,
                clickCenterHz: 960.0 * ratio * brightScale,
                clickQ: 3.4,
                clickDecay: 620,
                clickMix: isSoft ? 0.24 : 0.38,
                gain: 0.72 * gainScale,
                seed: UInt64(71 + idx * 17)
            )
        }
        buffers[.drillStep] = drillBuffers[0]
    }

    /// Synthesizes a dry, natural physical detent:
    /// - Smooth raised-cosine attack (0.18ms) -> eliminates harsh speaker click artifacts
    /// - Pitch-swept low-frequency damped membrane body -> physical weight you feel in the iPad chassis
    /// - 2nd-order biquad band-pass filtered noise burst -> crisp tactile material texture (ceramic/wood/paper)
    /// - Gentle soft-clipping tanh stage -> analog warmth
    private func makePhysicalDetent(
        durationMs: Double,
        bodyStartHz: Double,
        bodyEndHz: Double,
        bodyDecay: Double,
        bodyMix: Double,
        clickCenterHz: Double,
        clickQ: Double,
        clickDecay: Double,
        clickMix: Double,
        gain: Float,
        seed: UInt64
    ) -> AVAudioPCMBuffer {
        let sr = format.sampleRate
        let count = max(64, Int(sr * (durationMs / 1000.0)))
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count))!
        buffer.frameLength = AVAudioFrameCount(count)
        guard let ptr = buffer.floatChannelData?[0] else { return buffer }

        // Biquad bandpass filter coefficients (Audio EQ Cookbook)
        let w0 = 2.0 * .pi * min(clickCenterHz, sr * 0.42) / sr
        let alpha = sin(w0) / (2.0 * max(0.5, clickQ))
        let b0 = alpha
        let b1 = 0.0
        let b2 = -alpha
        let a0 = 1.0 + alpha
        let a1 = -2.0 * cos(w0)
        let a2 = 1.0 - alpha
        let nb0 = b0 / a0, nb1 = b1 / a0, nb2 = b2 / a0, na1 = a1 / a0, na2 = a2 / a0

        var x1 = 0.0, x2 = 0.0, y1 = 0.0, y2 = 0.0
        var rng = seed &* 6364136223846793005 &+ 1442695040888963407
        var phase = 0.0

        let attackSec = 0.00022 // 0.22ms raised-cosine fade-in
        let tailFadeSamples = max(16, Int(sr * 0.0012))

        for i in 0..<count {
            let t = Double(i) / sr

            // Deterministic white noise -> resonant bandpass impulse
            rng = rng &* 6364136223846793005 &+ 1442695040888963407
            let white = (Double(Int64(bitPattern: rng) >> 33) / Double(Int32.max))
            let filtered = nb0 * white + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2
            x2 = x1; x1 = white
            y2 = y1; y1 = filtered

            // Pitch-swept membrane thump (instantaneous frequency glides smoothly from bodyStartHz -> bodyEndHz)
            let instFreq = bodyEndHz + (bodyStartHz - bodyEndHz) * exp(-t * 420.0)
            phase += 2.0 * .pi * instFreq / sr
            let body = sin(phase) * exp(-t * bodyDecay)

            // Crisp micro-transient burst
            let click = filtered * 2.6 * exp(-t * clickDecay)

            // Raised-cosine attack + clean tail fade-out so buffer never ends with a DC step
            let atk = t < attackSec ? (0.5 - 0.5 * cos(.pi * t / attackSec)) : 1.0
            let rem = count - 1 - i
            let rel = rem < tailFadeSamples ? (Double(rem) / Double(tailFadeSamples)) : 1.0

            let raw = (body * bodyMix + click * clickMix) * atk * rel
            ptr[i] = Float(tanh(raw * 1.15)) * gain
        }
        return buffer
    }

    private func makeDoubleThock(
        firstBodyHz: Double,
        secondBodyHz: Double,
        secondClickHz: Double,
        delayMs: Double,
        gain: Float,
        isSoft: Bool
    ) -> AVAudioPCMBuffer {
        let sr = format.sampleRate
        let first = makePhysicalDetent(
            durationMs: 11.0,
            bodyStartHz: firstBodyHz,
            bodyEndHz: 78,
            bodyDecay: 210,
            bodyMix: 0.78,
            clickCenterHz: 880,
            clickQ: 2.0,
            clickDecay: 860,
            clickMix: isSoft ? 0.18 : 0.30,
            gain: 0.85,
            seed: 91
        )
        let second = makePhysicalDetent(
            durationMs: 16.0,
            bodyStartHz: secondBodyHz,
            bodyEndHz: secondBodyHz * 0.78,
            bodyDecay: 165,
            bodyMix: 0.72,
            clickCenterHz: secondClickHz,
            clickQ: 3.8,
            clickDecay: 480,
            clickMix: isSoft ? 0.22 : 0.36,
            gain: 0.76,
            seed: 109
        )

        let offset = Int(sr * (delayMs / 1000.0))
        let total = max(Int(first.frameLength), offset + Int(second.frameLength))
        let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(total))!
        out.frameLength = AVAudioFrameCount(total)
        guard let dst = out.floatChannelData?[0],
              let p1 = first.floatChannelData?[0],
              let p2 = second.floatChannelData?[0] else {
            return out
        }

        for i in 0..<total {
            var v: Float = 0
            if i < Int(first.frameLength) { v += p1[i] }
            if i >= offset && (i - offset) < Int(second.frameLength) { v += p2[i - offset] }
            dst[i] = Float(tanh(Double(v))) * gain
        }
        return out
    }

    func play(_ kind: ClickKind, step: Int = 0) {
        guard isEnabled, profile != .off, volume > 0.01 else { return }

        // Fire hardware haptics on supported Pencil Pro / Taptic-equipped devices
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let intensity = CGFloat(max(0.25, min(1.0, self.volume)))
            switch kind {
            case .drillStep, .dragTick:
                self.selectionHaptic.selectionChanged()
                self.selectionHaptic.prepare()
            case .commit:
                self.softHaptic.impactOccurred(intensity: intensity)
                self.softHaptic.prepare()
            case .snap, .angleLock, .radialTick:
                self.rigidHaptic.impactOccurred(intensity: intensity * 0.85)
                self.rigidHaptic.prepare()
            }
        }

        guard isStarted else { return }
        let buf: AVAudioPCMBuffer?
        if kind == .drillStep && !drillBuffers.isEmpty {
            let clampedIdx = max(0, min(drillBuffers.count - 1, step))
            buf = drillBuffers[clampedIdx]
        } else {
            buf = buffers[kind]
        }
        guard let buffer = buf else { return }

        if !engine.isRunning {
            try? engine.start()
        }

        // Round-robin voice pool: zero `.interrupts` pops even during rapid Force-to-Drill sweeps
        let voice = voices[voiceIndex]
        voiceIndex = (voiceIndex + 1) % voices.count
        voice.scheduleBuffer(buffer, at: nil, options: [], completionHandler: nil)
        if !voice.isPlaying {
            voice.play()
        }
    }
}
