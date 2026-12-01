import CodexBarCore
import Foundation
import Testing
@testable import CodexBar

@Suite(.serialized)
@MainActor
struct CloudSyncBridgeTests {
    // MARK: - Fixtures

    private static let fixedNow = Date(timeIntervalSince1970: 1_780_000_000)

    private static func samplePayload(
        provider: ProviderInstanceID = ProviderInstanceID(firstPartyProvider: .claude),
        displayLabel: String = "Claude",
        account: String? = nil,
        primary: RateWindow? = RateWindow(
            usedPercent: 42,
            windowMinutes: 300,
            resetsAt: Date(timeIntervalSince1970: 1_780_003_600),
            resetDescription: nil),
        cost: ProviderCostSnapshot? = nil,
        details: [ProviderDetailSection] = [],
        updatedAt: Date = CloudSyncBridgeTests.fixedNow.addingTimeInterval(-60))
        -> AccountSnapshotSyncPayload
    {
        let usage = UsageSnapshot(
            primary: primary,
            secondary: nil,
            providerCost: cost,
            details: details,
            updatedAt: updatedAt)
        return AccountSnapshotSyncPayload(
            provider: provider,
            deviceID: "test-device",
            accountIdentity: account,
            displayLabel: displayLabel,
            usage: usage)
    }

    private static func makeConfig(
        enabled: Bool = true,
        url: String = "https://worker.example.com",
        token: String = "device-token-abc")
        -> (PWASyncConfig, InMemoryPWAPreferences, InMemoryPWADeviceTokenStore)
    {
        let preferences = InMemoryPWAPreferences()
        let tokenStore = InMemoryPWADeviceTokenStore(token: token)
        preferences.set(enabled, forKey: PWASyncConfig.DefaultsKey.enabled)
        preferences.set(url, forKey: PWASyncConfig.DefaultsKey.workerURL)
        return (PWASyncConfig(preferences: preferences, tokenStore: tokenStore), preferences, tokenStore)
    }

    // MARK: - Payload mapping

