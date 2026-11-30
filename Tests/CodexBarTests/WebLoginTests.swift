import CodexBarCore
import Foundation
import Testing
@testable import CodexBar

@MainActor
@Suite("WebLogin")
struct WebLoginTests {
    // MARK: - Deterministic data store identifiers

    @Test
    func `data store identifier is stable per provider`() {
        let first = WebLoginSessionStore.deterministicIdentifier(for: .codex)
        let second = WebLoginSessionStore.deterministicIdentifier(for: .codex)
        #expect(first == second)
    }

    @Test
    func `data store identifier is distinct between providers`() {
        let identifiers = UsageProvider.allCases.map(WebLoginSessionStore.deterministicIdentifier(for:))
        #expect(Set(identifiers).count == identifiers.count)
    }

    @Test
    func `data store identifier carries the UUID v5 version and RFC 4122 variant bits`() {
        let identifier = WebLoginSessionStore.deterministicIdentifier(for: .claude)
        let bytes = withUnsafeBytes(of: identifier.uuid) { Array($0) }
        #expect(bytes[6] & 0xF0 == 0x50)
        #expect(bytes[8] & 0xC0 == 0x80)
    }

    // MARK: - Header formatting

    @Test
    func `header filters unrelated domains`() {
        let cookies = [
            WebLoginCookie(name: "__Secure-session", value: "abc", domain: "chatgpt.com"),
            WebLoginCookie(name: "tracking", value: "no", domain: "doubleclick.net"),
            WebLoginCookie(name: "sub", value: "yes", domain: ".auth.chatgpt.com"),
        ]
        let header = WebLoginCookieHeaderBuilder.header(
            from: cookies,
            allowingDomains: ["chatgpt.com", "openai.com"])
        #expect(header == "__Secure-session=abc; sub=yes")
    }

    @Test
    func `header drops expired cookies`() {
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        let cookies = [
            WebLoginCookie(name: "fresh", value: "1", domain: "claude.ai", expiresAt: now.addingTimeInterval(60)),
            WebLoginCookie(name: "stale", value: "2", domain: "claude.ai", expiresAt: now.addingTimeInterval(-60)),
            WebLoginCookie(name: "session", value: "3", domain: "claude.ai", expiresAt: nil),
        ]
        let header = WebLoginCookieHeaderBuilder.header(
            from: cookies,
            allowingDomains: ["claude.ai"],
            now: now)
        #expect(header == "fresh=1; session=3")
    }

    @Test
    func `header deduplicates by cookie name keeping the latest value`() {
        let cookies = [
            WebLoginCookie(name: "session", value: "old", domain: "cursor.com"),
            WebLoginCookie(name: "session", value: "new", domain: ".cursor.com"),
            WebLoginCookie(name: "other", value: "x", domain: "cursor.com"),
        ]
        let header = WebLoginCookieHeaderBuilder.header(from: cookies, allowingDomains: ["cursor.com"])
        #expect(header == "session=new; other=x")
    }

    @Test
    func `header is nil when no cookie matches`() {
        let cookies = [WebLoginCookie(name: "session", value: "x", domain: "example.org")]
        #expect(WebLoginCookieHeaderBuilder.header(from: cookies, allowingDomains: ["chatgpt.com"]) == nil)
        #expect(WebLoginCookieHeaderBuilder.header(from: [], allowingDomains: ["chatgpt.com"]) == nil)
    }

    @Test
    func `domain matching rejects lookalike hosts`() {
        #expect(WebLoginProviderCatalog.matchesDomain("chatgpt.com", allowedDomains: ["chatgpt.com"]))
        #expect(WebLoginProviderCatalog.matchesDomain("api.chatgpt.com", allowedDomains: ["chatgpt.com"]))
        #expect(!WebLoginProviderCatalog.matchesDomain("notchatgpt.com", allowedDomains: ["chatgpt.com"]))
        #expect(!WebLoginProviderCatalog.matchesDomain("chatgpt.com.evil.net", allowedDomains: ["chatgpt.com"]))
        #expect(!WebLoginProviderCatalog.matchesDomain("", allowedDomains: ["chatgpt.com"]))
    }

    // MARK: - Catalog resolution

