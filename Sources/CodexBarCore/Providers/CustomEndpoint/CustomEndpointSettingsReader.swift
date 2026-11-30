import Foundation

public enum CustomEndpointSettingsError: LocalizedError, Equatable, Sendable {
    case missingURL
    case invalidURL
    case invalidAuthHeader
    case invalidHeaderValue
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
        case .invalidHeaderValue:
            "Custom Endpoint auth values may not contain line breaks."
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
        "host", "cookie", "content-length", "connection", "transfer-encoding", "upgrade",
    ]
    private static let blockedPathKeys: Set<String> = ["__proto__", "constructor", "prototype"]

    public static func displayName(environment: [String: String]) -> String {
        SettingsValue.cleaned(environment[self.nameEnvironmentKey]) ?? self.defaultDisplayName
    }

    public static func apiKey(environment: [String: String]) -> String? {
        guard let key = SettingsValue.cleaned(environment[self.apiKeyEnvironmentKey]) else { return nil }
        return self.containsLineBreak(key) ? nil : key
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
    /// Line breaks are rejected so a caller can never split the auth value into extra headers.
    public static func authPrefix(environment: [String: String], header: String) throws -> String {
        let prefix = if let explicit = environment[self.authPrefixEnvironmentKey] {
            explicit
        } else {
            header.caseInsensitiveCompare(self.defaultAuthHeader) == .orderedSame ? self.defaultAuthPrefix : ""
        }
        guard !self.containsLineBreak(prefix) else {
            throw CustomEndpointSettingsError.invalidHeaderValue
        }
        return prefix
    }

    /// Rejects CR/LF before any user-supplied value is composed into a header.
    public static func containsLineBreak(_ value: String) -> Bool {
        value.unicodeScalars.contains { $0 == "\r" || $0 == "\n" }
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
        guard !normalized.isEmpty else { return false }
        // A single numeric label is a bare IPv4 integer (`2130706433`), which resolves like any dotted literal.
        if Self.isNumericLabel(normalized) { return false }
        guard normalized.contains(".") else { return false }
        if normalized == "localhost" || normalized.hasSuffix(".localhost") ||
            normalized.hasSuffix(".local") || normalized.hasSuffix(".internal")
        {
            return false
        }
        let labels = normalized.split(separator: ".", omittingEmptySubsequences: false)
        // Numeric hosts may be shorthand IPv4 (`127.1`), octal (`0177.0.0.1`), hex (`0x7f.0.0.1`), or a bare
        // integer (`2130706433`). Every one of those resolves to an address, so reject any host whose labels are
        // all numeric rather than trying to enumerate the forms.
        if labels.allSatisfy({ !$0.isEmpty && Self.isNumericLabel(String($0)) }) {
            return false
        }
        return labels.allSatisfy { label in
            !label.isEmpty && label.utf8.count <= 63 && label.first != "-" && label.last != "-" &&
                label.utf8.allSatisfy { byte in
                    (48...57).contains(byte) || (97...122).contains(byte) || byte == 45
                }
        }
    }

    /// True for a decimal, octal (`0…`), or hex (`0x…`) label, matching the numeric forms resolvers accept.
    private static func isNumericLabel(_ label: String) -> Bool {
        if label.hasPrefix("0x") || label.hasPrefix("0X") {
            let digits = label.dropFirst(2)
            return !digits.isEmpty && digits.utf8.allSatisfy(Self.isHexDigit)
        }
        return !label.isEmpty && label.utf8.allSatisfy { (48...57).contains($0) }
    }

    private static func isHexDigit(_ byte: UInt8) -> Bool {
        (48...57).contains(byte) || (65...70).contains(byte) || (97...102).contains(byte)
    }
}
