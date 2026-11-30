import CodexBarCore
import Foundation
import SwiftUI

/// Extends the shared API-key plugin implementation with the endpoint, display-name, and JSON-path fields that make
/// this provider configurable. Storage stays in `ProviderConfig.pluginSettings`; no provider-specific view is added.
struct CustomEndpointProviderImplementation: ProviderImplementation {
    let id: UsageProvider = .customendpoint

    private var base: PluginAPIKeyProviderImplementation {
        PluginAPIKeyProviderImplementation(spec: CustomEndpointProviderDescriptor.spec)
    }

    @MainActor
    func presentation(context: ProviderPresentationContext) -> ProviderPresentation {
        self.base.presentation(context: context)
    }

    @MainActor
    func observeSettings(_ settings: SettingsStore) {
        self.base.observeSettings(settings)
        if let config = settings.providerConfig(for: self.id) {
            for key in CustomEndpointProviderDescriptor.settingsKeys {
                _ = config.pluginSettings?[key]
            }
            _ = config.sanitizedEnterpriseHost
        }
    }

    @MainActor
    func isAvailable(context: ProviderAvailabilityContext) -> Bool {
        self.base.isAvailable(context: context)
    }

    @MainActor
    func settingsToggles(context: ProviderSettingsContext) -> [ProviderSettingsToggleDescriptor] {
        self.base.settingsToggles(context: context)
    }

    @MainActor
    func settingsFields(context: ProviderSettingsContext) -> [ProviderSettingsFieldDescriptor] {
        [
            ProviderSettingsFieldDescriptor(
                id: "customendpoint-endpoint-url",
                title: "Endpoint URL",
                subtitle: "Public HTTPS URL that returns a JSON credits object.",
                kind: .plain,
                placeholder: "https://api.example.com/v1/credits",
                binding: context.providerConfigBinding(.endpoint),
                actions: [],
                isVisible: nil),
            ProviderSettingsFieldDescriptor(
                id: "customendpoint-remaining-path",
                title: "Remaining path",
                subtitle: "Dot-separated path to the remaining USD amount, for example available or " +
                    "data.credits.remaining.",
                kind: .plain,
                placeholder: "available",
                binding: self.pluginSettingBinding(
                    context: context,
                    key: CustomEndpointSettingsReader.remainingPathEnvironmentKey),
                actions: [],
                isVisible: nil),
            ProviderSettingsFieldDescriptor(
                id: "customendpoint-limit-path",
                title: "Limit path",
                subtitle: "Optional dot-separated path to the total cap, for example key_limit.",
                kind: .plain,
                placeholder: "key_limit",
                binding: self.pluginSettingBinding(
                    context: context,
                    key: CustomEndpointSettingsReader.limitPathEnvironmentKey),
                actions: [],
                isVisible: nil),
            ProviderSettingsFieldDescriptor(
                id: "customendpoint-reset-path",
                title: "Reset path",
                subtitle: "Optional dot-separated path to an ISO 8601 or Unix reset timestamp.",
                kind: .plain,
                placeholder: "resets_at",
                binding: self.pluginSettingBinding(
                    context: context,
                    key: CustomEndpointSettingsReader.resetPathEnvironmentKey),
                actions: [],
                isVisible: nil),
            ProviderSettingsFieldDescriptor(
                id: "customendpoint-auth-header",
                title: "Auth header",
                subtitle: "Header that carries the token. Defaults to Authorization.",
                kind: .plain,
                placeholder: "Authorization",
                binding: self.pluginSettingBinding(
                    context: context,
                    key: CustomEndpointSettingsReader.authHeaderEnvironmentKey),
                actions: [],
                isVisible: nil),
            ProviderSettingsFieldDescriptor(
                id: "customendpoint-auth-prefix",
                title: "Auth prefix",
                subtitle: "Optional prefix before the token. Defaults to \"Bearer \" for Authorization and \"\" " +
                    "for other headers.",
                kind: .plain,
                placeholder: "Bearer ",
                binding: self.pluginSettingBinding(
                    context: context,
                    key: CustomEndpointSettingsReader.authPrefixEnvironmentKey),
                actions: [],
                isVisible: nil),
            ProviderSettingsFieldDescriptor(
                id: "customendpoint-name",
                title: "Display name",
                subtitle: "Optional label shown for this provider.",
                kind: .plain,
                placeholder: CustomEndpointSettingsReader.defaultDisplayName,
                binding: self.pluginSettingBinding(
                    context: context,
                    key: CustomEndpointSettingsReader.nameEnvironmentKey),
                actions: [],
                isVisible: nil),
        ] + self.base.settingsFields(context: context)
    }

    @MainActor
    private func pluginSettingBinding(
        context: ProviderSettingsContext,
        key: String) -> Binding<String>
    {
        Binding(
            get: { context.settings.providerConfig(for: self.id)?.pluginSettings?[key] ?? "" },
            set: { value in
                context.settings.updateProviderConfig(provider: self.id) { config in
                    var values = config.pluginSettings ?? [:]
                    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
                    if trimmed.isEmpty {
                        values.removeValue(forKey: key)
                    } else {
                        values[key] = trimmed
                    }
                    config.pluginSettings = values.isEmpty ? nil : values
                }
            })
    }
}
