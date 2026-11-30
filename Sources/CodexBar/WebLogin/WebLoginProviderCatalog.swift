import CodexBarCore
import Foundation

/// Maps cookie-capable providers to their in-app login URL and the cookie domains that
/// belong to that login session.
///
/// The catalog intentionally keeps this data pure (no WebKit types) so the mapping and
/// domain-matching rules stay unit-testable without touching a `WKWebsiteDataStore`.
struct WebLoginProviderCatalog: Sendable {
    struct Entry: Equatable, Sendable {
        let provider: UsageProvider
        let loginURLString: String
        let cookieDomains: [String]

        var loginURL: URL? {
            URL(string: self.loginURLString)
        }
    }

    /// Explicit logins for providers whose web session is a first-class credential source.
    static let explicitEntries: [UsageProvider: Entry] = [
        .codex: Entry(
            provider: .codex,
            loginURLString: "https://chatgpt.com/",
            cookieDomains: ["chatgpt.com", "openai.com"]),
        .openai: Entry(
            provider: .openai,
            loginURLString: "https://platform.openai.com/login",
            cookieDomains: ["platform.openai.com", "openai.com"]),
        .claude: Entry(
            provider: .claude,
            loginURLString: "https://claude.ai/login",
            cookieDomains: ["claude.ai", "claude.com", "anthropic.com"]),
        .cursor: Entry(
            provider: .cursor,
            loginURLString: "https://cursor.com/dashboard",
            cookieDomains: ["cursor.com", "cursor.sh"]),
    ]

    /// Explicit entry when we ship curated domains, otherwise a dashboard-URL fallback.
    static func resolvedEntry(for provider: UsageProvider) -> Entry? {
        if let explicit = self.explicitEntries[provider] {
            return explicit
        }
        guard let descriptor = ProviderDescriptorRegistry.all.first(where: { $0.id == provider }),
              let dashboardURL = descriptor.metadata.dashboardURL,
              let url = URL(string: dashboardURL),
              let host = url.host
        else { return nil }
        let domain = self.normalizedDomain(host)
        guard !domain.isEmpty else { return nil }
        return Entry(provider: provider, loginURLString: dashboardURL, cookieDomains: [domain])
    }

    static func displayName(for provider: UsageProvider) -> String {
        ProviderDescriptorRegistry.all.first(where: { $0.id == provider })?.metadata.displayName
            ?? provider.rawValue
    }

    /// Lowercases, trims, and strips the leading/trailing dots WebKit and HTTP cookies use.
    static func normalizedDomain(_ raw: String) -> String {
        var value = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while value.hasPrefix(".") {
            value.removeFirst()
        }
        while value.hasSuffix(".") {
            value.removeLast()
        }
        return value
    }

    /// `host` matches when it equals an allowed domain or is a subdomain of one.
    ///
    /// The `"."` prefix check prevents lookalikes such as `notopenai.com` from matching `openai.com`.
    static func matchesDomain(_ host: String, allowedDomains: [String]) -> Bool {
        let candidate = self.normalizedDomain(host)
        guard !candidate.isEmpty else { return false }
        return allowedDomains.contains { raw in
            let domain = self.normalizedDomain(raw)
            guard !domain.isEmpty else { return false }
            return candidate == domain || candidate.hasSuffix(".\(domain)")
        }
    }
}