    @Test
    func `catalog resolves curated logins`() throws {
        let codex = try #require(WebLoginProviderCatalog.resolvedEntry(for: .codex))
        #expect(codex.loginURL?.host == "chatgpt.com")
        #expect(codex.cookieDomains.contains("chatgpt.com"))

        let claude = try #require(WebLoginProviderCatalog.resolvedEntry(for: .claude))
        #expect(claude.loginURL?.host == "claude.ai")
        #expect(claude.cookieDomains.contains("claude.ai"))

        let cursor = try #require(WebLoginProviderCatalog.resolvedEntry(for: .cursor))
        #expect(cursor.loginURL?.host == "cursor.com")

        let openAI = try #require(WebLoginProviderCatalog.resolvedEntry(for: .openai))
        #expect(openAI.loginURL?.host == "platform.openai.com")
    }

    @Test
    func `catalog falls back to the provider dashboard URL`() throws {
        // A provider without a curated entry still gets a login URL derived from its dashboard.
        let entry = try #require(WebLoginProviderCatalog.resolvedEntry(for: .ollama))
        #expect(entry.loginURL?.host == "ollama.com")
        #expect(entry.cookieDomains == ["ollama.com"])
    }

    // MARK: - Credential priority

    @Test
    func `credential priority prefers API key then in-app session then browser`() {
        #expect(WebLoginCredentialSource.allCases == [.apiKeyOrOAuth, .inAppSession, .browserCookies])
        #expect(WebLoginCredentialPriority.preferred(apiKeyOrOAuthAvailable: true, inAppSessionAvailable: true)
            == .apiKeyOrOAuth)
        #expect(WebLoginCredentialPriority.preferred(apiKeyOrOAuthAvailable: false, inAppSessionAvailable: true)
            == .inAppSession)
        #expect(WebLoginCredentialPriority.preferred(apiKeyOrOAuthAvailable: false, inAppSessionAvailable: false)
            == .browserCookies)
    }

    @Test
    func `applying an in-app session writes the manual slot and switches source`() {
        let settings = testSettingsStore(suiteName: "WebLoginTests-apply", userDefaults: InMemoryUserDefaults())
        #expect(settings.codexCookieSource != .manual)

        let applied = WebLoginSessionApplier.apply(
            cookieHeader: "  __Secure-session=abc; token=def  ",
            provider: .codex,
            settings: settings)
        #expect(applied)
        #expect(settings.codexCookieHeader == "__Secure-session=abc; token=def")
        #expect(settings.codexCookieSource == .manual)

        // The saved in-app session resolves as the active source ahead of browser scraping.
        #expect(WebLoginCredentialPriority.resolve(for: .codex, settings: settings) == .inAppSession)
    }

    @Test
    func `an OAuth session outranks the in-app session`() {
        let settings = testSettingsStore(suiteName: "WebLoginTests-oauth", userDefaults: InMemoryUserDefaults())
        _ = WebLoginSessionApplier.apply(cookieHeader: "session=abc", provider: .codex, settings: settings)

        #expect(WebLoginCredentialPriority.resolve(
            for: .codex,
            settings: settings,
            hasOAuthSession: true) == .apiKeyOrOAuth)
        #expect(WebLoginCredentialPriority.resolve(
            for: .codex,
            settings: settings,
            hasOAuthSession: false) == .inAppSession)
    }

    @Test
    func `a leftover manual header is ignored once the source returns to auto`() {
        let settings = testSettingsStore(suiteName: "WebLoginTests-auto", userDefaults: InMemoryUserDefaults())
        _ = WebLoginSessionApplier.apply(cookieHeader: "session=abc", provider: .cursor, settings: settings)
        #expect(WebLoginCredentialPriority.resolve(for: .cursor, settings: settings) == .inAppSession)

        settings.setCookieSource(.auto, provider: .cursor)
        #expect(settings.cursorCookieHeader == "session=abc")
        #expect(WebLoginCredentialPriority.resolve(for: .cursor, settings: settings) == .browserCookies)
    }

    @Test
    func `applying an invalid session is rejected`() {
        let settings = testSettingsStore(suiteName: "WebLoginTests-invalid", userDefaults: InMemoryUserDefaults())
        #expect(!WebLoginSessionApplier.apply(cookieHeader: "   ", provider: .claude, settings: settings))
        #expect(settings.claudeCookieHeader.isEmpty)
    }

    @Test
    func `clearing an in-app session removes the header and restores auto source`() {
        let settings = testSettingsStore(suiteName: "WebLoginTests-clear", userDefaults: InMemoryUserDefaults())
        _ = WebLoginSessionApplier.apply(cookieHeader: "session=abc", provider: .cursor, settings: settings)
        #expect(settings.cursorCookieSource == .manual)

        WebLoginSessionApplier.clear(provider: .cursor, settings: settings)
        #expect(settings.cursorCookieHeader.isEmpty)
        #expect(settings.cursorCookieSource == .auto)
    }
}
