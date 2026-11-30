import Foundation

/// Process-wide owner of the PWA sync config and bridge, so the app delegate and the preferences
/// pane share one instance without threading new dependencies through `PreferencesView`.
///
/// A class (not an enum) because the shared bridge must be a single stored instance: a second
/// `PWASyncBridge` observing `.codexbarUsageSnapshotsDidChange` would double every push.
@MainActor
final class PWASyncEnvironment {
    static let shared = PWASyncEnvironment()

    let config: PWASyncConfig
    let bridge: PWASyncBridge

    private init() {
        let config = PWASyncConfig()
        self.config = config
        self.bridge = PWASyncBridge(config: config)
    }

    func start() {
        self.bridge.start()
    }

    func stop() {
        self.bridge.stop()
    }
}
