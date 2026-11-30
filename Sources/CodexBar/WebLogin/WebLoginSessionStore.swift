import CodexBarCore
import CryptoKit
import Foundation
import WebKit

/// Credential sources in priority order: API key/OAuth first, then the in-app WebKit
/// session, then browser cookie scraping as the last resort.
enum WebLoginCredentialSource: Int, CaseIterable, Equatable, Sendable {
    case apiKeyOrOAuth
    case inAppSession
    case browserCookies
}

enum WebLoginCredentialPriority {
    static func preferred(apiKeyOrOAuthAvailable: Bool, inAppSessionAvailable: Bool) -> WebLoginCredentialSource {
        if apiKeyOrOAuthAvailable { return .apiKeyOrOAuth }
        if inAppSessionAvailable { return .inAppSession }
        return .browserCookies
    }

    /// Resolves the priority from a provider's live settings, so the login sheet can tell the
    /// user where their saved session sits relative to other credentials.
    ///
    /// A saved header only counts as the in-app session while the provider is set to the
    /// `.manual` cookie source; returning to `.auto` means browser cookies win again.
    @MainActor
    static func resolve(
        for provider: UsageProvider,
        settings: SettingsStore,
        hasOAuthSession: Bool = false) -> WebLoginCredentialSource
    {
        let apiKeyAvailable = !settings[providerConfig: provider, field: .apiKey]
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let savedHeaderAvailable = !settings[providerConfig: provider, field: .cookieHeader]
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let usesManualSource = settings.resolvedCookieSource(provider: provider, fallback: .auto) == .manual
        let sessionAvailable = savedHeaderAvailable && usesManualSource
        return self.preferred(
            apiKeyOrOAuthAvailable: apiKeyAvailable || hasOAuthSession,
            inAppSessionAvailable: sessionAvailable)
    }
}

/// A cookie pulled from CodexBar's own `WKWebsiteDataStore`, decoupled from WebKit so the
/// filtering/formatting rules can be tested without a running web view.
struct WebLoginCookie: Equatable, Sendable {
    let name: String
    let value: String
    let domain: String
    let expiresAt: Date?

    init(name: String, value: String, domain: String, expiresAt: Date? = nil) {
        self.name = name
        self.value = value
        self.domain = domain
        self.expiresAt = expiresAt
    }

    init(httpCookie cookie: HTTPCookie) {
        self.init(
            name: cookie.name,
            value: cookie.value,
            domain: cookie.domain,
            expiresAt: cookie.expiresDate)
    }
}

enum WebLoginCookieHeaderBuilder {
    /// Builds a clean `Cookie` header from the cookies of one provider's web session.
    ///
    /// - Filters to cookies whose domain belongs to the provider (host or subdomain).
    /// - Drops expired cookies and cookies without a name.
    /// - Deduplicates by cookie name, keeping the last value the browser reported.
    static func header(
        from cookies: [WebLoginCookie],
        allowingDomains domains: [String],
        now: Date = Date()) -> String?
    {
        let eligible = cookies.filter { cookie in
            !cookie.name.isEmpty
                && WebLoginProviderCatalog.matchesDomain(cookie.domain, allowedDomains: domains)
                && Self.isFresh(cookie, now: now)
        }
        guard !eligible.isEmpty else { return nil }

        var lastIndexByName: [String: Int] = [:]
        for (index, cookie) in eligible.enumerated() {
            lastIndexByName[cookie.name] = index
        }

        var pairs: [String] = []
        pairs.reserveCapacity(eligible.count)
        for (index, cookie) in eligible.enumerated() where lastIndexByName[cookie.name] == index {
            pairs.append("\(cookie.name)=\(cookie.value)")
        }
        return pairs.isEmpty ? nil : pairs.joined(separator: "; ")
    }

    private static func isFresh(_ cookie: WebLoginCookie, now: Date) -> Bool {
        guard let expiresAt = cookie.expiresAt else { return true }
        return expiresAt > now
    }
}

/// Owns the per-provider persistent `WKWebsiteDataStore` used for in-app sign-in.
///
/// Each provider gets a deterministic store identifier, so a previously captured login
/// survives app relaunches without reading Chrome or Safari cookie databases.
@MainActor
final class WebLoginSessionStore {
    private var cachedStores: [UsageProvider: WKWebsiteDataStore] = [:]

    /// Deterministic SHA-256 derived UUID (v5-shaped) keyed on the provider. Same provider
    /// always maps to the same on-disk WebKit store; distinct providers never share a session.
    static func deterministicIdentifier(for provider: UsageProvider) -> UUID {
        let digest = SHA256.hash(data: Data("codexbar.weblogin.v1|\(provider.rawValue)".utf8))
        var bytes = Array(digest.prefix(16))
        // Shape the digest into a stable, well-formed UUID (version 5 + RFC 4122 variant bits).
        bytes[6] = (bytes[6] & 0x0F) | 0x50
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        let uuidBytes: uuid_t = (
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11],
            bytes[12], bytes[13], bytes[14], bytes[15])
        return UUID(uuid: uuidBytes)
    }

    func dataStore(for provider: UsageProvider) -> WKWebsiteDataStore {
        if let cached = self.cachedStores[provider] {
            return cached
        }
        // macOS 14+ keeps this store on disk, isolated from the default WebKit jar.
        let store = WKWebsiteDataStore(forIdentifier: Self.deterministicIdentifier(for: provider))
        self.cachedStores[provider] = store
        return store
    }

    /// Extracts the provider's cookies and formats them as a `Cookie` header.
    func cookieHeader(for provider: UsageProvider) async -> String? {
        guard let entry = WebLoginProviderCatalog.resolvedEntry(for: provider) else { return nil }
        let cookies = await self.cookies(for: provider)
        return WebLoginCookieHeaderBuilder.header(from: cookies, allowingDomains: entry.cookieDomains)
    }

    func cookies(for provider: UsageProvider) async -> [WebLoginCookie] {
        let store = self.dataStore(for: provider)
        return await withCheckedContinuation { continuation in
            store.httpCookieStore.getAllCookies { cookies in
                continuation.resume(returning: cookies.map(WebLoginCookie.init(httpCookie:)))
            }
        }
    }

    /// Removes the provider's WebKit data (cookies + storage) for its allowed domains.
    func clearSession(for provider: UsageProvider, entry: WebLoginProviderCatalog.Entry) async {
        let store = self.dataStore(for: provider)
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            store.fetchDataRecords(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes()) { records in
                let matching = records.filter { record in
                    WebLoginProviderCatalog.matchesDomain(
                        record.displayName,
                        allowedDomains: entry.cookieDomains)
                }
                guard !matching.isEmpty else {
                    continuation.resume()
                    return
                }
                store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), for: matching) {
                    continuation.resume()
                }
            }
        }
    }
}
