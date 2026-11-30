import CodexBarCore
import Foundation
import Observation

/// Validates the Cloudflare Worker base URL that receives Mac usage snapshots.
///
/// Remote hosts must be HTTPS; plain HTTP is accepted only for a loopback development host so a
/// local `wrangler dev` worker can be exercised without a certificate.
enum PWAWorkerURLValidator {
    static func normalizedURL(from rawValue: String) -> URL? {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        // A bare host ("worker.example.workers.dev") is a common paste; assume HTTPS rather than reject.
        // An explicit scheme must be judged as written — prefixing `https://` onto `ftp://…` would
        // otherwise parse as HTTPS to a host named "ftp" and sail through validation.
        guard let candidate = Self.urlCandidate(from: trimmed),
              var components = URLComponents(string: candidate),
              let scheme = components.scheme?.lowercased(),
              let host = components.host,
              !host.isEmpty
        else {
            return nil
        }
        // Credentials, query strings, and fragments have no meaning for a sync base URL and only widen
        // what an accidental paste can carry.
        guard components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil
        else {
            return nil
        }
        switch scheme {
        case "https":
            break
        case "http":
            guard Self.isLoopbackHost(host) else { return nil }
        default:
            return nil
        }
        // Normalize a trailing slash so appending `api/sync` cannot produce a doubled separator.
        if components.path.hasSuffix("/") {
            components.path = String(components.path.dropLast())
        }
        return components.url
    }

    /// Resolves user text into a URL string to parse, or nil when it is not an HTTP origin.
    ///
    /// - `scheme://…` keeps its scheme, so `ftp://` and `file://` reach the scheme check and fail.
    /// - `host:port` / bare `host` gets a default scheme: HTTP for loopback, HTTPS otherwise.
    /// - anything else with a scheme-like prefix (`javascript:`, `mailto:`) is rejected outright,
    ///   because prefixing it would turn the scheme into a hostname.
    private static func urlCandidate(from text: String) -> String? {
        let scheme = Self.defaultScheme(for: text)
        guard let colon = text.firstIndex(of: ":") else { return "\(scheme)://\(text)" }
        let after = text[text.index(after: colon)...]
        if after.hasPrefix("//") { return text }
        let prefix = text[text.startIndex..<colon]
        let prefixIsScheme = prefix.first?.isASCII == true && prefix.first?.isLetter == true
            && prefix.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "+" || $0 == "-" || $0 == ".") }
        guard prefixIsScheme else { return "\(scheme)://\(text)" }
        // `worker.example.com:443` and `localhost:8787` are host:port, not schemes.
        let isHostPort = prefix.contains(".") || prefix.lowercased() == "localhost"
        let isNumericPort = !after.isEmpty && after.allSatisfy(\.isNumber)
        return isHostPort && isNumericPort ? "\(scheme)://\(text)" : nil
    }

    /// Default scheme for a scheme-less paste: loopback hosts serve `wrangler dev` over plain HTTP,
    /// so `localhost:8787` must not be forced to HTTPS; every remote host still defaults to HTTPS.
    private static func defaultScheme(for text: String) -> String {
        let authority = (text.split(separator: "/", maxSplits: 1).first.map(String.init) ?? text).lowercased()
        let host: Substring = if authority.hasPrefix("["), let close = authority.lastIndex(of: "]") {
            // Bracketed IPv6 literal (`[::1]:8787`): the port colon sits outside the brackets.
            authority[authority.startIndex...close]
        } else if let colon = authority.lastIndex(of: ":"),
                  authority.index(after: colon) < authority.endIndex,
                  authority[authority.index(after: colon)...].allSatisfy(\.isNumber)
        {
            authority[..<colon]
        } else {
            authority[...]
        }
        return self.isLoopbackHost(String(host)) ? "http" : "https"
    }

    static func isLoopbackHost(_ host: String) -> Bool {
        let lowered = host.lowercased()
        return lowered == "localhost" || lowered == "127.0.0.1" || lowered == "::1" || lowered == "[::1]"
    }
}

/// Non-secret preference storage. Left non-isolated so `UserDefaults` can satisfy it directly.
protocol PWASyncPreferencesStoring: AnyObject {
    func syncedBool(forKey key: String) -> Bool
    func syncedString(forKey key: String) -> String?
    func setSynced(_ value: Any?, forKey key: String)
}

extension UserDefaults: PWASyncPreferencesStoring {
    func syncedBool(forKey key: String) -> Bool {
        self.bool(forKey: key)
    }

    func syncedString(forKey key: String) -> String? {
        self.string(forKey: key)
    }

    func setSynced(_ value: Any?, forKey key: String) {
        self.set(value, forKey: key)
    }
}

