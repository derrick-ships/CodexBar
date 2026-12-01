import CodexBarCore
import Foundation

/// One row of the `POST /api/sync` body. Mirrors `web/src/worker/types.ts` `Snapshot` exactly:
/// the worker rejects extra provider-shaped keys only by validation, so the field set and the
/// 2048-character string caps are enforced here rather than left to a 400 response.
struct PWASyncSnapshot: Encodable, Equatable {
    static let maximumStringLength = 2048

    let providerID: String
    let displayName: String
    let status: PWASyncStatus
    let primaryLabel: String?
    let remainingUSD: Double?
    let limitUSD: Double?
    let remainingPercent: Double?
    let observedAt: String
    let measurementKind: String?
    let resetAt: String?
    let detailsJSON: String?

    enum CodingKeys: String, CodingKey {
        case providerID = "provider_id"
        case displayName = "display_name"
        case status
        case primaryLabel = "primary_label"
        case remainingUSD = "remaining_usd"
        case limitUSD = "limit_usd"
        case remainingPercent = "remaining_percent"
        case observedAt = "observed_at"
        case measurementKind = "measurement_kind"
        case resetAt = "reset_at"
        case detailsJSON = "details_json"
    }
}

enum PWASyncStatus: String, Encodable, Equatable {
    case ok
    case error
    case stale
}

/// Pure conversion from this Mac's provider snapshots to the worker payload. No I/O, no clocks:
/// callers pass `now` so the ISO8601 `updated_at` used for `reset_at`/staleness is deterministic.
enum PWASyncPayloadMapper {
    /// The worker stores at most 500 rows; CodexBar never has more providers than that, but cap anyway.
    static let maximumSnapshots = 500
    /// A snapshot older than this many seconds is reported as `stale` rather than `ok`.
    static let staleInterval: TimeInterval = 15 * 60

    static func makePayload(
        from snapshots: [AccountSnapshotSyncPayload],
        now: Date) -> [PWASyncSnapshot]
    {
        // Multiple devices or retries can report the same account. A newer observation
        // wins even when its remaining quota is lower than the previous reading.
        var readings: [String: AccountSnapshotSyncPayload] = [:]
        for payload in snapshots {
            let id = self.providerID(for: payload)
            if let previous = readings[id], previous.usage.updatedAt >= payload.usage.updatedAt { continue }
            readings[id] = payload
        }
        return readings.keys.sorted().prefix(self.maximumSnapshots).compactMap { id in
            readings[id].map { self.snapshot(from: $0, now: now) }
        }
    }

    private static func providerID(for payload: AccountSnapshotSyncPayload) -> String {
        let provider = payload.provider.rawValue
        if payload.accountKey == "default" { return provider }
        // Keep account identity independent of labels, device and order. Hash again
        // because imported snapshots may carry opaque keys from an older client.
        let key = CanonicalSyncJSON.hash(data: Data(payload.accountKey.utf8)).prefix(20)
        return "\(provider):mac-\(key)"
    }

