import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import CodexBar
@testable import CodexBarCLI
@testable import CodexBarCore

@MainActor
struct CustomEndpointProviderTests {
    private static func settings(_ overrides: [String: String] = [:]) -> [String: String] {
        var settings = [
            "CUSTOM_ENDPOINT_URL": "https://api.example.com/v1/credits",
            "CUSTOM_ENDPOINT_REMAINING_PATH": "available",
        ]
        settings.merge(overrides) { _, new in new }
        return settings
    }

    // MARK: - Registration

    @Test
    func `CustomEndpoint is an opt in configurable credits provider`() {
        let descriptor = CustomEndpointProviderDescriptor.descriptor
        #expect(descriptor.metadata.displayName == "Custom Endpoint")
        #expect(!descriptor.metadata.defaultEnabled)
        #expect(descriptor.metadata.balanceOnly)
        #expect(!descriptor.metadata.burnDownWidgetSelectable)
        #expect(descriptor.fetchPlan.sourceModes == [.auto, .api])
        #expect(!descriptor.tokenCost.supportsTokenCost)
        #expect(descriptor.history == .unavailable)
        #expect(ProviderSelection(argument: "customendpoint")?.asList == [.customendpoint])
        let config = ProviderConfig(id: .customendpoint, apiKey: "fixture-token")
        #expect(descriptor.credentials?.applyConfig(base: [:], config: config)["CUSTOM_ENDPOINT_API_KEY"]
            == "fixture-token")
    }

    @Test
    func `plain settings reach the plugin without leaking the token`() throws {
        let environment = Self.settings([
            "CUSTOM_ENDPOINT_API_KEY": "fixture-token",
            "CUSTOM_ENDPOINT_LIMIT_PATH": "key_limit",
            "CUSTOM_ENDPOINT_AUTH_HEADER": "X-Api-Token",
        ])
        let values = try #require(CustomEndpointProviderDescriptor.spec.scriptValues(
            ProviderCutoverTestSupport.context(environment: environment)))
        #expect(values.secrets == ["CUSTOM_ENDPOINT_API_KEY": "fixture-token"])
        #expect(values.settings["CUSTOM_ENDPOINT_URL"] == "https://api.example.com/v1/credits")
        #expect(values.settings["CUSTOM_ENDPOINT_REMAINING_PATH"] == "available")
        #expect(values.settings["CUSTOM_ENDPOINT_LIMIT_PATH"] == "key_limit")
        #expect(values.settings["CUSTOM_ENDPOINT_AUTH_HEADER"] == "X-Api-Token")
        #expect(values.settings.keys.allSatisfy { !$0.contains("API_KEY") })
    }

    @Test
    func `a missing token leaves the strategy unavailable`() async throws {
        let descriptor = CustomEndpointProviderDescriptor.descriptor
        let context = ProviderCutoverTestSupport.context(environment: Self.settings())
        let strategy = try #require(await descriptor.fetchPlan.pipeline.resolveStrategies(context).first)
        #expect(strategy.id == "customendpoint.js")
        #expect(await !strategy.isAvailable(context))
    }

    // MARK: - Settings validation

    @Test
    func `URL validation requires a public HTTPS DNS host`() {
        let reader = CustomEndpointSettingsReader.self
        for url in [
            "https://api.example.com/v1/credits",
            "https://billing.example.com:8443/credits?window=month",
            "https://credits.example.co.uk",
            "https://api2.example.com/credits",
            "https://0xzz.example.com/credits",
        ] {
            #expect(reader.url(environment: [reader.urlEnvironmentKey: url]) != nil, "\(url) should be allowed")
        }
        for url in [
            "http://api.example.com/credits",
            "https://localhost/credits",
            "https://127.0.0.1/credits",
            "https://10.0.0.1/credits",
            "https://192.168.1.10/credits",
            // Shorthand, octal, hex, and bare-integer IPv4 forms all resolve to the same address.
            "https://127.1/credits",
            "https://127.0.1/credits",
            "https://0177.0.0.1/credits",
            "https://0x7f.0.0.1/credits",
            "https://0X7F.0.0.1/credits",
            "https://2130706433/credits",
            "https://billing.internal/credits",
            "https://printer.local/credits",
            "https://user:password@api.example.com/credits",
            "https://api.example.com/credits#fragment",
            "https://[::1]/credits",
            "https://nodot/credits",
        ] {
            #expect(reader.url(environment: [reader.urlEnvironmentKey: url]) == nil, "\(url) should be rejected")
        }
    }

    @Test
    func `auth header validation rejects reserved and malformed names`() {
        let reader = CustomEndpointSettingsReader.self
        for header in ["Authorization", "X-Api-Token", "X-Goog-Api-Key"] {
            #expect((try? reader.authHeader(environment: [reader.authHeaderEnvironmentKey: header])) == header)
        }
        for header in [
            "Host", "cookie", "Content-Length", "Upgrade", "UPGRADE", "Connection", "Transfer-Encoding",
            "Bad Header", "X_Header", "a/b", "Proxy-Authorization",
        ] {
            #expect(throws: CustomEndpointSettingsError.invalidAuthHeader) {
                try reader.authHeader(environment: [reader.authHeaderEnvironmentKey: header])
            }
        }
    }

    @Test
    func `auth values with line breaks are rejected before headers are built`() throws {
        let reader = CustomEndpointSettingsReader.self
        for key in ["fixture\r\ntoken", "fixture\ntoken", "fixture\rX-Evil: 1"] {
            #expect(reader.apiKey(environment: [reader.apiKeyEnvironmentKey: key]) == nil, "\(key) should be rejected")
        }
        #expect(reader.apiKey(environment: [reader.apiKeyEnvironmentKey: "fixture-token"]) == "fixture-token")
        for prefix in ["Bearer\r\nX-Evil: 1", "Bearer\nX-Evil: 1", "\r\n"] {
            #expect(throws: CustomEndpointSettingsError.invalidHeaderValue) {
                try reader.authPrefix(
                    environment: [reader.authPrefixEnvironmentKey: prefix],
                    header: "Authorization")
            }
        }
        #expect(try reader.authPrefix(
            environment: [reader.authPrefixEnvironmentKey: "Token "],
            header: "Authorization") == "Token ")
    }

    @Test
    func `auth prefix defaults depend on the chosen header`() throws {
        let reader = CustomEndpointSettingsReader.self
        #expect(try reader.authPrefix(environment: [:], header: "Authorization") == "Bearer ")
        #expect(try reader.authPrefix(environment: [:], header: "X-Api-Token") == "")
        #expect(try reader.authPrefix(
            environment: [reader.authPrefixEnvironmentKey: "Token "],
            header: "Authorization") == "Token ")
        #expect(try reader.authPrefix(environment: [reader.authPrefixEnvironmentKey: ""], header: "Clear") == "")
    }

    @Test
    func `dot paths reject prototype keys and empty segments`() {
        let reader = CustomEndpointSettingsReader.self
        #expect((try? reader.remainingPath(environment: [
            reader.remainingPathEnvironmentKey: "data.credits.remaining",
        ])) == ["data", "credits", "remaining"])
        for path in ["__proto__.polluted", "constructor", "a.prototype.b", "a..b", " trailing "] {
            #expect(throws: CustomEndpointSettingsError.invalidPath) {
                try reader.remainingPath(environment: [reader.remainingPathEnvironmentKey: path])
            }
        }
        #expect(throws: CustomEndpointSettingsError.missingRemainingPath) {
            try reader.remainingPath(environment: [:])
        }
    }

    @Test
    func `config validation reports an invalid endpoint URL`() {
        let descriptor = CustomEndpointProviderDescriptor.descriptor
        let invalid = ProviderConfig(
            id: .customendpoint,
            apiKey: "fixture-token",
            enterpriseHost: "http://api.example.com/credits")
        #expect(descriptor.credentials?.validateConfig(invalid).contains {
            $0.code == "invalid_custom_endpoint_url"
        } == true)
        let valid = ProviderConfig(
            id: .customendpoint,
            apiKey: "fixture-token",
            enterpriseHost: "https://api.example.com/credits")
        #expect(descriptor.credentials?.validateConfig(valid).isEmpty == true)
    }

    // MARK: - Successful responses

    @Test(arguments: BundledPluginTestSupport.engines)
    func `flat remaining path reports a balance without a quota`(engine: ProviderPluginEngineKind) async throws {
        let usage = try await Self.fetch(engine, body: #"{"available":41.3,"balance":42.5}"#)
        #expect(usage.primary == nil)
        #expect(usage.detailRow(label: "Remaining")?.value == "$41.30")
        #expect(usage.detailRow(label: "Limit") == nil)
        #expect(usage.dataConfidence == .exact)
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `nested dot paths produce a limit meter`(engine: ProviderPluginEngineKind) async throws {
        let usage = try await Self.fetch(
            engine,
            settings: [
                "CUSTOM_ENDPOINT_REMAINING_PATH": "data.credits.remaining",
                "CUSTOM_ENDPOINT_LIMIT_PATH": "data.credits.total",
            ],
            body: #"{"data":{"credits":{"remaining":6.82,"total":10}}}"#)
        #expect(abs((usage.primary?.usedPercent ?? -1) - 31.8) < 0.00001)
        #expect(usage.primary?.resetDescription == "$6.82 / $10.00")
        #expect(usage.primary?.resetsAt == nil)
        #expect(usage.detailRow(label: "Limit")?.value == "$10.00")
        #expect(usage.detailRow(label: "Remaining")?.value == "$6.82")
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `an OpenAI style usage shape maps through data paths`(engine: ProviderPluginEngineKind) async throws {
        let usage = try await Self.fetch(
            engine,
            settings: [
                "CUSTOM_ENDPOINT_REMAINING_PATH": "data.total_available",
                "CUSTOM_ENDPOINT_LIMIT_PATH": "data.total_granted",
            ],
            body: #"{"data":{"total_granted":20,"total_used":5.25,"total_available":14.75}}"#)
        #expect(abs((usage.primary?.usedPercent ?? -1) - 26.25) < 0.00001)
        #expect(usage.detailRow(label: "Remaining")?.value == "$14.75")
        #expect(usage.detailRow(label: "Limit")?.value == "$20.00")
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `ISO and unix reset dates surface on the meter`(engine: ProviderPluginEngineKind) async throws {
        let iso = try await Self.fetch(
            engine,
            settings: Self.resetSettings,
            body: #"{"remaining":5,"total":10,"reset_at":"2026-12-01T00:00:00Z"}"#)
        #expect(iso.primary?.resetsAt == Date(timeIntervalSince1970: 1_796_083_200))
        // The row is rendered in the local zone, so derive the expected label instead of hardcoding a day.
        let expectedResetLabel = iso.primary.map { snapshot in
            let calendar = Calendar.current
            let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
            let parts = calendar.dateComponents([.month, .day], from: snapshot.resetsAt ?? Date())
            return "\(months[(parts.month ?? 1) - 1]) \(parts.day ?? 1)"
        }
        #expect(iso.detailRow(label: "Resets")?.value == expectedResetLabel)
        let unix = try await Self.fetch(
            engine,
            settings: Self.resetSettings,
            body: #"{"remaining":5,"total":10,"reset_at":1796083200}"#)
        #expect(unix.primary?.resetsAt == Date(timeIntervalSince1970: 1_796_083_200))
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `unparseable reset values are omitted instead of fabricated`(engine: ProviderPluginEngineKind) async throws {
        for reset in [#""not-a-date""#, "null", "{}"] {
            let usage = try await Self.fetch(
                engine,
                settings: Self.resetSettings,
                body: #"{"remaining":5,"total":10,"reset_at":\#(reset)}"#)
            #expect(usage.primary?.resetsAt == nil, "reset \(reset)")
            #expect(usage.detailRow(label: "Resets") == nil, "reset \(reset)")
        }
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `a zero or negative limit leaves the balance alone`(engine: ProviderPluginEngineKind) async throws {
        for limit in ["0", "-5"] {
            let usage = try await Self.fetch(
                engine,
                settings: Self.limitSettings,
                body: #"{"remaining":5,"total":\#(limit)}"#)
            #expect(usage.primary == nil, "limit \(limit)")
            #expect(usage.detailRow(label: "Remaining")?.value == "$5.00")
            #expect(usage.detailRow(label: "Limit") == nil)
        }
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `a custom header receives the bare token by default`(engine: ProviderPluginEngineKind) async throws {
        let calls = RequestCount()
        let runtime = try Self.runtime(
            engine,
            settings: [
                "CUSTOM_ENDPOINT_AUTH_HEADER": "X-Api-Token",
                "CUSTOM_ENDPOINT_URL": "https://billing.example.com/credits",
            ],
            transport: ProviderHTTPTransportHandler { request in
                await calls.increment()
                #expect(request.url?.absoluteString == "https://billing.example.com/credits")
                #expect(request.value(forHTTPHeaderField: "X-Api-Token") == "fixture-token")
                #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
                #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
                return try Self.response(for: request, body: #"{"available":1}"#)
            })
        _ = try await runtime.fetchUsage(
            settings: Self.settings(["CUSTOM_ENDPOINT_AUTH_HEADER": "X-Api-Token"]),
            secrets: ["CUSTOM_ENDPOINT_API_KEY": "fixture-token"],
            now: Date(timeIntervalSince1970: 1_793_836_800))
        #expect(await calls.value == 1)
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `an explicit prefix is honored on a custom header`(engine: ProviderPluginEngineKind) async throws {
        let runtime = try Self.runtime(
            engine,
            settings: ["CUSTOM_ENDPOINT_AUTH_PREFIX": "Token "],
            transport: ProviderHTTPTransportHandler { request in
                #expect(request.value(forHTTPHeaderField: "Authorization") == "Token fixture-token")
                return try Self.response(for: request, body: #"{"available":1}"#)
            })
        _ = try await runtime.fetchUsage(
            settings: Self.settings(["CUSTOM_ENDPOINT_AUTH_PREFIX": "Token "]),
            secrets: ["CUSTOM_ENDPOINT_API_KEY": "fixture-token"],
            now: Date(timeIntervalSince1970: 1_793_836_800))
    }

    // MARK: - HTTP failures

    @Test(arguments: BundledPluginTestSupport.engines)
    func `HTTP failures are classified without exposing server messages`(
        engine: ProviderPluginEngineKind) async
    {
        for status in [401, 403, 429, 500, 503, 404] {
            let kind: ProviderFetchClassifiedError.Kind = switch status {
            case 401, 403: .authenticationExpired
            case 429: .rateLimited
            case 500, 503: .providerUnavailable
            default: .apiFailure
            }
            await #expect {
                try await Self.fetch(engine, body: "private-response-marker", status: status)
            } throws: { error in
                (error as? ProviderFetchClassifiedError)?.kind == kind &&
                    !error.localizedDescription.contains("private-response-marker")
            }
        }
    }

    // MARK: - Malformed responses

    @Test(arguments: BundledPluginTestSupport.engines)
    func `missing and malformed remaining values fail closed without leaking the body`(
        engine: ProviderPluginEngineKind) async
    {
        for body in [
            "not-json",
            "[]",
            #""text""#,
            "null",
            #"{"other":1,"marker":"private-response-marker"}"#,
            #"{"available":null,"marker":"private-response-marker"}"#,
            #"{"available":"41.3","marker":"private-response-marker"}"#,
            #"{"available":-1,"marker":"private-response-marker"}"#,
            #"{"available":1e309,"marker":"private-response-marker"}"#,
        ] {
            await #expect {
                try await Self.fetch(engine, body: body)
            } throws: { error in
                (error as? ProviderFetchClassifiedError)?.kind == .parseFailure &&
                    !error.localizedDescription.contains("private-response-marker")
            }
        }
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `prototype key paths fail closed`(engine: ProviderPluginEngineKind) async {
        for path in ["__proto__.polluted", "constructor", "a.prototype.b"] {
            await #expect {
                try await Self.fetch(
                    engine,
                    settings: ["CUSTOM_ENDPOINT_REMAINING_PATH": path],
                    body: #"{"available":1}"#)
            } throws: { error in
                (error as? ProviderFetchClassifiedError)?.kind == .missingCredential
            }
        }
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `IP literal URLs and reserved auth headers fail closed`(engine: ProviderPluginEngineKind) async {
        let cases: [(String, String)] = [
            ("CUSTOM_ENDPOINT_URL", "https://127.1/"),
            ("CUSTOM_ENDPOINT_URL", "https://0177.0.0.1/"),
            ("CUSTOM_ENDPOINT_URL", "https://0x7f.0.0.1/"),
            ("CUSTOM_ENDPOINT_AUTH_HEADER", "Upgrade"),
            ("CUSTOM_ENDPOINT_AUTH_PREFIX", "Bearer\r\nX-Evil: 1"),
        ]
        for (key, value) in cases {
            await #expect {
                try await Self.fetch(engine, settings: [key: value], body: #"{"available":1}"#)
            } throws: { error in
                (error as? ProviderFetchClassifiedError)?.kind == .missingCredential
            }
        }
    }

    // MARK: - Fixtures

    private static let limitSettings = [
        "CUSTOM_ENDPOINT_REMAINING_PATH": "remaining",
        "CUSTOM_ENDPOINT_LIMIT_PATH": "total",
    ]

    private static let resetSettings = limitSettings + [
        "CUSTOM_ENDPOINT_RESET_AT_PATH": "reset_at",
    ]

    private static func runtime(
        _ engine: ProviderPluginEngineKind,
        settings: [String: String],
        transport: any ProviderHTTPTransport) throws -> ProviderPluginRuntime
    {
        let runtime = try BundledPluginTestSupport.runtime("customendpoint", engine: engine, transport: transport)
        #expect(runtime.manifest.endpoints == [.setting(key: "CUSTOM_ENDPOINT_URL", policy: .https)])
        #expect(runtime.manifest.capabilities == [.httpStatus])
        return runtime
    }

    private static func response(for request: URLRequest, body: String, status: Int = 200) throws -> (
        Data, HTTPURLResponse)
    {
        let url = try #require(request.url)
        let response = try #require(HTTPURLResponse(
            url: url,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]))
        return (Data(body.utf8), response)
    }

    private static func fetch(
        _ engine: ProviderPluginEngineKind,
        settings: [String: String]? = nil,
        body: String,
        status: Int = 200) async throws -> UsageSnapshot
    {
        let effectiveSettings = settings ?? Self.settings()
        let runtime = try Self.runtime(
            engine,
            settings: effectiveSettings,
            transport: ProviderHTTPTransportHandler { request in
                #expect(request.url?.absoluteString == effectiveSettings["CUSTOM_ENDPOINT_URL"])
                #expect(request.httpMethod == "GET")
                #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token")
                return try Self.response(for: request, body: body, status: status)
            })
        return try await runtime.fetchUsage(
            settings: effectiveSettings,
            secrets: ["CUSTOM_ENDPOINT_API_KEY": "fixture-token"],
            now: Date(timeIntervalSince1970: 1_793_836_800))
    }

    private actor RequestCount {
        var value = 0
        func increment() { self.value += 1 }
    }
}
