import CodexBarCore
import Foundation
import Observation

enum PWASyncError: LocalizedError, Equatable {
    case notConfigured
    case unauthorized
    case server(status: Int, body: String?)
    case transport(String)
    case invalidResponse

    var errorDescription: String? {
        switch self {
        case .notConfigured:
            L("pwa_sync_error_not_configured")
        case .unauthorized:
            L("pwa_sync_error_unauthorized")
        case let .server(status, body):
            guard let body, !body.isEmpty else {
                return L("pwa_sync_error_server", status)
            }
            return L("pwa_sync_error_server_detail", status, body)
        case let .transport(message):
            L("pwa_sync_error_transport", message)
        case .invalidResponse:
            L("pwa_sync_error_invalid_response")
        }
    }

    /// 401/403 must not be retried: the token is wrong and retrying only hammers the worker.
    var isRetryable: Bool {
        switch self {
        case .notConfigured, .unauthorized, .invalidResponse:
            false
        case let .server(status, _):
            status >= 500
        case .transport:
            true
        }
    }
}

/// Transport seam for tests; the live implementation is a plain `URLSession.data(for:)`.
protocol PWASyncTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

struct URLSessionPWASyncTransport: PWASyncTransport {
    let session: URLSession

    init(session: URLSession = .shared) {
        self.session = session
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await self.session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw PWASyncError.invalidResponse }
        return (data, http)
    }
}

/// Pushes this Mac's usage snapshots to the Cloudflare Worker `POST /api/sync` endpoint.
///
/// Owns debouncing (rapid refreshes collapse into one push), retry with exponential backoff on
/// transient failures, and the observable status surface the settings pane renders.
@MainActor
@Observable
final class PWASyncBridge {
    static let debounceInterval: Duration = .seconds(2)
    static let maximumRetries = 3
    static let baseBackoff: Duration = .seconds(1)

    private(set) var lastSyncDate: Date?
    private(set) var lastError: String?
    private(set) var isSyncing = false

    private let config: PWASyncConfig
    private let transport: any PWASyncTransport
    private let log = CodexBarLog.logger("pwa-sync")
    private var debounceTask: Task<Void, Never>?
    private var snapshotObserver: NSObjectProtocol?
    private var pendingSnapshots: [AccountSnapshotSyncPayload] = []
    private let sleep: @Sendable (Duration) async throws -> Void

