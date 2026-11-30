import Foundation

public enum CustomEndpointProviderDescriptor {
    /// Plain settings that live in `ProviderConfig.pluginSettings` rather than the shared credential fields.
    static let pluginSettingKeys = [
        CustomEndpointSettingsReader.nameEnvironmentKey,
        CustomEndpointSettingsReader.authHeaderEnvironmentKey,
        CustomEndpointSettingsReader.authPrefixEnvironmentKey,
        CustomEndpointSettingsReader.remainingPathEnvironmentKey,
        CustomEndpointSettingsReader.limitPathEnvironmentKey,
        CustomEndpointSettingsReader.resetPathEnvironmentKey,
    ]

    public static let settingsKeys = [CustomEndpointSettingsReader.urlEnvironmentKey] + Self.pluginSettingKeys

    public static let descriptor: ProviderDescriptor = Self.spec.makeDescriptor()
    public static let spec = PluginProviderSpec(
        id: .customendpoint,
        displayName: CustomEndpointSettingsReader.defaultDisplayName,
        sessionLabel: "Credits",
        weeklyLabel: "Credits",
        balanceOnly: true,
        usesDetailBackedWindow: true,
        dashboardURL: nil,
        color: .init(hex: 0x6B7280),
        confetti: [0x6B7280, 0x1F2937],
        noDataMessage: "No cost history data.",
        history: .unavailable,
        burnDownWidgetSelectable: false,
        environmentKey: CustomEndpointSettingsReader.apiKeyEnvironmentKey,
        missingCredentialMessage: { environment in
            Self.missingCredentialMessage(environment: environment)
        },
        presentation: ProviderUsagePresentation(
            menuBarBalanceDetailLabels: ["Remaining"],
            menuCard: ProviderMenuCardPresentation(
                primaryDescriptionPlacement: .detail,
                hidesPrimaryResetWithoutDate: true)),
        scriptSettings: { context in
            // Every plain value is a user-configured string; the plugin re-validates before anything reaches the
            // network.
            var settings: [String: String] = [:]
            for key in Self.pluginSettingKeys {
                if let value = SettingsValue.cleaned(context.env[key]) {
                    settings[key] = value
                }
            }
            if let url = context.env[CustomEndpointSettingsReader.urlEnvironmentKey],
               !url.isEmpty
            {
                settings[CustomEndpointSettingsReader.urlEnvironmentKey] = url
            }
            return settings
        },
        configValidator: { config in
            guard let url = config.sanitizedEnterpriseHost else { return [] }
            var environment = config.pluginSettings ?? [:]
            environment[CustomEndpointSettingsReader.urlEnvironmentKey] = url
            guard (try? CustomEndpointSettingsReader.validatedURL(environment: environment)) == nil else { return [] }
            return [CodexBarConfigIssue(
                severity: .error,
                provider: .customendpoint,
                field: "enterpriseHost",
                code: "invalid_custom_endpoint_url",
                message: CustomEndpointSettingsError.invalidURL.errorDescription ?? "Invalid custom endpoint URL.")]
        },
        apiKeyField: .init(
            id: "customendpoint-api-key",
            title: "API key",
            subtitle: "Token sent to the configured endpoint. Stored in the CodexBar config file."),
        showsAPIDetail: true,
        availability: .configuredKey)

    static func missingCredentialMessage(environment: [String: String]) -> String {
        if CustomEndpointSettingsReader.apiKey(environment: environment) == nil {
            return "Custom Endpoint needs an API token in Settings."
        }
        do {
            _ = try CustomEndpointSettingsReader.validatedURL(environment: environment)
        } catch {
            return (error as? CustomEndpointSettingsError)?.errorDescription ?? "Custom Endpoint URL is invalid."
        }
        if (try? CustomEndpointSettingsReader.remainingPath(environment: environment)) == nil {
            return CustomEndpointSettingsError.missingRemainingPath.errorDescription
                ?? "Custom Endpoint needs a remaining-balance path in Settings."
        }
        return "Custom Endpoint is not configured yet. Set its endpoint URL and remaining path in Settings."
    }
}
