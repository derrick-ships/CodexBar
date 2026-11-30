import CodexBarCore
import Foundation
import Testing
@testable import CodexBar

struct OpenAIMatchedBudgetPresentationTests {
    /// 2026-06-15 12:00 UTC.
    private static let now = Date(timeIntervalSince1970: 1_781_524_800)

    @Test(arguments: [false, true])
    func `configured budget leads with credits remaining and the reset countdown`(showUsed: Bool) throws {
        let model = try Self.makeModel(cost: Self.cost(used: 42, limit: 100, balance: 58), showUsed: showUsed)
        let section = try #require(model.providerCost)
        #expect(section.title == "Credits remaining")
        #expect(section.spendLine == "$58.00 / $100.00 · 58% left")
        #expect(UsageMenuCardView.Model.providerCostSection(
            cost: Self.cost(used: 42, limit: 100, balance: 58),
            style: ProviderCostMenuCardStyle.matchedCredits,
            now: Self.now)?.title == "Credits remaining")
        #expect(section.percentUsed == (showUsed ? 42 : 58))
        #expect(section.percentStyle == (showUsed ? .used : .left))
        #expect(section.percentLine?.hasPrefix("Resets in ") == true)
    }

    @Test
    func `credits remaining shows in the primary metric label with the reset`() throws {
        let model = try Self.makeModel(cost: Self.cost(used: 42, limit: 100, balance: 58), showUsed: false)
        let metric = try #require(model.metrics.first { $0.id == "primary" })
        #expect(metric.title == "Credits remaining")
        #expect(metric.resetText?.hasPrefix("Resets in ") == true)
        #expect(metric.detailText == "$58.00 / $100.00 · 58% left")
    }

    @Test
    func `descriptor selects matched credits only when a budget or balance is present`() throws {
        let presentation = ProviderDescriptorRegistry.descriptor(for: .openai).presentation
        let budgeted = UsageSnapshot(
            primary: nil,
            secondary: nil,
            providerCost: Self.cost(used: 42, limit: 100, balance: 58),
            updatedAt: Self.now)
        let spendOnly = UsageSnapshot(
            primary: nil,
            secondary: nil,
            providerCost: Self.cost(used: 12.5, limit: 0, balance: nil),
            updatedAt: Self.now)
        #expect(presentation.cost(snapshot: budgeted).menuCardStyle == .matchedCredits)
        #expect(presentation.cost(snapshot: spendOnly).menuCardStyle == .apiSpend)
        let metadata = try #require(ProviderDefaults.metadata[.openai])
        #expect(presentation.rateWindowLabels(metadata: metadata, snapshot: budgeted).primary == "Credits remaining")
        #expect(presentation.rateWindowLabels(metadata: metadata, snapshot: spendOnly).primary == "Spend")
    }

    @Test
    func `spend-only OpenAI keeps the raw API spend presentation`() throws {
        let model = try Self.makeModel(cost: Self.cost(used: 12.5, limit: 0, balance: nil), showUsed: false)
        let section = try #require(model.providerCost)
        #expect(section.title == "API spend")
        #expect(section.percentUsed == nil)
        #expect(model.metrics.isEmpty)
    }

    @Test
    func `overspent budget reads as zero remaining`() throws {
        let model = try Self.makeModel(cost: Self.cost(used: 140, limit: 100, balance: 0), showUsed: false)
        let section = try #require(model.providerCost)
        #expect(section.spendLine == "$0.00 / $100.00 · 0% left")
    }

    private static func cost(used: Double, limit: Double, balance: Double?) -> ProviderCostSnapshot {
        ProviderCostSnapshot(
            used: used,
            limit: limit,
            currencyCode: "USD",
            period: "Monthly credits",
            resetsAt: Calendar(identifier: .gregorian).date(
                from: DateComponents(year: 2026, month: 7, day: 1)),
            balance: balance,
            updatedAt: self.now)
    }

    private static func makeModel(cost: ProviderCostSnapshot?, showUsed: Bool) throws -> UsageMenuCardView.Model {
        let metadata = try #require(ProviderDefaults.metadata[.openai])
        let snapshot = UsageSnapshot(
            primary: nil,
            secondary: nil,
            providerCost: cost,
            updatedAt: Self.now)
        return UsageMenuCardView.Model.make(.init(
            provider: .openai,
            metadata: metadata,
            snapshot: snapshot,
            credits: nil,
            creditsError: nil,
            dashboardError: nil,
            tokenSnapshot: nil,
            tokenError: nil,
            account: AccountInfo(email: nil, plan: nil),
            isRefreshing: false,
            lastError: nil,
            usageBarsShowUsed: showUsed,
            resetTimeDisplayStyle: .countdown,
            tokenCostUsageEnabled: false,
            costSummaryInlineEnabled: true,
            showOptionalCreditsAndExtraUsage: true,
            hidePersonalInfo: true,
            paceVisible: false,
            preferredCurrencyCode: "USD",
            now: Self.now))
    }
}
