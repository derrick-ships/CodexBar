import AppKit
import CodexBarCore
import SwiftUI
import WebKit

/// Persists a captured in-app session into the provider's manual cookie slot.
///
/// Writing to the manual slot (and switching the provider to `.manual`) puts the in-app
/// session above browser scraping: API key/OAuth still resolves first, the saved session
/// then replaces auto-imported browser cookies.
@MainActor
enum WebLoginSessionApplier {
    @discardableResult
    static func apply(cookieHeader: String, provider: UsageProvider, settings: SettingsStore) -> Bool {
        guard let normalized = CookieHeaderNormalizer.normalize(cookieHeader) else { return false }
        settings[providerConfig: provider, field: .cookieHeader] = normalized
        settings.setCookieSource(.manual, provider: provider)
        // Codex's web extras are gated by this preference; a saved session implies the user wants them.
        if provider == .codex {
            settings.openAIWebAccessEnabled = true
        }
        return true
    }

    static func clear(provider: UsageProvider, settings: SettingsStore) {
        settings[providerConfig: provider, field: .cookieHeader] = ""
        settings.setCookieSource(.auto, provider: provider)
    }
}

/// Refreshes one provider after a session is saved, without keeping the usage store alive.
@MainActor
struct WebLoginRefreshAction {
    let provider: UsageProvider
    weak var store: UsageStore?

    init(provider: UsageProvider, store: UsageStore) {
        self.provider = provider
        self.store = store
    }

    func run() async {
        await self.store?.refreshProvider(self.provider, allowDisabled: true)
    }
}

/// Presents the in-app web login window for one provider and routes the resulting session
/// into settings.
@MainActor
final class WebLoginPresenter {
    static let shared = WebLoginPresenter()

    private var windowController: WebLoginWindowController?

    func present(provider: UsageProvider, settings: SettingsStore, store: UsageStore) {
        guard let entry = WebLoginProviderCatalog.resolvedEntry(for: provider) else { return }
        let controller = self.windowController ?? WebLoginWindowController()
        self.windowController = controller
        controller.show(provider: provider, entry: entry, settings: settings, store: store)
    }
}

@MainActor
final class WebLoginWindowController: NSWindowController, NSWindowDelegate {
    static let defaultSize = NSSize(width: 800, height: 660)

    private let sessionStore = WebLoginSessionStore()

    init() {
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: Self.defaultSize),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false)
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.center()
        super.init(window: window)
        window.delegate = self
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func show(
        provider: UsageProvider,
        entry: WebLoginProviderCatalog.Entry,
        settings: SettingsStore,
        store: UsageStore)
    {
        let refresh = WebLoginRefreshAction(provider: provider, store: store)
        let actions = WebLoginSheetActions(
            savedHeader: { [sessionStore] in
                await sessionStore.cookieHeader(for: provider)
            },
            saveHeader: { [sessionStore] in
                guard let header = await sessionStore.cookieHeader(for: provider), WebLoginSessionApplier.apply(
                    cookieHeader: header,
                    provider: provider,
                    settings: settings)
                else { return nil }
                await ProviderSettingsRefreshInteraction.perform { await refresh.run() }
                return header
            },
            clear: { [sessionStore] in
                await sessionStore.clearSession(for: provider, entry: entry)
                WebLoginSessionApplier.clear(provider: provider, settings: settings)
            },
            credentialPriority: {
                WebLoginCredentialPriority.resolve(for: provider, settings: settings)
            })
        let root = WebLoginSheetView(
            providerName: WebLoginProviderCatalog.displayName(for: provider),
            loginURL: entry.loginURL,
            dataStore: self.sessionStore.dataStore(for: provider),
            allowedDomains: entry.cookieDomains,
            actions: actions)
        self.window?.title = L("%@ Sign-In", WebLoginProviderCatalog.displayName(for: provider))
        self.window?.contentViewController = NSHostingController(rootView: root.codexBarLocalized())
        self.showWindow(nil)
        self.window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowWillClose(_ notification: Notification) {
        guard let window else { return }
        window.contentViewController = nil
        WebKitTeardown.scheduleCleanup(owner: window, window: window, webView: nil)
    }
}