    /// Encodes the exact worker body: a bare JSON array of snapshots.
    static func encode(_ snapshots: [PWASyncSnapshot]) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(snapshots)
    }

    static func snapshot(
        from payload: AccountSnapshotSyncPayload,
        now: Date) -> PWASyncSnapshot
    {
        let usage = payload.usage
        let displayName = self.displayName(for: payload)
            .flatMap { Self.truncated($0, limit: PWASyncSnapshot.maximumStringLength) }
        let gauge = self.gauge(for: usage)
        return PWASyncSnapshot(
            providerID: self.providerID(for: payload),
            displayName: displayName ?? payload.provider.rawValue,
            status: self.status(for: usage, gauge: gauge, now: now),
            primaryLabel: gauge.primaryLabel.flatMap { Self.truncated($0, limit: PWASyncSnapshot.maximumStringLength) },
            remainingUSD: gauge.remainingUSD,
            limitUSD: gauge.limitUSD,
            remainingPercent: gauge.remainingPercent,
            observedAt: Self.iso8601String(usage.updatedAt),
            measurementKind: gauge.measurementKind,
            resetAt: gauge.resetAt.map(Self.iso8601String),
            detailsJSON: self.detailsJSON(for: usage))
    }

    // MARK: - Row fields

    private struct Gauge {
        var primaryLabel: String?
        var remainingUSD: Double?
        var limitUSD: Double?
        var remainingPercent: Double?
        var resetAt: Date?

        var measurementKind: String? {
            if self.remainingUSD != nil { return "budget_headroom" }
            return self.remainingPercent == nil ? nil : "quota"
        }
    }

    private static func gauge(for usage: UsageSnapshot) -> Gauge {
        var gauge = Gauge()
        let window = [usage.primary, usage.secondary, usage.tertiary].compactMap(\.self)
            .filter(\.usedPercent.isFinite)
            .max { $0.usedPercent < $1.usedPercent }
        if let window {
            gauge.primaryLabel = self.windowLabel(window)
            // `remainingPercent` is remaining, not used: the worker renders a "left" bar.
            gauge.remainingPercent = Self.finite(
                (100 - UsagePercent(raw: window.usedPercent).displayClamped).rounded(toPlaces: 1))
            gauge.resetAt = window.resetsAt
        }
        // `JSONEncoder` throws on `NaN`/`+inf`, and `limit > 0` is true for `+inf`, so both cost
        // values must be finite before they can reach a row.
        if let cost = usage.providerCost,
           cost.isMonetary,
           cost.limit.isFinite,
           cost.used.isFinite,
           cost.limit > 0
        {
            let used = max(0, cost.used)
            let remaining = max(0, cost.limit - used)
            let converted = Self.finite(self.usdAmount(remaining, from: cost.currencyCode))
            gauge.remainingUSD = converted
            gauge.limitUSD = Self.finite(self.usdAmount(cost.limit, from: cost.currencyCode))
            if gauge.remainingPercent == nil {
                gauge.remainingPercent = Self.finite(
                    UsagePercent(used: used, limit: cost.limit)
                        .displayClamped
                        .remaining
                        .rounded(toPlaces: 1))
            }
            gauge.resetAt = gauge.resetAt ?? cost.resetsAt
            if gauge.primaryLabel == nil {
                gauge.primaryLabel = self.costLabel(remainingUSD: converted, limitUSD: gauge.limitUSD)
            }
        }
        return gauge
    }

    private static func status(for usage: UsageSnapshot, gauge: Gauge, now: Date) -> PWASyncStatus {
        guard gauge.remainingPercent != nil || gauge.remainingUSD != nil else {
            return .error
        }
        let age = now.timeIntervalSince(usage.updatedAt)
        return age > Self.staleInterval ? .stale : .ok
    }

    private static func displayName(for payload: AccountSnapshotSyncPayload) -> String? {
        let label = payload.displayLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { return nil }
        let base = payload.provider.firstPartyProvider
            .map { ProviderDescriptorRegistry.descriptor(for: $0).metadata.displayName }
            ?? payload.provider.rawValue
        // Multi-account rows share a provider display name; keep the account label for disambiguation.
        if label.caseInsensitiveCompare(base) == .orderedSame { return base }
        return "\(base) — \(label)"
    }

    private static func windowLabel(_ window: RateWindow) -> String? {
        if let title = window.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
            return title
        }
        if let minutes = window.windowMinutes {
            return Self.durationLabel(minutes: minutes)
        }
        return nil
    }

    private static func durationLabel(minutes: Int) -> String {
        if minutes % (60 * 24) == 0 { return "\(minutes / (60 * 24))d" }
        if minutes % 60 == 0 { return "\(minutes / 60)h" }
        return "\(minutes)m"
    }

    private static func costLabel(remainingUSD: Double?, limitUSD: Double?) -> String? {
        guard let remainingUSD else { return nil }
        let remaining = UsageFormatter.usdString(remainingUSD)
        guard let limitUSD else { return remaining }
        return "\(remaining) / \(UsageFormatter.usdString(limitUSD))"
    }

    /// Converts any provider currency to USD; `UsageFormatter.convertedCost` returns the source amount
    /// unchanged when no rate exists, so an unconverted non-USD value is dropped rather than mislabeled.
    private static func usdAmount(_ value: Double, from currencyCode: String) -> Double? {
        guard currencyCode.uppercased() != "USD" else { return value }
        let converted = UsageFormatter.convertedCost(
            value,
            preferredCurrency: "USD",
            providerCurrency: currencyCode)
        return converted.currencyCode == "USD" ? converted.value : nil
    }

    /// `details_json` is an opaque, already-valid JSON string for the worker (it `JSON.parse`s it).
    /// Only include the display-safe detail sections (bounded upstream to 120 chars, 8 sections).
    /// The result is truncated *and* re-validated: truncation can split the JSON string, and the
    /// worker rejects the whole push on unparsable details, so prefer dropping details over a 400.
    private static func detailsJSON(for usage: UsageSnapshot) -> String? {
        guard !usage.details.isEmpty else { return nil }
        let sections = usage.details.map { section in
            [
                "title": section.title ?? "",
                "rows": section.rows.map { ["label": $0.label, "value": $0.value] },
            ] as [String: Any]
        }
        guard JSONSerialization.isValidJSONObject(sections),
              let data = try? JSONSerialization.data(withJSONObject: sections, options: [.sortedKeys]),
              let json = String(data: data, encoding: .utf8)
        else {
            return nil
        }
        guard json.utf16.count > PWASyncSnapshot.maximumStringLength else { return json }
        // Too large for the worker's 2048-char cap: keep the prefix of sections that still fits whole.
        var fitting: [ProviderDetailSection] = []
        var candidate: String?
        for section in usage.details {
            fitting.append(section)
            let encoded = Self.encodeSections(fitting)
            guard let encoded, encoded.utf16.count <= PWASyncSnapshot.maximumStringLength else { break }
            candidate = encoded
        }
        return candidate
    }

    private static func encodeSections(_ sections: [ProviderDetailSection]) -> String? {
        let objects = sections.map { section in
            [
                "title": section.title ?? "",
                "rows": section.rows.map { ["label": $0.label, "value": $0.value] },
            ] as [String: Any]
        }
        guard JSONSerialization.isValidJSONObject(objects),
              let data = try? JSONSerialization.data(withJSONObject: objects, options: [.sortedKeys])
        else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    // MARK: - Helpers

    /// Truncates to the worker's `String.length` cap, measured in UTF-16 code units.
    ///
    /// The worker runs JavaScript, where `.length` counts UTF-16 code units, so `Character` count
    /// (grapheme clusters) would under-count astral-plane text and let an oversized label through.
    /// The cut lands on a `Character` boundary at or below the cap, so a grapheme cluster is never
    /// split and the result is always `<= limit` code units.
    static func truncated(_ value: String, limit: Int) -> String? {
        guard limit > 0 else { return nil }
        guard value.utf16.count > limit else { return value.isEmpty ? nil : value }
        var used = 0
        var end = value.startIndex
        for index in value.indices {
            let width = value[index].utf16.count
            guard used + width <= limit else { break }
            used += width
            end = value.index(after: index)
        }
        guard end > value.startIndex else { return nil }
        return String(value[value.startIndex..<end])
    }

    /// Drops a value the JSON encoder cannot represent (`NaN`, `±inf`) instead of throwing.
    private static func finite(_ value: Double?) -> Double? {
        value.flatMap { $0.isFinite ? $0 : nil }
    }

    private static func iso8601String(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }
}

extension Double {
    /// Clamps a used percentage and flips it to a "remaining" percentage.
    fileprivate var remaining: Double {
        max(0, 100 - min(100, max(0, self)))
    }

    fileprivate func rounded(toPlaces places: Int) -> Double {
        let scale = pow(10, Double(places))
        return (self * scale).rounded() / scale
    }
}
