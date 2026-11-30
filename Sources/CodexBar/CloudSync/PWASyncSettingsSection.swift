import SwiftUI

/// Compact preferences section for the Mac-to-cloud bridge. Lives under the iCloud Sync pane so
/// both sync transports sit together.
@MainActor
struct PWASyncSettingsSection: View {
    @Bindable var config: PWASyncConfig
    @Bindable var bridge: PWASyncBridge
    @State private var tokenDraft = ""

    var body: some View {
        Section {
            Toggle(L("pwa_sync_enable"), isOn: self.$config.isEnabled)
                .toggleStyle(.checkbox)

            TextField(L("pwa_sync_worker_url"), text: self.$config.workerURLString)
                .textFieldStyle(.roundedBorder)
                .disabled(!self.config.isEnabled)

            SecureField(L("pwa_sync_device_token"), text: self.$tokenDraft)
                .textFieldStyle(.roundedBorder)
                .disabled(!self.config.isEnabled)
                .onSubmit { self.commitToken() }

            HStack(spacing: 8) {
                Button(L("pwa_sync_now")) { self.bridge.syncNow() }
                    .disabled(!self.config.isReadyToSync || self.bridge.isSyncing)
                if self.bridge.isSyncing {
                    ProgressView()
                        .controlSize(.small)
                }
                Spacer()
                Text(self.statusText)
                    .font(.callout)
                    .foregroundStyle(self.statusColor)
            }
        } header: {
            Text(L("pwa_sync_section"))
        } footer: {
            if let message = self.config.workerURLValidationMessage {
                SettingsSectionFooter(message)
            } else {
                SettingsSectionFooter(L("pwa_sync_footer"))
            }
        }
        .onAppear { self.loadTokenIfNeeded() }
        .onChange(of: self.config.isEnabled) { _, isEnabled in
            if isEnabled { self.loadTokenIfNeeded() }
        }
        .onChange(of: self.tokenDraft) { _, _ in self.commitToken() }
    }

    private var statusText: String {
        if let error = self.bridge.lastError {
            return error
        }
        guard let date = self.bridge.lastSyncDate else { return L("pwa_sync_status_never") }
        return L("pwa_sync_status_last", date.relativeDescription())
    }

    private var statusColor: Color {
        self.bridge.lastError == nil ? .secondary : .orange
    }

    private func commitToken() {
        let trimmed = self.tokenDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed != self.config.deviceToken else { return }
        self.config.saveDeviceToken(trimmed)
    }

    /// The bridge only reads the Keychain for users who enabled sync, so the section loads the token
    /// on demand when it appears with sync on.
    private func loadTokenIfNeeded() {
        guard self.config.isEnabled else { return }
        if self.config.deviceToken.isEmpty {
            self.config.loadDeviceToken()
        }
        self.tokenDraft = self.config.deviceToken
    }
}
