import Foundation

public enum RefuselessProviderDescriptor {
    static let diagnosticMessages = [
        "Check your API key in Settings.",
        "Refuseless is rate limiting requests. Try again later.",
        "Refuseless request failed. Try refreshing later.",
        "Refuseless returned an unrecognized response. Update CodexBar and try again.",
    ]

    public static let descriptor = Self.spec.makeDescriptor()
    public static let spec = PluginProviderSpec(
        id: .refuseless,
        displayName: "Refuseless",
        sessionLabel: "Credits",
        weeklyLabel: "Credits",
        balanceOnly: true,
        usesDetailBackedWindow: true,
        dashboardURL: "https://refuseless.com",
        color: .init(hex: 0x3D7BFA),
        confetti: [0x3D7BFA, 0x0B1220],
        noDataMessage: "No cost history data.",
        history: .unavailable,
        burnDownWidgetSelectable: false,
        environmentKey: "REFUSELESS_API_KEY",
        missingCredentialMessage: { _ in UsageFormatter.localized("Check your API key in Settings.") },
        presentation: ProviderUsagePresentation(
            menuBarBalanceDetailLabels: ["Balance"],
            menuCard: ProviderMenuCardPresentation(
                primaryDescriptionPlacement: .detail,
                hidesPrimaryResetWithoutDate: true)),
        scriptSettings: { _ in
            let messages = Dictionary(uniqueKeysWithValues: Self.diagnosticMessages.map {
                ($0, UsageFormatter.localized($0))
            })
            let data = try? JSONEncoder().encode(messages)
            return ["MESSAGES": data.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"]
        },
        apiKeyField: .init(
            id: "refuseless-api-key",
            title: "API key",
            subtitle: "Stored in the CodexBar config file."),
        showsAPIDetail: true,
        availability: .configuredKey)
}
