import Foundation
import Testing
@testable import CodexBarCore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct OpenAIMatchedBudgetTests {
    private static var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }

    // MARK: - Cycle math

    @Test
    func `reset day defaults to the first of the month when omitted`() {
        let now = Self.date(2026, 3, 15)
        let cycle = OpenAIAPISettingsReader.budgetCycle(resetDay: 1, now: now, calendar: Self.utc)
        #expect(cycle.start == Self.date(2026, 3, 1))
        #expect(cycle.end == Self.date(2026, 4, 1))
    }

    @Test
    func `cycle before the reset day bills the previous month`() {
        let cycle = OpenAIAPISettingsReader.budgetCycle(
            resetDay: 15,
            now: Self.date(2026, 3, 2),
            calendar: Self.utc)
        #expect(cycle.start == Self.date(2026, 2, 15))
        #expect(cycle.end == Self.date(2026, 3, 15))
    }

    @Test
    func `reset day clamps to the last day in February`() {
        // 2026 is not a leap year, so day 31 clamps to the 28th.
        let cycle = OpenAIAPISettingsReader.budgetCycle(resetDay: 31, now: Self.date(2026, 2, 10), calendar: Self.utc)
        #expect(cycle.start == Self.date(2026, 1, 31))
        #expect(cycle.end == Self.date(2026, 2, 28))
    }

    @Test
    func `reset day clamps to the 29th in a leap February`() {
        // 2028 is a leap year, so day 31 clamps to the 29th.
        let cycle = OpenAIAPISettingsReader.budgetCycle(resetDay: 31, now: Self.date(2028, 2, 10), calendar: Self.utc)
        #expect(cycle.start == Self.date(2028, 1, 31))
        #expect(cycle.end == Self.date(2028, 2, 29))
    }

    @Test
    func `reset day 31 rolls across the December to January boundary`() {
        let cycle = OpenAIAPISettingsReader.budgetCycle(resetDay: 31, now: Self.date(2026, 12, 20), calendar: Self.utc)
        #expect(cycle.start == Self.date(2026, 11, 30))
        #expect(cycle.end == Self.date(2026, 12, 31))
        let next = OpenAIAPISettingsReader.budgetCycle(resetDay: 31, now: Self.date(2026, 12, 31), calendar: Self.utc)
        #expect(next.start == Self.date(2026, 12, 31))
        #expect(next.end == Self.date(2027, 1, 31))
    }

    // MARK: - Remaining math

    @Test
    func `remaining credits and percent clamp at zero and the budget`() {
        #expect(OpenAIAPISettingsReader.remainingCredit(budget: 100, spend: 42) == 58)
        #expect(OpenAIAPISettingsReader.remainingPercent(budget: 100, remaining: 58) == 58)
        #expect(OpenAIAPISettingsReader.remainingCredit(budget: 100, spend: 0) == 100)
        #expect(OpenAIAPISettingsReader.remainingPercent(budget: 100, remaining: 100) == 100)
        #expect(OpenAIAPISettingsReader.remainingCredit(budget: 100, spend: 140) == 0)
        #expect(OpenAIAPISettingsReader.remainingCredit(budget: 100, spend: -5) == 100)
        #expect(OpenAIAPISettingsReader.remainingPercent(budget: 0, remaining: 0) == 0)
    }

    // MARK: - Settings parsing

    @Test
    func `settings reader parses budget and reset day with defaults`() {
        #expect(OpenAIAPISettingsReader.monthlyBudgetUSD(environment: [:]) == nil)
        #expect(OpenAIAPISettingsReader.monthlyBudgetUSD(environment: ["OPENAI_MONTHLY_BUDGET_USD": "0"]) == nil)
        #expect(OpenAIAPISettingsReader.monthlyBudgetUSD(environment: ["OPENAI_MONTHLY_BUDGET_USD": " 100 "]) == 100)
        #expect(OpenAIAPISettingsReader.budgetResetDay(environment: [:]) == 1)
        #expect(OpenAIAPISettingsReader.budgetResetDay(environment: ["OPENAI_BUDGET_RESET_DAY": "31"]) == 31)
        #expect(OpenAIAPISettingsReader.budgetResetDay(environment: ["OPENAI_BUDGET_RESET_DAY": "0"]) == 1)
        #expect(OpenAIAPISettingsReader.budgetResetDay(environment: ["OPENAI_BUDGET_RESET_DAY": "99"]) == 1)
    }

    // MARK: - Plugin cycle spend and hybrid balance

    static let now = Date(timeIntervalSince1970: 1_780_000_000) // 2026-06-29 00:00 UTC

    static func costPage(_ amount: String) -> String {
        #"{"object":"page","data":[{"object":"bucket","start_time":1780000000,"end_time":1780200000,"results":[{"amount":{"value":\#(amount),"currency":"usd"},"line_item":"Text tokens"}]}],"has_more":false,"next_page":null}"#
    }

    static let emptyPage = #"{"data":[],"has_more":false}"#

    private static func budgetSnapshot(
        budget: String = "100",
        resetDay: String = "1",
        cycleSpend: String = "42",
        balance: String? = nil,
        allowBalanceFallback: Bool = false) async throws -> UsageSnapshot
    {
        let transport = ProviderHTTPTransportHandler { request in
            let path = request.url?.path ?? ""
            let body: String
            switch path {
            case "/v1/organization/costs":
                body = Self.costPage(cycleSpend)
            case "/v1/organization/usage/completions":
                body = Self.emptyPage
            case "/v1/dashboard/billing/credit_grants":
                body = #"{"total_granted":100,"total_used":0,"total_available":\#(balance ?? "0")}"#
            default:
                throw URLError(.badURL)
            }
            return (Data(body.utf8), HTTPURLResponse(
                url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let runtime = try BundledPluginTestSupport.runtime("openai", engine: .quickJS, transport: transport)
        return try await runtime.fetchUsage(
            settings: [
                "OPENAI_HISTORY_DAYS": "30",
                "OPENAI_LIVE_MINUTES": "0",
                "OPENAI_ALLOW_BALANCE_FALLBACK": allowBalanceFallback ? "1" : "0",
                "OPENAI_MONTHLY_BUDGET_USD": budget,
                "OPENAI_BUDGET_RESET_DAY": resetDay,
            ],
            secrets: ["OPENAI_API_KEY": "synthetic-admin-key"],
            now: Self.now)
    }

    @Test
    func `budget cycle spend drives remaining dollars and percent`() async throws {
        let snapshot = try await Self.budgetSnapshot(cycleSpend: "42")
        let cost = try #require(snapshot.providerCost)
        #expect(cost.limit == 100)
        #expect(cost.used == 42)
        #expect(cost.balance == 58)
        #expect(cost.resetsAt == Self.date(2026, 7, 1))
        #expect(snapshot.primary?.usedPercent == 42)
        #expect(snapshot.primary?.resetDescription == "$58.00 / $100.00 · 58% left")
        #expect(snapshot.openAIAPIUsage != nil)
    }

    @Test
    func `overspend clamps remaining to zero`() async throws {
        let snapshot = try await Self.budgetSnapshot(cycleSpend: "140")
        let cost = try #require(snapshot.providerCost)
        #expect(cost.used == 100)
        #expect(cost.balance == 0)
        #expect(snapshot.primary?.usedPercent == 100)
    }

    @Test
    func `live credit balance is preferred over cycle spend`() async throws {
        let snapshot = try await Self.budgetSnapshot(
            cycleSpend: "42",
            balance: "70",
            allowBalanceFallback: true)
        let cost = try #require(snapshot.providerCost)
        #expect(cost.limit == 100)
        #expect(cost.balance == 70)
        #expect(cost.used == 30)
        #expect(cost.resetsAt == Self.date(2026, 7, 1))
        #expect(snapshot.primary?.usedPercent == 30)
    }

    @Test
    func `credit balance is not read when the legacy fallback is disabled`() async throws {
        let snapshot = try await Self.budgetSnapshot(cycleSpend: "42", balance: "70")
        let cost = try #require(snapshot.providerCost)
        #expect(cost.balance == 58)
        #expect(cost.used == 42)
    }

    @Test
    func `without a configured budget the plugin keeps the spend-only shape`() async throws {
        let transport = ProviderHTTPTransportHandler { request in
            let body = request.url?.path.hasSuffix("/organization/costs") == true
                ? Self.costPage("12.5")
                : Self.emptyPage
            return (Data(body.utf8), HTTPURLResponse(
                url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let runtime = try BundledPluginTestSupport.runtime("openai", engine: .quickJS, transport: transport)
        let snapshot = try await runtime.fetchUsage(
            settings: ["OPENAI_HISTORY_DAYS": "30", "OPENAI_LIVE_MINUTES": "0"],
            secrets: ["OPENAI_API_KEY": "synthetic-admin-key"],
            now: Self.now)
        let cost = try #require(snapshot.providerCost)
        #expect(cost.limit == 0)
        #expect(cost.balance == nil)
        #expect(snapshot.primary == nil)
    }

    private static func date(_ year: Int, _ month: Int, _ day: Int) -> Date {
        self.utc.date(from: DateComponents(year: year, month: month, day: day))!
    }
}