    @Test
    func `accounts retain distinct IDs across reordered incremental uploads`() throws {
        let work = Self.samplePayload(account: "work")
        let home = Self.samplePayload(account: "home")
        let first = PWASyncPayloadMapper.makePayload(from: [work, home], now: Self.fixedNow)
        #expect(first.count == 2)
        #expect(Set(first.map(\.providerID)).count == 2)
        #expect(first.allSatisfy { $0.providerID.hasPrefix("claude:mac-") })
        #expect(first == PWASyncPayloadMapper.makePayload(from: [home, work], now: Self.fixedNow))
        #expect(try first.contains(#require(PWASyncPayloadMapper.makePayload(from: [work], now: Self.fixedNow).first)))
        #expect(PWASyncPayloadMapper.makePayload(from: [Self.samplePayload()], now: Self.fixedNow).first?.providerID ==
            "claude")
    }

    @Test
    func `maps remaining dollars, limit and percent`() throws {
        let cost = ProviderCostSnapshot(
            used: 30,
            limit: 100,
            currencyCode: "USD",
            updatedAt: Self.fixedNow)
        let rows = PWASyncPayloadMapper.makePayload(
            from: [Self.samplePayload(cost: cost)],
            now: Self.fixedNow)

        let row = try #require(rows.first)
        #expect(row.providerID == "claude")
        #expect(row.status == .ok)
        #expect(row.remainingUSD == 70)
        #expect(row.limitUSD == 100)
        // The primary window (42% used) wins over the cost ratio for the headline percent.
        #expect(row.remainingPercent == 58)
        #expect(row.primaryLabel == "5h")
    }

    @Test
    func `percent is remaining not used and falls back to cost ratio`() throws {
        let priced = Self.samplePayload(
            primary: nil,
            cost: ProviderCostSnapshot(used: 25, limit: 100, currencyCode: "USD", updatedAt: Self.fixedNow))
        let rows = PWASyncPayloadMapper.makePayload(from: [priced], now: Self.fixedNow)
        let row = try #require(rows.first)
        #expect(row.remainingPercent == 75)
        #expect(row.remainingUSD == 75)
        // A cost-only row still has a gauge, so it is not an error row.
        #expect(row.status == .ok)
        #expect(row.primaryLabel != nil)
    }

    @Test
    func `encodes ISO8601 reset date`() throws {
        let rows = PWASyncPayloadMapper.makePayload(from: [Self.samplePayload()], now: Self.fixedNow)
        let row = try #require(rows.first)
        let resetAt = try #require(row.resetAt)
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime]
        #expect(parser.date(from: resetAt) == Date(timeIntervalSince1970: 1_780_003_600))
    }

    @Test
    func `truncates oversized primary label to 2048 characters`() throws {
        let payload = Self.samplePayload(
            primary: RateWindow(
                usedPercent: 10,
                windowMinutes: 60,
                resetsAt: nil,
                resetDescription: nil,
                title: String(repeating: "x", count: 3000)))
        let row = try #require(PWASyncPayloadMapper.makePayload(from: [payload], now: Self.fixedNow).first)

        let label = try #require(row.primaryLabel)
        #expect(label.count == PWASyncSnapshot.maximumStringLength)
    }

    @Test
    func `truncates by UTF-16 code units to match the worker's String length`() throws {
        // Each emoji is one `Character` but two UTF-16 code units. Capping by `Character` count
        // (1024 emoji) would emit 2048 code units only by luck; 1500 emoji must land at or below
        // 2048 code units, which means at most 1024 emoji survive.
        let payload = Self.samplePayload(
            primary: RateWindow(
                usedPercent: 10,
                windowMinutes: 60,
                resetsAt: nil,
                resetDescription: nil,
                title: String(repeating: "😀", count: 1500)))
        let row = try #require(PWASyncPayloadMapper.makePayload(from: [payload], now: Self.fixedNow).first)

        let label = try #require(row.primaryLabel)
        #expect(label.utf16.count <= PWASyncSnapshot.maximumStringLength)
        #expect(label.utf16.count == PWASyncSnapshot.maximumStringLength)
        // The cut lands on a grapheme boundary, so no replacement characters or split surrogates.
        #expect(label.count == 1024)
        #expect(label.allSatisfy { $0 == "😀" })

        // A pure-ASCII value still fills the cap exactly.
        let ascii = try #require(PWASyncPayloadMapper.truncated(String(repeating: "x", count: 3000), limit: 2048))
        #expect(ascii.utf16.count == 2048)
        #expect(ascii.count == 2048)
    }

    @Test
    func `details json length is measured in UTF-16 code units`() throws {
        let section = try ProviderDetailSection(
            title: "Details",
            rows: [ProviderDetailSection.Row(label: String(repeating: "😀", count: 120), value: "v")])
        let payload = Self.samplePayload(details: Array(repeating: section, count: 8))
        let row = try #require(PWASyncPayloadMapper.makePayload(from: [payload], now: Self.fixedNow).first)

        guard let details = row.detailsJSON else { return }
        // The worker counts `.length` in UTF-16 code units; a `Character` count would let this past.
        #expect(details.utf16.count <= PWASyncSnapshot.maximumStringLength)
        #expect(try JSONSerialization.jsonObject(with: Data(details.utf8)) is [[String: Any]])
    }

    @Test
    func `infinite cost limit is dropped instead of throwing at encode time`() throws {
        let payload = Self.samplePayload(
            primary: nil,
            cost: ProviderCostSnapshot(
                used: 0,
                limit: .infinity,
                currencyCode: "USD",
                updatedAt: Self.fixedNow))
        let rows = PWASyncPayloadMapper.makePayload(from: [payload], now: Self.fixedNow)
        let row = try #require(rows.first)

        #expect(row.limitUSD == nil)
        #expect(row.remainingUSD == nil)
        #expect(row.remainingPercent == nil)
        // The regression this guards: `+inf` reaching `JSONEncoder` throws `invalidValue`.
        _ = try PWASyncPayloadMapper.encode(rows)

        let nan = Self.samplePayload(
            primary: nil,
            cost: ProviderCostSnapshot(
                used: .nan,
                limit: 100,
                currencyCode: "USD",
                updatedAt: Self.fixedNow))
        let nanRows = PWASyncPayloadMapper.makePayload(from: [nan], now: Self.fixedNow)
        #expect(nanRows.first?.remainingUSD == nil)
        _ = try PWASyncPayloadMapper.encode(nanRows)

        let infinitePercent = Self.samplePayload(
            primary: RateWindow(
                usedPercent: .infinity,
                windowMinutes: 60,
                resetsAt: nil,
                resetDescription: nil))
        let percentRows = PWASyncPayloadMapper.makePayload(from: [infinitePercent], now: Self.fixedNow)
        _ = try PWASyncPayloadMapper.encode(percentRows)
    }

    @Test
    func `oversized details stay valid JSON within the 2048 cap`() throws {
        let section = try ProviderDetailSection(
            title: "Details",
            rows: [ProviderDetailSection.Row(label: String(repeating: "y", count: 120), value: "v")])
        let payload = Self.samplePayload(details: Array(repeating: section, count: 8))
        let row = try #require(PWASyncPayloadMapper.makePayload(from: [payload], now: Self.fixedNow).first)

        // Eight padded sections exceed 2048 chars; whole sections are dropped rather than truncating
        // mid-string, so the worker's `JSON.parse` never sees a broken value.
        guard let details = row.detailsJSON else { return }
        #expect(details.count <= PWASyncSnapshot.maximumStringLength)
        let parsed = try JSONSerialization.jsonObject(with: Data(details.utf8))
        #expect(parsed is [[String: Any]])
    }

    @Test
    func `snapshot without a gauge maps to error status with null fields`() throws {
        let payload = Self.samplePayload(primary: nil)
        let row = try #require(PWASyncPayloadMapper.makePayload(from: [payload], now: Self.fixedNow).first)
        #expect(row.status == .error)
        #expect(row.remainingPercent == nil)
        #expect(row.remainingUSD == nil)
        #expect(row.resetAt == nil)
    }

    @Test
    func `old snapshots report stale`() throws {
        let old = Self.samplePayload(updatedAt: Self.fixedNow.addingTimeInterval(-60 * 60))
        let row = try #require(PWASyncPayloadMapper.makePayload(from: [old], now: Self.fixedNow).first)
        #expect(row.status == .stale)
    }

    @Test
    func `encoded body is a bare JSON array with snake_case keys`() throws {
        let rows = PWASyncPayloadMapper.makePayload(
            from: [Self.samplePayload(
                primary: nil,
                cost: ProviderCostSnapshot(used: 10, limit: 50, currencyCode: "USD", updatedAt: Self.fixedNow))],
            now: Self.fixedNow)
        let data = try PWASyncPayloadMapper.encode(rows)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
        let first = try #require(object.first)
        #expect(first["provider_id"] as? String == "claude")
        let displayName = try #require(first["display_name"] as? String)
        #expect(displayName.localizedCaseInsensitiveContains("claude"))
        #expect(first["measurement_kind"] as? String == "budget_headroom")
        #expect(first["observed_at"] as? String != nil)
        #expect(first["remaining_usd"] as? Double == 40)
        #expect(first["limit_usd"] as? Double == 50)
        #expect(first["remaining_percent"] as? Double == 80)
        #expect(first["status"] as? String == "ok")
        #expect(first["source"] == nil)
    }

    // MARK: - URL validation

    @Test
    func `accepts https worker urls`() {
        #expect(PWAWorkerURLValidator.normalizedURL(from: "https://codexbar.example.workers.dev") != nil)
        #expect(PWAWorkerURLValidator.normalizedURL(from: "  https://example.com/base/  ")?.absoluteString ==
            "https://example.com/base")
        // A bare host is a common paste; assume HTTPS instead of rejecting it.
        #expect(PWAWorkerURLValidator.normalizedURL(from: "worker.example.com")?.absoluteString ==
            "https://worker.example.com")
        // A host with an explicit port must not be mistaken for a scheme.
        #expect(PWAWorkerURLValidator.normalizedURL(from: "worker.example.com:443")?.absoluteString ==
            "https://worker.example.com:443")
    }

    @Test
    func `http only allowed for loopback`() {
        #expect(PWAWorkerURLValidator.normalizedURL(from: "http://localhost:8787") != nil)
        #expect(PWAWorkerURLValidator.normalizedURL(from: "http://127.0.0.1:8787") != nil)
        #expect(PWAWorkerURLValidator.normalizedURL(from: "http://example.com") == nil)
    }

    @Test
    func `bare loopback host port defaults to http`() {
        // `wrangler dev` serves plain HTTP on loopback; assuming HTTPS there would fail to connect.
        #expect(PWAWorkerURLValidator.normalizedURL(from: "localhost:8787")?.absoluteString ==
            "http://localhost:8787")
        #expect(PWAWorkerURLValidator.normalizedURL(from: "127.0.0.1:8787")?.absoluteString ==
            "http://127.0.0.1:8787")
        // Bare loopback without a port still normalizes, with a path preserved.
        #expect(PWAWorkerURLValidator.normalizedURL(from: "localhost")?.absoluteString ==
            "http://localhost")
        // An explicit scheme is still honoured and its loopback HTTP is allowed.
        #expect(PWAWorkerURLValidator.normalizedURL(from: "http://localhost:8787/")?.absoluteString ==
            "http://localhost:8787")
        // A remote bare host keeps the HTTPS default.
        #expect(PWAWorkerURLValidator.normalizedURL(from: "worker.example.com:8787")?.absoluteString ==
            "https://worker.example.com:8787")
        #expect(PWAWorkerURLValidator.normalizedURL(from: "worker.example.com")?.absoluteString ==
            "https://worker.example.com")
    }

    @Test
    func `rejects invalid schemes and empty input`() {
        #expect(PWAWorkerURLValidator.normalizedURL(from: "ftp://example.com") == nil)
        #expect(PWAWorkerURLValidator.normalizedURL(from: "file:///tmp/x") == nil)
        // A scheme without `//` must not be reinterpreted as a hostname.
        #expect(PWAWorkerURLValidator.normalizedURL(from: "javascript:alert(1)") == nil)
        #expect(PWAWorkerURLValidator.normalizedURL(from: "mailto:someone@example.com") == nil)
        #expect(PWAWorkerURLValidator.normalizedURL(from: "https://user:pw@example.com") == nil)
        #expect(PWAWorkerURLValidator.normalizedURL(from: "   ") == nil)
    }

    // MARK: - HTTP push

    @Test
    func `push sends bearer token and updates last sync on 200`() async throws {
        let (config, _, _) = Self.makeConfig()
        let transport = RecordingPWATransport(responses: [.success(status: 200)])
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { _ in })

        await bridge.push([Self.samplePayload()])

        let request = try #require(transport.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://worker.example.com/api/sync")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer device-token-abc")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(bridge.lastSyncDate != nil)
        #expect(bridge.lastError == nil)
    }

    @Test
    func `401 surfaces auth error and does not retry`() async {
        let (config, _, _) = Self.makeConfig()
        let transport = RecordingPWATransport(responses: [.success(status: 401)])
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { _ in })

        await bridge.push([Self.samplePayload()])

        #expect(transport.requests.count == 1)
        #expect(bridge.lastSyncDate == nil)
        #expect(bridge.lastError?.contains("401") == true)
    }

    @Test
    func `503 retries with exponential backoff then succeeds`() async {
        let (config, _, _) = Self.makeConfig()
        let transport = RecordingPWATransport(responses: [
            .success(status: 503),
            .success(status: 503),
            .success(status: 200),
        ])
        let recorder = BackoffRecorder()
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { recorder.record($0) })

        await bridge.push([Self.samplePayload()])

        #expect(transport.requests.count == 3)
        #expect(recorder.delays == [
            PWASyncBridge.baseBackoff,
            PWASyncBridge.baseBackoff * 2,
        ])
        #expect(bridge.lastSyncDate != nil)
        #expect(bridge.lastError == nil)
    }

    @Test
    func `retries cap at three and surface the final error`() async {
        let (config, _, _) = Self.makeConfig()
        let transport = RecordingPWATransport(responses: Array(repeating: .success(status: 500), count: 10))
        let recorder = BackoffRecorder()
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { recorder.record($0) })

        await bridge.push([Self.samplePayload()])

        // Initial attempt plus three retries.
        #expect(transport.requests.count == 4)
        #expect(recorder.delays.count == 3)
        #expect(bridge.lastError?.contains("500") == true)
    }

    @Test
    func `URLError cancelled is treated as cancellation, not retried or surfaced`() async {
        let (config, _, _) = Self.makeConfig()
        let transport = RecordingPWATransport(responses: [
            .failure(URLError(.cancelled)),
            .success(status: 200),
        ])
        let recorder = BackoffRecorder()
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { recorder.record($0) })

        await bridge.push([Self.samplePayload()])

        // `URLSession` reports a cancelled task as `URLError.cancelled`: no retry, no error text.
        #expect(transport.requests.count == 1)
        #expect(recorder.delays.isEmpty)
        #expect(bridge.lastError == nil)
        #expect(bridge.lastSyncDate == nil)
    }

    @Test
    func `cancelled backoff aborts the push instead of retrying`() async {
        let (config, _, _) = Self.makeConfig()
        let transport = RecordingPWATransport(responses: Array(repeating: .success(status: 503), count: 10))
        let recorder = BackoffRecorder()
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { duration in
            recorder.record(duration)
            throw CancellationError()
        })

        await bridge.push([Self.samplePayload()])

        // One attempt, then the cancelled backoff stops the retry loop and sets no error.
        #expect(transport.requests.count == 1)
        #expect(recorder.delays.count == 1)
        #expect(bridge.lastError == nil)
    }

    @Test
    func `network transport errors are retried`() async {
        let (config, _, _) = Self.makeConfig()
        let transport = RecordingPWATransport(responses: [
            .failure(URLError(.notConnectedToInternet)),
            .success(status: 200),
        ])
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { _ in })

        await bridge.push([Self.samplePayload()])

        #expect(transport.requests.count == 2)
        #expect(bridge.lastSyncDate != nil)
    }

    // MARK: - Gating

    @Test
    func `disabled config makes zero network calls`() async {
        let (config, _, _) = Self.makeConfig(enabled: false)
        let transport = RecordingPWATransport(responses: [.success(status: 200)])
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { _ in })

        bridge.snapshotsDidChange([Self.samplePayload()])
        bridge.syncNow()
        await bridge.push([Self.samplePayload()])

        #expect(transport.requests.isEmpty)
        #expect(bridge.lastError == nil)
    }

    @Test
    func `missing token reports not configured without a request`() async {
        let (config, _, _) = Self.makeConfig(token: "")
        let transport = RecordingPWATransport(responses: [.success(status: 200)])
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { _ in })

        await bridge.push([Self.samplePayload()])

        #expect(transport.requests.isEmpty)
        #expect(bridge.lastError != nil)
    }

    @Test
    func `rapid snapshot notifications debounce into one push`() async throws {
        let (config, _, _) = Self.makeConfig()
        let transport = RecordingPWATransport(responses: [.success(status: 200), .success(status: 200)])
        let bridge = PWASyncBridge(config: config, transport: transport, sleep: { _ in })
        bridge.start()
        defer { bridge.stop() }

        bridge.snapshotsDidChange([Self.samplePayload()])
        bridge.snapshotsDidChange([Self.samplePayload()])
        bridge.snapshotsDidChange([Self.samplePayload()])

        let deadline = ContinuousClock.now.advanced(by: .seconds(5))
        while transport.requests.isEmpty, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        // Give a duplicate push time to land before asserting the count.
        try await Task.sleep(for: .milliseconds(300))

        #expect(transport.requests.count == 1)
    }

    @Test
    func `config persists non-secret values and keeps token out of defaults`() {
        let preferences = InMemoryPWAPreferences()
        let tokenStore = InMemoryPWADeviceTokenStore(token: nil)
        let config = PWASyncConfig(preferences: preferences, tokenStore: tokenStore)

        config.isEnabled = true
        config.workerURLString = "https://worker.example.com"
        config.saveDeviceToken("  secret-token  ")

        #expect(preferences.syncedBool(forKey: PWASyncConfig.DefaultsKey.enabled))
        #expect(preferences.syncedString(forKey: PWASyncConfig.DefaultsKey.workerURL) == "https://worker.example.com")
        #expect(tokenStore.storedToken == "secret-token")
        #expect(config.isReadyToSync)
        // The token must never be written into the (non-secret) preferences store.
        #expect(preferences.syncedString(forKey: "pwaSyncDeviceToken") == nil)
    }
}

