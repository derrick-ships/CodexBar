import Foundation

public enum OpenAIAPISettingsReader {
    public static let adminAPIKeyEnvironmentKey = "OPENAI_ADMIN_KEY"
    public static let apiKeyEnvironmentKey = "OPENAI_API_KEY"
    public static let projectIDEnvironmentKey = "OPENAI_PROJECT_ID"
    public static let organizationIDEnvironmentKeys = ["OPENAI_ORGANIZATION_ID", "OPENAI_ORG_ID"]
    /// Matched API credits included with a plan, in USD. `0`/unset keeps the spend-only presentation.
    public static let monthlyBudgetUSDKey = "OPENAI_MONTHLY_BUDGET_USD"
    /// Day of the month (1–31) the matched credits reset. Values past a month's length clamp to its last day.
    public static let budgetResetDayKey = "OPENAI_BUDGET_RESET_DAY"
    public static let defaultBudgetResetDay = 1
    public static let apiKeyEnvironmentKeys = [
        Self.adminAPIKeyEnvironmentKey,
        Self.apiKeyEnvironmentKey,
    ]

    public static func apiKey(environment: [String: String] = ProcessInfo.processInfo.environment) -> String? {
        SettingsValue.first(in: environment, keys: self.apiKeyEnvironmentKeys)
    }

    public static func adminAPIKey(environment: [String: String] = ProcessInfo.processInfo.environment) -> String? {
        SettingsValue.cleaned(environment[self.adminAPIKeyEnvironmentKey])
    }

    public static func projectID(environment: [String: String] = ProcessInfo.processInfo.environment) -> String? {
        SettingsValue.cleaned(environment[self.projectIDEnvironmentKey])
    }

    /// Positive monthly matched-credit budget, or nil when unset or not a positive number.
    public static func monthlyBudgetUSD(
        environment: [String: String] = ProcessInfo.processInfo.environment) -> Double?
    {
        guard let raw = SettingsValue.cleaned(environment[self.monthlyBudgetUSDKey]),
              let value = Double(raw), value.isFinite, value > 0
        else {
            return nil
        }
        return value
    }

    /// Reset day in 1...31, defaulting to the first of the month when unset or invalid.
    public static func budgetResetDay(
        environment: [String: String] = ProcessInfo.processInfo.environment) -> Int
    {
        guard let raw = SettingsValue.cleaned(environment[self.budgetResetDayKey]),
              let value = Int(raw), (1...31).contains(value)
        else {
            return self.defaultBudgetResetDay
        }
        return value
    }

    /// Monthly billing cycle for matched credits: 00:00 UTC on the reset day through the next one.
    /// Days past a month's length clamp to its last day (31 → 28/29 in February).
    public struct BudgetCycle: Equatable, Sendable {
        public let start: Date
        public let end: Date
    }

    public static func budgetCycle(
        resetDay: Int,
        now: Date = Date(),
        calendar: Calendar? = nil) -> BudgetCycle
    {
        let resolvedCalendar = calendar ?? self.utcCalendar
        let day = (1...31).contains(resetDay) ? resetDay : self.defaultBudgetResetDay
        let components = resolvedCalendar.dateComponents([.year, .month], from: now)
        let year = components.year ?? 1970
        let month = components.month ?? 1
        let today = resolvedCalendar.startOfDay(for: now)
        let thisMonth = self.resetInstant(year: year, month: month, day: day, calendar: resolvedCalendar)
        if today >= thisMonth {
            return BudgetCycle(
                start: thisMonth,
                end: self.resetInstant(year: year, month: month + 1, day: day, calendar: resolvedCalendar))
        }
        return BudgetCycle(
            start: self.resetInstant(year: year, month: month - 1, day: day, calendar: resolvedCalendar),
            end: thisMonth)
    }

    /// `remaining = max(0, budget - spend)`, clamped to the budget so overspend reads as zero.
    public static func remainingCredit(budget: Double, spend: Double) -> Double {
        guard budget.isFinite, budget > 0, spend.isFinite else { return 0 }
        return max(0, min(budget, budget - max(0, spend)))
    }

    public static func remainingPercent(budget: Double, remaining: Double) -> Double {
        guard budget.isFinite, budget > 0, remaining.isFinite else { return 0 }
        // Compute the used percent first and complement it, so clean splits stay exact:
        // 58 remaining of 100 → used 42 → remaining 58, not 57.99999999999999.
        let clampedRemaining = max(0, min(budget, remaining))
        let usedPercent = max(0, min(100, (budget - clampedRemaining) / budget * 100))
        return max(0, min(100, 100 - usedPercent))
    }

    static let utcCalendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }()

    static func resetInstant(year: Int, month: Int, day: Int, calendar: Calendar) -> Date {
        var components = DateComponents()
        components.year = year
        components.month = month
        components.day = day
        components.hour = 0
        components.minute = 0
        components.second = 0
        // Calendar normalizes an overflowing month (month 13 → January of the next year) and
        // rejects an out-of-range day by returning nil, so clamp explicitly before normalizing.
        let normalized = calendar.date(
            from: DateComponents(year: year, month: month, day: 1)) ?? Date(timeIntervalSince1970: 0)
        let range = calendar.range(of: .day, in: .month, for: normalized)
        components.day = min(day, range?.count ?? day)
        return calendar.date(from: components) ?? normalized
    }
}
