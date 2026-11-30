import CodexBarCore

enum ProviderCookieSourceUI {
    /// Action that opens the in-app WKWebView login for a cookie-capable provider.
    ///
    /// Available for providers in `WebLoginProviderCatalog`; the resulting session is written
    /// to the manual cookie slot so it outranks browser scraping.
    @MainActor
    static func webLoginAction(
        provider: UsageProvider,
        context: ProviderSettingsContext) -> ProviderSettingsActionDescriptor
    {
        ProviderSettingsActionDescriptor(
            id: "\(provider.rawValue)-web-login",
            title: "Sign in in App",
            style: .bordered,
            isVisible: { WebLoginProviderCatalog.resolvedEntry(for: provider) != nil },
            perform: {
                WebLoginPresenter.shared.present(
                    provider: provider,
                    settings: context.settings,
                    store: context.store)
            })
    }

    /// Trailing action pair for a cookie-source picker: in-app sign-in when supported.
    @MainActor
    static func webLoginTrailingActions(
        provider: UsageProvider,
        context: ProviderSettingsContext) -> [ProviderSettingsActionDescriptor]
    {
        guard WebLoginProviderCatalog.resolvedEntry(for: provider) != nil else { return [] }
        return [self.webLoginAction(provider: provider, context: context)]
    }

    struct Subtitles {
        let auto: String
        let manual: String
        let off: String
    }

    @MainActor
    static func picker(
        id: String,
        context: ProviderSettingsContext,
        source: ReferenceWritableKeyPath<SettingsStore, ProviderCookieSource>,
        allowsOff: Bool,
        subtitles: @escaping () -> Subtitles,
        title: String = "Cookie source",
        subtitle: String? = nil,
        isVisible: (() -> Bool)? = nil,
        onChange: ((String) async -> Void)? = nil,
        trailingText: (() -> String?)? = nil,
        trailingActions: [ProviderSettingsActionDescriptor] = []) -> ProviderSettingsPickerDescriptor
    {
        ProviderSettingsPickerDescriptor(
            id: id,
            title: title,
            subtitle: subtitle ?? subtitles().auto,
            dynamicSubtitle: {
                let text = subtitles()
                return self.subtitle(
                    source: context.settings[keyPath: source],
                    keychainDisabled: context.settings.debugDisableKeychainAccess,
                    auto: text.auto,
                    manual: text.manual,
                    off: text.off)
            },
            binding: context.rawValueBinding(source, fallback: .auto),
            options: self.options(
                allowsOff: allowsOff,
                keychainDisabled: context.settings.debugDisableKeychainAccess),
            isVisible: isVisible,
            onChange: onChange,
            trailingText: trailingText,
            trailingActions: trailingActions)
    }

    static let keychainDisabledPrefixKey =
        "Keychain access is disabled in Advanced, so browser cookie import is unavailable."

    @MainActor
    static func cachedTrailingText(provider: UsageProvider, scope: CookieHeaderCache.Scope? = nil) -> String? {
        guard let entry = CookieHeaderCache.loadForDisplay(provider: provider, scope: scope) else { return nil }
        return self.cachedTrailingText(entry: entry)
    }

    @MainActor
    static func cachedTrailingText(entry: CookieHeaderCache.Entry) -> String {
        let when = entry.storedAt.relativeDescription()
        return L("Cached: %1$@ • %2$@", entry.sourceLabel, when)
    }

    static func options(allowsOff: Bool, keychainDisabled: Bool) -> [ProviderSettingsPickerOption] {
        var options: [ProviderSettingsPickerOption] = []
        if !keychainDisabled {
            options.append(ProviderSettingsPickerOption(
                id: ProviderCookieSource.auto.rawValue,
                title: ProviderCookieSource.auto.displayName))
        }
        options.append(ProviderSettingsPickerOption(
            id: ProviderCookieSource.manual.rawValue,
            title: ProviderCookieSource.manual.displayName))
        if allowsOff {
            options.append(ProviderSettingsPickerOption(
                id: ProviderCookieSource.off.rawValue,
                title: ProviderCookieSource.off.displayName))
        }
        return options
    }

    static func subtitle(
        source: ProviderCookieSource,
        keychainDisabled: Bool,
        auto: String,
        manual: String,
        off: String) -> String
    {
        if keychainDisabled {
            return source == .off ? off : "\(L(self.keychainDisabledPrefixKey)) \(manual)"
        }
        switch source {
        case .auto: return auto
        case .manual: return manual
        case .off: return off
        }
    }
}