// MARK: - Test doubles

final class InMemoryPWAPreferences: PWASyncPreferencesStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: Any] = [:]

    func syncedBool(forKey key: String) -> Bool {
        self.lock.withLock { (self.values[key] as? Bool) ?? false }
    }

    func syncedString(forKey key: String) -> String? {
        self.lock.withLock { self.values[key] as? String }
    }

    func setSynced(_ value: Any?, forKey key: String) {
        self.lock.withLock { self.values[key] = value }
    }

    /// Convenience used by test fixtures.
    func set(_ value: Any?, forKey key: String) {
        self.setSynced(value, forKey: key)
    }
}

final class InMemoryPWADeviceTokenStore: PWADeviceTokenStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var token: String?

    init(token: String?) {
        self.token = token
    }

    var storedToken: String? {
        self.lock.withLock { self.token }
    }

    func loadToken() throws -> String? {
        self.lock.withLock { self.token }
    }

    func storeToken(_ token: String?) throws {
        self.lock.withLock { self.token = token }
    }
}

/// Records the backoff durations the bridge waits between retries, without waiting for real time.
final class BackoffRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [Duration] = []

    func record(_ duration: Duration) {
        self.lock.withLock { self.recorded.append(duration) }
    }

    var delays: [Duration] {
        self.lock.withLock { self.recorded }
    }
}

final class RecordingPWATransport: PWASyncTransport, @unchecked Sendable {
    enum Outcome: @unchecked Sendable {
        case success(status: Int, body: String = "{}")
        case failure(any Error)
    }

    private let lock = NSLock()
    private var responses: [Outcome]
    private var recorded: [URLRequest] = []

    init(responses: [Outcome]) {
        self.responses = responses
    }

    var requests: [URLRequest] {
        self.lock.withLock { self.recorded }
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let outcome: Outcome? = self.lock.withLock {
            self.recorded.append(request)
            return self.responses.isEmpty ? nil : self.responses.removeFirst()
        }
        switch outcome {
        case let .success(status, body):
            // Non-optional URL: every recorded request came from a validated base URL.
            guard let url = request.url,
                  let response = HTTPURLResponse(
                      url: url,
                      statusCode: status,
                      httpVersion: "HTTP/1.1",
                      headerFields: ["Content-Type": "application/json"])
            else {
                throw URLError(.badURL)
            }
            return (Data(body.utf8), response)
        case let .failure(error):
            throw error
        case nil:
            throw URLError(.badServerResponse)
        }
    }
}
