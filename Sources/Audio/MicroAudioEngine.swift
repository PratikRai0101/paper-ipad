import AudioToolbox
import Foundation
import UIKit

/// Native iPadOS canvas feedback engine:
/// - Conditional iPadOS 17.5+ `UICanvasFeedbackGenerator` alignment & path-completion haptics
///   (activates automatically on Apple Pencil Pro and M4 iPad Pro Magic Keyboard trackpads;
///   M2 iPad Pro + Pencil 2 have no internal haptic motor).
/// - Optional native iOS picker-wheel micro-tick (`SystemSoundID 1157`) for acoustic detents.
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
        case system  // Native iOS picker-wheel micro-tick + conditional iPadOS 17.5+ Pencil Pro haptics
        case haptics // Silent speakers; conditional iPadOS 17.5+ UICanvasFeedbackGenerator haptics only
        case off     // Completely off
    }

    var isEnabled: Bool = true
    var profile: SoundProfile = .system
    var volume: Float = 0.5

    private var canvasFeedback: AnyObject?
    private var lastSystemTickTime: CFTimeInterval = 0

    func attach(to view: UIView) {
        if #available(iOS 17.5, *) {
            canvasFeedback = UICanvasFeedbackGenerator(view: view)
        }
    }

    func play(_ kind: ClickKind, at point: CGPoint = .zero, step: Int = 0) {
        guard isEnabled, profile != .off else { return }
        if kind == .dragTick { return }

        // 1. Conditional iPadOS 17.5+ Apple Pencil Pro / M4 trackpad canvas haptics
        if #available(iOS 17.5, *), let gen = canvasFeedback as? UICanvasFeedbackGenerator {
            DispatchQueue.main.async {
                switch kind {
                case .commit:
                    gen.pathCompleted(at: point)
                case .snap, .angleLock, .drillStep, .radialTick:
                    gen.alignmentOccurred(at: point)
                case .dragTick:
                    break
                }
            }
        }

        // 2. Native iPadOS picker-wheel micro-tick (opt-in `.system` profile; rate-limited to avoid chatter)
        guard profile == .system else { return }
        let now = CACurrentMediaTime()
        guard (now - lastSystemTickTime) > 0.045 else { return }
        lastSystemTickTime = now

        switch kind {
        case .snap, .angleLock, .drillStep, .radialTick:
            AudioServicesPlaySystemSound(1157)
        case .commit:
            AudioServicesPlaySystemSound(1104)
        case .dragTick:
            break
        }
    }
}