    init(
        config: PWASyncConfig,
        transport: any PWASyncTransport = URLSessionPWASyncTransport(),
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) })
    {
        self.config = config
        self.transport = transport
        self.sleep = sleep
        // Only users who enabled the feature need their token loaded; everyone else never touches
        // the Keychain at launch. `loadDeviceToken` reads the Keychain off the main actor, and the
        // settings section rechecks the token when it appears with sync already on.
        if config.isEnabled {
            Task { await config.loadDeviceToken() }
        }
    }

    /// Begins observing snapshot publications. Idempotent.
    func start() {
        guard self.snapshotObserver == nil else { return }
        self.snapshotObserver = NotificationCenter.default.addObserver(
            forName: .codexbarUsageSnapshotsDidChange,
            object: nil,
            queue: .main)
        { [weak self] notification in
            guard let event = notification.object as? UsageSnapshotsDidChangeEvent else { return }
            Task { @MainActor [weak self] in
                self?.snapshotsDidChange(event.snapshots)
            }
        }
    }

    func stop() {
        if let observer = self.snapshotObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        self.snapshotObserver = nil
        self.debounceTask?.cancel()
        self.debounceTask = nil
        self.pendingSnapshots = []
    }

    /// Debounced entry point from the usage-notification observer.
    func snapshotsDidChange(_ snapshots: [AccountSnapshotSyncPayload]) {
        guard self.config.isEnabled else { return }
        self.pendingSnapshots = snapshots
        self.scheduleDebouncedPush(after: Self.debounceInterval)
    }

    /// Immediate user-initiated push; ignores debounce but still honors `enabled`.
    func syncNow() {
        guard self.config.isEnabled else { return }
        self.scheduleDebouncedPush(after: .milliseconds(0))
    }

    /// Sends the provided rows without debouncing. Exposed for tests and `syncNow` paths that hold
    /// the current snapshot set.
    func push(_ snapshots: [AccountSnapshotSyncPayload]) async {
        guard self.config.isEnabled else { return }
        // The launch-time Keychain read is detached, so a push can race it. Await the load once
        // here rather than reporting `notConfigured` for a token that exists.
        await self.config.loadDeviceTokenIfNeeded()
        guard let baseURL = self.config.workerURL, !self.config.deviceToken.isEmpty else {
            self.lastError = PWASyncError.notConfigured.localizedDescription
            return
        }
        let payload = PWASyncPayloadMapper.makePayload(from: snapshots, now: Date())
        let body: Data
        do {
            body = try PWASyncPayloadMapper.encode(payload)
        } catch {
            self.lastError = PWASyncError.invalidResponse.localizedDescription
            return
        }
        self.isSyncing = true
        defer { self.isSyncing = false }
        do {
            try await self.sendWithRetry(body: body, baseURL: baseURL)
            self.lastSyncDate = Date()
            self.lastError = nil
        } catch is CancellationError {
            return
        } catch let error as PWASyncError {
            self.lastError = error.localizedDescription
            self.log.error("PWA sync failed", metadata: ["retryable": "\(error.isRetryable)"])
        } catch {
            self.lastError = error.localizedDescription
            self.log.error("PWA sync failed with unexpected error")
        }
    }

    // MARK: - Scheduling

    private func scheduleDebouncedPush(after delay: Duration) {
        self.debounceTask?.cancel()
        self.debounceTask = Task { @MainActor [weak self] in
            guard let self else { return }
            if delay > .zero {
                do {
                    try await self.sleep(delay)
                } catch {
                    return
                }
            }
            guard !Task.isCancelled else { return }
            let snapshots = self.pendingSnapshots
            await self.push(snapshots)
        }
    }

    // MARK: - Transport

    private func sendWithRetry(body: Data, baseURL: URL) async throws {
        var attempt = 0
        while true {
            do {
                try await self.sendOnce(body: body, baseURL: baseURL)
                return
            } catch let error as PWASyncError where error.isRetryable && attempt < Self.maximumRetries {
                attempt += 1
                // A cancelled backoff (debounce superseded, bridge stopped) must abort the push, not
                // sleep zero and hammer the worker with the remaining retries.
                try await self.sleep(Self.backoffDelay(afterAttempt: attempt))
            }
        }
    }

    private static func backoffDelay(afterAttempt attempt: Int) -> Duration {
        self.baseBackoff * Int(pow(2, Double(attempt - 1)))
    }

    private func sendOnce(body: Data, baseURL: URL) async throws {
        var request = URLRequest(url: baseURL.appendingPathComponent("api/sync"))
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(self.config.deviceToken)", forHTTPHeaderField: "Authorization")
        request.httpBody = body

        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await self.transport.send(request)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            // `URLSession` reports a cancelled task as `URLError.cancelled`, not `CancellationError`.
            // Treat it as a cancellation so it neither retries nor sets `lastError`.
            throw CancellationError()
        } catch {
            // Network failures are transient; surface them as retryable transport errors.
            throw PWASyncError.transport(error.localizedDescription)
        }
        switch response.statusCode {
        case 200..<300:
            return
        case 401, 403:
            throw PWASyncError.unauthorized
        default:
            throw PWASyncError.server(
                status: response.statusCode,
                body: Self.errorBody(from: data))
        }
    }

    private static func errorBody(from data: Data) -> String? {
        guard !data.isEmpty else { return nil }
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let message = object["error"] as? String
        {
            return message
        }
        return String(data: data.prefix(200), encoding: .utf8)
    }
}