/// Keychain-backed storage for the device sync token. The token never lands in UserDefaults and is
/// never written to logs.
protocol PWADeviceTokenStoring: Sendable {
    func loadToken() throws -> String?
    func storeToken(_ token: String?) throws
}

struct KeychainPWADeviceTokenStore: PWADeviceTokenStoring {
    private let store = KeychainStringStore(
        account: "pwa-device-sync-token",
        promptKind: .pwaSyncToken,
        logCategory: "pwa-sync")

    func loadToken() throws -> String? {
        try self.store.load()
    }

    func storeToken(_ token: String?) throws {
        try self.store.store(token)
    }
}

/// Observable settings surface for the Mac-to-cloud bridge: the enable flag and worker URL live in
/// defaults, the bearer token lives in the injected secret store.
///
/// The stored flags are plain `@Observable` properties; persistence happens in the computed setters
/// because the Observation macro does not support `didSet` observers.
@MainActor
@Observable
final class PWASyncConfig {
    enum DefaultsKey {
        static let enabled = "pwaSyncEnabled"
        static let workerURL = "pwaSyncWorkerURL"
    }

    @ObservationIgnored private let preferences: any PWASyncPreferencesStoring
    @ObservationIgnored private let tokenStore: any PWADeviceTokenStoring
    @ObservationIgnored private let log = CodexBarLog.logger("pwa-sync")

    private var storedEnabled: Bool
    private var storedWorkerURLString: String

    var isEnabled: Bool {
        get { self.storedEnabled }
        set {
            guard newValue != self.storedEnabled else { return }
            self.storedEnabled = newValue
            self.preferences.setSynced(newValue, forKey: DefaultsKey.enabled)
        }
    }

    var workerURLString: String {
        get { self.storedWorkerURLString }
        set {
            guard newValue != self.storedWorkerURLString else { return }
            self.storedWorkerURLString = newValue
            self.preferences.setSynced(newValue, forKey: DefaultsKey.workerURL)
        }
    }

    /// In-memory mirror of the Keychain value; populated by `loadDeviceToken()` only.
    private(set) var deviceToken: String = ""
    /// Set after the first Keychain read so a still-empty token is not re-read on every push.
    @ObservationIgnored private var hasLoadedDeviceToken = false

    init(
        preferences: any PWASyncPreferencesStoring = UserDefaults.standard,
        tokenStore: any PWADeviceTokenStoring = KeychainPWADeviceTokenStore())
    {
        self.preferences = preferences
        self.tokenStore = tokenStore
        self.storedEnabled = preferences.syncedBool(forKey: DefaultsKey.enabled)
        self.storedWorkerURLString = preferences.syncedString(forKey: DefaultsKey.workerURL) ?? ""
    }

    var workerURL: URL? {
        PWAWorkerURLValidator.normalizedURL(from: self.workerURLString)
    }

    /// Nil when the field is empty or valid; a user-facing reason otherwise.
    var workerURLValidationMessage: String? {
        let trimmed = self.workerURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return self.workerURL == nil ? L("pwa_sync_invalid_worker_url") : nil
    }

    /// True when a push can be attempted without further user action.
    var isReadyToSync: Bool {
        self.isEnabled && self.workerURL != nil && !self.deviceToken.isEmpty
    }

    /// Read result of a detached Keychain load; `Sendable` so it can cross actor boundaries.
    private enum TokenLoadResult: Sendable {
        case loaded(String?)
        case failed
    }

    /// Reads the Keychain token off the main actor, then publishes it back here.
    ///
    /// `SecItemCopyMatching` is synchronous and can touch a security-agent round trip (or a user
    /// prompt), so it must not run on `@MainActor` where it would stall the app.
    func loadDeviceToken() async {
        let tokenStore = self.tokenStore
        let result = await Task.detached(priority: .userInitiated) { () -> TokenLoadResult in
            do {
                return try .loaded(tokenStore.loadToken())
            } catch {
                return .failed
            }
        }.value
        self.hasLoadedDeviceToken = true
        switch result {
        case let .loaded(token):
            self.deviceToken = token ?? ""
        case .failed:
            // Never log the token or the underlying item contents; the failure itself is enough.
            self.log.error("Failed to load PWA device token")
            self.deviceToken = ""
        }
    }

    /// Loads the Keychain token only if no read has happened yet, so a push does not block on (or
    /// repeat) a synchronous security-agent call when the user has never saved a token.
    func loadDeviceTokenIfNeeded() async {
        guard !self.hasLoadedDeviceToken else { return }
        await self.loadDeviceToken()
    }

    func saveDeviceToken(_ rawValue: String) {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try self.tokenStore.storeToken(trimmed.isEmpty ? nil : trimmed)
            self.deviceToken = trimmed
            self.hasLoadedDeviceToken = true
        } catch {
            self.log.error("Failed to store PWA device token")
        }
    }
}
