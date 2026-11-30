import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import CodexBar
@testable import CodexBarCLI
@testable import CodexBarCore

@MainActor
struct RefuselessProviderTests {
    private static let credits = """
    {"object":"credits","balance":42.5,"reserved":1.2,"available":41.3,"key_limit":null,\
    "key_spent":3.184211,"key_spent_since":null,"unit":"usd","updated_at":1793836800}
    """

    // MARK: - Registration

    @Test
    func `Refuseless is an opt in credits provider using the shared API key field`() throws {
        let descriptor = RefuselessProviderDescriptor.descriptor
        #expect(descriptor.metadata.displayName == "Refuseless")
        #expect(!descriptor.metadata.defaultEnabled)
        #expect(descriptor.metadata.balanceOnly)
        #expect(!descriptor.metadata.burnDownWidgetSelectable)
        #expect(descriptor.fetchPlan.sourceModes == [.auto, .api])
        #expect(!descriptor.tokenCost.supportsTokenCost)
        #expect(descriptor.history == .unavailable)
        #expect(ProviderSelection(argument: "refuseless")?.asList == [.refuseless])
        let config = ProviderConfig(id: .refuseless, apiKey: "refuseless_fixture")
        #expect(descriptor.credentials?.applyConfig(base: [:], config: config)["REFUSELESS_API_KEY"]
            == "refuseless_fixture")
        let values = try #require(RefuselessProviderDescriptor.spec.scriptValues(
            ProviderCutoverTestSupport.context(environment: ["REFUSELESS_API_KEY": "refuseless_fixture"])))
        #expect(values.secrets["REFUSELESS_API_KEY"] == "refuseless_fixture")
        let encoded = try #require(values.settings["MESSAGES"]?.data(using: .utf8))
        let messages = try JSONDecoder().decode([String: String].self, from: encoded)
        #expect(Set(messages.keys) == Set(RefuselessProviderDescriptor.diagnosticMessages))
        for message in RefuselessProviderDescriptor.diagnosticMessages {
            #expect(messages[message] == UsageFormatter.localized(message))
            #expect(L(message, language: "it") != message)
        }
        let fixture = try ProviderSettingsDescriptorTests().makeSettingsFixture(suite: "RefuselessProviderTests")
        let implementation = try #require(ProviderCatalog.implementation(for: .refuseless))
        #expect(!implementation.isAvailable(context: .init(
            provider: .refuseless, settings: fixture.settings, environment: [:])))
        let fields = implementation.settingsFields(context: fixture.settingsContext(provider: .refuseless))
        #expect(fields.map(\.id) == ["refuseless-api-key"])
        #expect(fields.map(\.kind) == [.secure])
        fields[0].binding.wrappedValue = "refuseless_fixture"
        #expect(fixture.settings.providerConfig(for: .refuseless)?.apiKey == "refuseless_fixture")
        #expect(implementation.isAvailable(context: .init(
            provider: .refuseless, settings: fixture.settings, environment: [:])))
    }

    @Test
    func `a missing API key leaves the strategy unavailable`() async throws {
        let descriptor = RefuselessProviderDescriptor.descriptor
        let context = ProviderCutoverTestSupport.context(environment: [:])
        let strategies = await descriptor.fetchPlan.pipeline.resolveStrategies(context)
        let strategy = try #require(strategies.first)
        #expect(strategy.id == "refuseless.js")
        #expect(await !strategy.isAvailable(context))
    }

    // MARK: - Successful responses

    @Test(arguments: BundledPluginTestSupport.engines)
    func `available credits show the wallet balance without inventing a quota`(
        engine: ProviderPluginEngineKind) async throws
    {
        let usage = try await Self.fetch(engine, body: Self.credits)
        #expect(usage.detailRow(label: "Balance")?.value == "$41.30")
        #expect(usage.detailRow(label: "Total")?.value == "$42.50")
        #expect(usage.detailRow(label: "Reserved")?.value == "$1.20")
        #expect(usage.primary == nil)
        #expect(usage.secondary == nil)
        #expect(usage.providerCost == nil)
        #expect(usage.identity == nil)
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `a key limit adds spend headroom to the primary meter`(engine: ProviderPluginEngineKind) async throws {
        let limited = Self.credits
            .replacingOccurrences(of: "\"key_limit\":null", with: "\"key_limit\":10.0")
        let usage = try await Self.fetch(engine, body: limited)
        // available ($41.30) exceeds the key's headroom ($10.00 - $3.184211), so the key cap binds.
        #expect(abs((usage.primary?.usedPercent ?? -1) - 31.84211) < 0.00001)
        #expect(usage.primary?.resetDescription == "$3.18 / $10.00")
        #expect(usage.primary?.resetsAt == nil)
        #expect(usage.detailRow(label: "Remaining")?.value == "$6.82")
        #expect(usage.detailRow(label: "Limit")?.value == "$10.00")
        #expect(usage.detailRow(label: "Total usage")?.value == "$3.18")
        #expect(usage.detailRow(label: "Balance")?.value == "$41.30")
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `an exhausted key caps the meter without hiding the wallet balance`(
        engine: ProviderPluginEngineKind) async throws
    {
        var body = Self.credits
            .replacingOccurrences(of: "\"key_limit\":null", with: "\"key_limit\":2.0")
            .replacingOccurrences(of: "\"key_spent\":3.184211", with: "\"key_spent\":5.0")
        body = body.replacingOccurrences(of: "\"balance\":42.5", with: "\"balance\":41.3")
        let usage = try await Self.fetch(engine, body: body)
        #expect(usage.primary?.usedPercent == 100)
        #expect(usage.primary?.resetDescription == "$2.00 / $2.00")
        #expect(usage.detailRow(label: "Remaining")?.value == "$0.00")
        #expect(usage.detailRow(label: "Balance")?.value == "$41.30")
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `a key limit beyond the wallet reports the wallet headroom`(engine: ProviderPluginEngineKind) async throws {
        let limited = Self.credits
            .replacingOccurrences(of: "\"key_limit\":null", with: "\"key_limit\":100.0")
        let usage = try await Self.fetch(engine, body: limited)
        // The wallet has $41.30 left, which is below the key's $96.82 headroom.
        #expect(abs((usage.primary?.usedPercent ?? -1) - 58.7) < 0.00001)
        #expect(usage.primary?.resetDescription == "$58.70 / $100.00")
        #expect(usage.detailRow(label: "Remaining")?.value == "$41.30")
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `a zero key limit is a valid exhausted cap`(engine: ProviderPluginEngineKind) async throws {
        let body = Self.credits
            .replacingOccurrences(of: "\"key_limit\":null", with: "\"key_limit\":0")
        let usage = try await Self.fetch(engine, body: body)
        #expect(usage.primary?.usedPercent == 100)
        #expect(usage.primary?.resetDescription == "$0.00 / $0.00")
        #expect(usage.detailRow(label: "Remaining")?.value == "$0.00")
        #expect(usage.detailRow(label: "Limit")?.value == "$0.00")
        #expect(usage.detailRow(label: "Total usage")?.value == "$3.18")
        // The wallet still has funds; only the key's cap is exhausted.
        #expect(usage.detailRow(label: "Balance")?.value == "$41.30")
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `zero balances remain honest amounts`(engine: ProviderPluginEngineKind) async throws {
        let body = """
        {"object":"credits","balance":0,"reserved":0,"available":0,"key_limit":null,\
        "key_spent":0,"key_spent_since":null,"unit":"usd","updated_at":1793836800}
        """
        let usage = try await Self.fetch(engine, body: body)
        #expect(usage.detailRow(label: "Balance")?.value == "$0.00")
        #expect(usage.detailRow(label: "Reserved")?.value == "$0.00")
        #expect(usage.primary == nil)
    }

    // MARK: - HTTP failures

    @Test(arguments: BundledPluginTestSupport.engines)
    func `HTTP failures are classified without exposing server messages`(
        engine: ProviderPluginEngineKind) async
    {
        for status in [401, 403, 429, 500, 503] {
            let kind: ProviderFetchClassifiedError.Kind = switch status {
            case 401: .authenticationExpired
            case 403: .permissionDenied
            case 429: .rateLimited
            default: .providerUnavailable
            }
            await #expect {
                try await Self.fetch(engine, body: "private-response-marker", status: status)
            } throws: { error in
                (error as? ProviderFetchClassifiedError)?.kind == kind &&
                    !error.localizedDescription.contains("private-response-marker")
            }
        }
    }

    @Test(arguments: BundledPluginTestSupport.engines)
    func `diagnostics use the host supplied translation`(engine: ProviderPluginEngineKind) async {
        await #expect {
            try await Self.fetch(engine, status: 500, messages: [
                "Refuseless request failed. Try refreshing later.": "Localized fixture failure.",
            ])
        } throws: { error in
            (error as? ProviderFetchClassifiedError)?.kind == .providerUnavailable &&
                error.localizedDescription == "Localized fixture failure."
        }
    }

    // MARK: - Malformed responses

    @Test(arguments: BundledPluginTestSupport.engines)
    func `malformed credit responses fail closed without disclosing the body`(
        engine: ProviderPluginEngineKind) async
    {
        for body in [
            "not-json",
            "[]",
            "{}",
            Self.credits.replacingOccurrences(of: "\"object\":\"credits\"", with: "\"object\":\"balance\""),
            Self.credits.replacingOccurrences(of: "\"unit\":\"usd\"", with: "\"unit\":\"credits\""),
            Self.credits.replacingOccurrences(of: "\"available\":41.3", with: "\"available\":null"),
            Self.credits.replacingOccurrences(of: "\"balance\":42.5", with: "\"balance\":\"42.5\""),
            Self.credits.replacingOccurrences(of: "\"reserved\":1.2", with: "\"reserved\":-1"),
            Self.credits.replacingOccurrences(of: "\"key_spent\":3.184211", with: "\"key_spent\":null"),
            Self.credits.replacingOccurrences(of: "\"key_limit\":null", with: "\"key_limit\":-1"),
            Self.credits.replacingOccurrences(of: "\"updated_at\":1793836800", with: "\"updated_at\":\"1793836800\""),
            Self.credits.replacingOccurrences(of: "\"available\":41.3", with: "\"available\":1e309"),
            Self.credits.replacingOccurrences(of: "\"balance\":42.5", with: "\"balance\":\"private-response-marker\""),
        ] {
            await #expect {
                try await Self.fetch(engine, body: body)
            } throws: { error in
                (error as? ProviderFetchClassifiedError)?.kind == .parseFailure &&
                    !error.localizedDescription.contains("private-response-marker")
            }
        }
    }

    // MARK: - Fixtures

    private static func fetch(
        _ engine: ProviderPluginEngineKind,
        body: String = RefuselessProviderTests.credits,
        status: Int = 200,
        messages: [String: String] = [:]) async throws -> UsageSnapshot
    {
        let calls = RequestCount()
        let runtime = try BundledPluginTestSupport.runtime(
            "refuseless", engine: engine, transport: ProviderHTTPTransportHandler { request in
                await calls.increment()
                #expect(request.url?.absoluteString == "https://api.refuseless.com/v1/credits")
                #expect(request.httpMethod == "GET")
                #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer refuseless_fixture")
                #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
                let url = try #require(request.url)
                let response = try #require(HTTPURLResponse(
                    url: url,
                    statusCode: status,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json"]))
                return (Data(body.utf8), response)
            })
        #expect(runtime.manifest.endpoints == [.fixed("https://api.refuseless.com")])
        #expect(runtime.manifest.capabilities == [.httpStatus])
        do {
            let usage = try await runtime.fetchUsage(
                settings: ["MESSAGES": String(decoding: JSONEncoder().encode(messages), as: UTF8.self)],
                secrets: ["REFUSELESS_API_KEY": "refuseless_fixture"],
                now: Date(timeIntervalSince1970: 1_793_836_800))
            #expect(await calls.value == 1)
            return usage
        } catch {
            #expect(await calls.value == 1)
            throw error
        }
    }

    private actor RequestCount {
        var value = 0
        func increment() { self.value += 1 }
    }
}
