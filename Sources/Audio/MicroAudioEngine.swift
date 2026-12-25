import AudioToolbox
import Foundation
import UIKit

/// Native iPadOS tactile feedback & optional Apple system micro-ticks.
///
/// Design philosophy:
/// - Default mode is `.haptics` (completely silent on M2 iPad Pro speakers; fires crisp native
///   UIKit Taptic Engine feedback on hardware that supports it like Apple Pencil Pro / iPhone).
/// - Optional `.system` mode uses Apple's own engineered iPadOS picker-wheel micro-tick
///   (SystemSoundID 1157 — the subtle detent used in iOS Date Pickers & Camera zoom dials),
///   with zero synthetic oscillator buzz or DSP artifacts.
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
        case haptics // Default: silent speakers, native Taptic haptics where supported
        case system  // Opt-in: authentic Apple iOS picker-wheel micro-tick (1157) + haptics
        case off     // Completely off
    }

    var isEnabled: Bool = true
    var profile: SoundProfile = .haptics
    var volume: Float = 0.5

    private let selectionHaptic = UISelectionFeedbackGenerator()
    private let rigidHaptic = UIImpactFeedbackGenerator(style: .rigid)
    private let softHaptic = UIImpactFeedbackGenerator(style: .soft)
    private var lastSystemTickTime: CFTimeInterval = 0

    init() {
        selectionHaptic.prepare()
        rigidHaptic.prepare()
        softHaptic.prepare()
    }

    func play(_ kind: ClickKind, step: Int = 0) {
        guard isEnabled, profile != .off else { return }
        // Never make noise on continuous drag ticks
        if kind == .dragTick { return }

        // 1. Native hardware haptics (Apple Pencil Pro / M4 iPad / iPhone Taptic Engine)
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            switch kind {
            case .drillStep, .radialTick:
                self.selectionHaptic.selectionChanged()
                self.selectionHaptic.prepare()
            case .commit:
                self.softHaptic.impactOccurred(intensity: 0.7)
                self.softHaptic.prepare()
            case .snap, .angleLock:
                self.rigidHaptic.impactOccurred(intensity: 0.6)
                self.rigidHaptic.prepare()
            case .dragTick:
                break
            }
        }

        // 2. Authentic Apple iPadOS system micro-tick (opt-in `.system` profile only; rate-limited to avoid chatter)
        guard profile == .system else { return }
        let now = CACurrentMediaTime()
        guard (now - lastSystemTickTime) > 0.045 else { return }
        lastSystemTickTime = now

        switch kind {
        case .snap, .angleLock, .drillStep, .radialTick:
            // Native iOS UIPickerView micro-tick (whisper-clean hardware detent)
            AudioServicesPlaySystemSound(1157)
        case .commit:
            // Subtle native tactile tap
            AudioServicesPlaySystemSound(1104)
        case .dragTick:
            break
        }
    }
}
