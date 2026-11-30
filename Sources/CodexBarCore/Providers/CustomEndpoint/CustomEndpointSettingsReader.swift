import Foundation

public enum CustomEndpointSettingsError: LocalizedError, Equatable, Sendable {
    case missingURL
    case invalidURL
    case invalidAuthHeader
    case missingRemainingPath
    case invalidPath

    public var errorDescription: String? {
        switch self {
        case .missingURL:
            "Custom Endpoint needs an HTTPS URL in Settings."
        case .invalidURL:
            "Custom Endpoint requires a public HTTPS URL without credentials, IP literals, localhost, " +
                ".local, or .internal hosts."
        case .invalidAuthHeader:
            "Custom Endpoint auth header must use only letters, digits, or hyphens and may not be a reserved header."
        case .missingRemainingPath:
            "Custom Endpoint needs a remaining-balance path such as available or data.credits.remaining."
        case .invalidPath:
            "Custom Endpoint paths must be dot-separated JSON keys and may not traverse prototype keys."
        }
    }
}

/// Validates the user-supplied endpoint configuration before any request leaves the process.
public enum CustomEndpointSettingsReader {
    public static let apiKeyEnvironmentKey = "CUSTOM_ENDPOINT_API_KEY"
    public static let urlEnvironmentKey = "CUSTOM_ENDPOINT_URL"
    public static let nameEnvironmentKey = "CUSTOM_ENDPOINT_NAME"
    public static let authHeaderEnvironmentKey = "CUSTOM_ENDPOINT_AUTH_HEADER"
    public static let authPrefixEnvironmentKey = "CUSTOM_ENDPOINT_AUTH_PREFIX"
    public static let remainingPathEnvironmentKey = "CUSTOM_ENDPOINT_REMAINING_PATH"
    public static let limitPathEnvironmentKey = "CUSTOM_ENDPOINT_LIMIT_PATH"
    public static let resetPathEnvironmentKey = "CUSTOM_ENDPOINT_RESET_AT_PATH"

    public static let defaultDisplayName = "Custom Endpoint"
    public static let defaultAuthHeader = "Authorization"
    public static let defaultAuthPrefix = "Bearer "

    private static let reservedHeaders: Set<String> = [
        "host", "cookie", "content-length", "connection", "transfer-encoding",
    ]
    private static let blockedPathKeys: Set<String> = ["__proto__", "constructor", "prototype"]

    public static func displayName(environment: [String: String]) -> String {
        SettingsValue.cleaned(environment[self.nameEnvironmentKey]) ?? self.defaultDisplayName
    }

    public static func apiKey(environment: [String: String]) -> String? {
        SettingsValue.cleaned(environment[self.apiKeyEnvironmentKey])
    }

    /// A public HTTPS URL with a DNS hostname, no credentials, and no fragment.
    public static func url(environment: [String: String]) -> URL? {
        try? self.validatedURL(environment: environment)
    }

    public static func validatedURL(environment: [String: String]) throws -> URL {
        guard let raw = SettingsValue.cleaned(environment[self.urlEnvironmentKey]) else {
            throw CustomEndpointSettingsError.missingURL
        }
        guard let url = URL(string: raw), url.fragment == nil, url.user == nil, url.password == nil else {
            throw CustomEndpointSettingsError.invalidURL
        }
        guard (try? ProviderPluginOrigin.normalizedOrigin(of: url, policy: .https)) != nil,
              let host = url.host?.lowercased(),
              self.isPublicDNSHost(host)
        else {
            throw CustomEndpointSettingsError.invalidURL
        }
        return url
    }

    public static func authHeader(environment: [String: String]) throws -> String {
        let header = SettingsValue.cleaned(environment[self.authHeaderEnvironmentKey]) ?? self.defaultAuthHeader
        guard (1...64).contains(header.utf8.count),
              header.utf8.allSatisfy({ byte in
                  (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) || byte == 45
              }),
              !self.reservedHeaders.contains(header.lowercased()),
              !header.lowercased().hasPrefix("proxy-")
        else {
            throw CustomEndpointSettingsError.invalidAuthHeader
        }
        return header
    }

    /// Unset defaults to `Bearer ` on `Authorization` and to a bare token on any custom header.
    public static func authPrefix(environment: [String: String], header: String) -> String {
        if let explicit = environment[self.authPrefixEnvironmentKey] {
            return explicit
        }
        return header.caseInsensitiveCompare(self.defaultAuthHeader) == .orderedSame ? self.defaultAuthPrefix : ""
    }

    public static func segmentedPath(environment: [String: String], key: String, required: Bool) throws -> [String]? {
        guard let raw = SettingsValue.cleaned(environment[key]) else {
            if required { throw CustomEndpointSettingsError.missingRemainingPath }
            return nil
        }
        let parts = raw.split(separator: ".", omittingEmptySubsequences: false).map {
            $0.trimmingCharacters(in: .whitespaces)
        }
        guard !parts.isEmpty,
              parts.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 64 }),
              parts.allSatisfy({ !self.blockedPathKeys.contains($0) })
        else {
            throw CustomEndpointSettingsError.invalidPath
        }
        return parts
    }

    public static func remainingPath(environment: [String: String]) throws -> [String] {
        guard let path = try self.segmentedPath(
            environment: environment,
            key: self.remainingPathEnvironmentKey,
            required: true)
        else {
            throw CustomEndpointSettingsError.missingRemainingPath
        }
        return path
    }

    private static func isPublicDNSHost(_ host: String) -> Bool {
        let normalized = host.hasSuffix(".") ? String(host.dropLast()) : host
        guard !normalized.isEmpty, normalized.contains(".") else { return false }
        if normalized == "localhost" || normalized.hasSuffix(".localhost") ||
            normalized.hasSuffix(".local") || normalized.hasSuffix(".internal")
        {
            return false
        }
        let labels = normalized.split(separator: ".", omittingEmptySubsequences: false)
        // Every label numeric means an IPv4 literal (or IPv4-like trick); reject it rather than resolve it.
        if labels.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) }) {
            return false
        }
        return labels.allSatisfy { label in
            !label.isEmpty && label.utf8.count <= 63 && label.first != "-" && label.last != "-" &&
                label.utf8.allSatisfy { byte in
                    (48...57).contains(byte) || (97...122).contains(byte) || byte == 45
                }
        }
    }
}
