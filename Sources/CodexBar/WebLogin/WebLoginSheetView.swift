import AppKit
import CodexBarCore
import SwiftUI
import WebKit

/// Keeps the login `WKWebView` scoped to the provider's own site.
///
/// Subframe navigations are allowed so OAuth/SSO flows (Google, Apple, etc.) can complete
/// inside the sheet. A main-frame navigation to another site opens in the default browser.
/// Cookie *extraction* is still filtered strictly to `allowedDomains`, so the saved session
/// only ever holds provider cookies even though OAuth subframes load during login.
@MainActor
final class WebLoginNavigationDelegate: NSObject, WKNavigationDelegate {
    private let allowedDomains: [String]
    private let onTitleChange: (String) -> Void

    init(allowedDomains: [String], onTitleChange: @escaping (String) -> Void) {
        self.allowedDomains = allowedDomains
        self.onTitleChange = onTitleChange
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy
    {
        guard let url = navigationAction.request.url,
              let host = url.host
        else { return .allow }
        let isSubframe = navigationAction.targetFrame?.isMainFrame == false
        if isSubframe || WebLoginProviderCatalog.matchesDomain(host, allowedDomains: self.allowedDomains) {
            return .allow
        }
        NSWorkspace.shared.open(url)
        return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let title = webView.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let host = webView.url?.host ?? ""
        self.onTitleChange(title.isEmpty ? host : title)
    }
}

/// Hosts the login `WKWebView` inside SwiftUI.
@MainActor
struct WebLoginWebView: NSViewRepresentable {
    let url: URL
    let dataStore: WKWebsiteDataStore
    let allowedDomains: [String]
    let onTitleChange: (String) -> Void

    func makeCoordinator() -> WebLoginNavigationDelegate {
        WebLoginNavigationDelegate(allowedDomains: self.allowedDomains, onTitleChange: self.onTitleChange)
    }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = self.dataStore
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.load(URLRequest(url: self.url))
        return webView
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        // The window rebuilds this view when the provider changes; nothing to update in place.
        _ = webView
        _ = context
    }
}

/// Everything the login sheet needs, resolved by the window controller.
@MainActor
struct WebLoginSheetActions {
    let savedHeader: @MainActor () async -> String?
    let saveHeader: @MainActor () async -> String?
    let clear: @MainActor () async -> Void
    /// Where the saved session sits relative to API key/OAuth and browser scraping.
    let credentialPriority: @MainActor () -> WebLoginCredentialSource
}

/// Login screen: page indicator, web content, and the Save Session / Sign Out controls.
@MainActor
struct WebLoginSheetView: View {
    let providerName: String
    let loginURL: URL?
    let dataStore: WKWebsiteDataStore
    let allowedDomains: [String]
    let actions: WebLoginSheetActions

    @State private var pageTitle: String
    @State private var statusText: String?
    @State private var hasSession = false
    @State private var isBusy = false

    init(
        providerName: String,
        loginURL: URL?,
        dataStore: WKWebsiteDataStore,
        allowedDomains: [String],
        actions: WebLoginSheetActions)
    {
        self.providerName = providerName
        self.loginURL = loginURL
        self.dataStore = dataStore
        self.allowedDomains = allowedDomains
        self.actions = actions
        self._pageTitle = State(initialValue: loginURL?.absoluteString ?? "")
    }

    var body: some View {
        VStack(spacing: 0) {
            self.header
            Divider()
            if let loginURL = self.loginURL {
                WebLoginWebView(
                    url: loginURL,
                    dataStore: self.dataStore,
                    allowedDomains: self.allowedDomains,
                    onTitleChange: { self.pageTitle = $0 })
                    .frame(minWidth: 720, minHeight: 480)
            }
            Divider()
            self.footer
        }
        .frame(minWidth: 760, minHeight: 620)
        .task { await self.reloadSavedState() }
    }

    private var header: some View {
        HStack(spacing: 10) {
            Image(systemName: "lock.fill")
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text(self.pageTitle)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 8)
            Text(L("Sign in to %@, then save the session.", self.providerName))
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var footer: some View {
        HStack(spacing: 12) {
            if let statusText {
                Text(statusText)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            } else {
                Text(self.priorityNote)
                    .font(.footnote)
                    .foregroundStyle(.tertiary)
                    .lineLimit(2)
            }
            Spacer()
            Button(role: .destructive) {
                Task { await self.signOut() }
            } label: {
                Label(L("Sign Out / Clear Session"), systemImage: "rectangle.portrait.and.arrow.right")
            }
            .disabled(self.isBusy || !self.hasSession)

            Button {
                Task { await self.save() }
            } label: {
                Label(L("Save Session"), systemImage: "checkmark.circle")
            }
            .keyboardShortcut(.defaultAction)
            .disabled(self.isBusy)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    private var priorityNote: String {
        switch self.actions.credentialPriority() {
        case .apiKeyOrOAuth:
            L("Your API key takes priority. This saved session is used only when the API key is unavailable.")
        case .inAppSession:
            L("This saved session is active and takes priority over browser cookie imports.")
        case .browserCookies:
            L("No saved session yet. Browser cookie imports are used until you save one here.")
        }
    }

    private func reloadSavedState() async {
        self.hasSession = await self.actions.savedHeader() != nil
    }

    private func save() async {
        self.isBusy = true
        defer { self.isBusy = false }
        self.statusText = L("Saving session…")
        guard let header = await self.actions.saveHeader() else {
            self.statusText = L("No %@ cookies found. Finish signing in first.", self.providerName)
            return
        }
        self.hasSession = true
        self.statusText = L("Session saved (%@ cookies).", "\(header.split(separator: ";").count)")
    }

    private func signOut() async {
        self.isBusy = true
        defer { self.isBusy = false }
        await self.actions.clear()
        self.hasSession = false
        self.statusText = L("Session cleared.")
    }
}
