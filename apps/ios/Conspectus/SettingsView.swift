import SwiftUI
import ConspectusKit

/// Preferences kept on this phone (UserDefaults).
enum Settings {
    static let appearanceKey = "appearance"
    static let mapStyleKey = "mapStyle"
    static let site = URL(string: "https://conspectus.cyclebyte.dev")!
}

enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var label: String { switch self { case .system: "System"; case .light: "Light"; case .dark: "Dark" } }
    var style: UIUserInterfaceStyle { switch self { case .system: .unspecified; case .light: .light; case .dark: .dark } }

    /// Applies the choice to every window of the app, including presented sheets.
    @MainActor static func apply(_ a: Appearance) {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows { window.overrideUserInterfaceStyle = a.style }
        }
    }
}

enum MapStyleChoice: String, CaseIterable, Identifiable {
    case standard, satellite
    var id: String { rawValue }
    var label: String { switch self { case .standard: "Standard"; case .satellite: "Satellite" } }
}

/// Settings: appearance, map style, your account, and links. Works signed in or out.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage(Settings.appearanceKey) private var appearance = Appearance.system
    @AppStorage(Settings.mapStyleKey) private var mapStyle = MapStyleChoice.standard
    let user: User?

    var body: some View {
        NavigationStack {
            Form {
                Section("Appearance") {
                    Picker("Theme", selection: $appearance) {
                        ForEach(Appearance.allCases) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("appearance")
                    Picker("Map", selection: $mapStyle) {
                        ForEach(MapStyleChoice.allCases) { Text($0.label).tag($0) }
                    }
                    .accessibilityIdentifier("map-style")
                }

                if let user {
                    Section("Signed in as") {
                        Text(user.email)
                            .accessibilityIdentifier("account-email")
                        Button("Sign out") {
                            dismiss()
                            Task { await model.signOut() }
                        }
                        .accessibilityIdentifier("sign-out")
                        NavigationLink("Delete account") { DeleteAccountView(user: user) }
                            .foregroundStyle(Theme.alert)
                            .accessibilityIdentifier("delete-account-link")
                    }
                }

                Section("About") {
                    Link(destination: Settings.site.appending(path: "privacy")) { Label("Privacy", systemImage: "hand.raised") }
                    Link(destination: Settings.site.appending(path: "terms")) { Label("Terms", systemImage: "doc.text") }
                    Link(destination: Settings.site.appending(path: "contact")) { Label("Help and contact", systemImage: "questionmark.circle") }
                    Link(destination: Settings.site) { Label("conspectus.cyclebyte.dev", systemImage: "safari") }
                    LabeledContent("Version", value: Self.version)
                }

                #if DEBUG
                Section("Development") {
                    Picker("Server", selection: Binding(get: { model.server }, set: { s in dismiss(); model.use(s) })) {
                        ForEach(Server.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                }
                #endif
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button { dismiss() } label: { Text("Done").foregroundStyle(Theme.text) }.accessibilityIdentifier("settings-done") } }
        }
    }

    static var version: String {
        let info = Bundle.main.infoDictionary
        return "\(info?["CFBundleShortVersionString"] as? String ?? "?") (\(info?["CFBundleVersion"] as? String ?? "?"))"
    }
}

/// Delete the account (App Store guideline 5.1.1(v)).
struct DeleteAccountView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let user: User
    @State private var confirm = ""
    @State private var askDelete = false
    @State private var busy = false
    @State private var error: String?

    private var confirmed: Bool { AuthService.normalize(confirm) == user.email }

    var body: some View {
        Form {
            Section {
                TextField("Type your email address to confirm", text: $confirm)
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("delete-confirm")
                Button("Delete my account", role: .destructive) { askDelete = true }
                    .disabled(!confirmed || busy)
                    .accessibilityIdentifier("delete-account")
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Theme.alert)
                }
            } footer: {
                Text("Deletes your account and removes you from every event you were invited to. Readings you already shared stay with those events until each event is deleted. Events you own on the website must be cancelled or deleted first. This can't be undone.")
            }
        }
        .navigationTitle("Delete account")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Delete your Conspectus account?", isPresented: $askDelete, titleVisibility: .visible) {
            Button("Delete account", role: .destructive, action: delete)
        } message: {
            Text("This can't be undone.")
        }
    }

    private func delete() {
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                try await model.auth.deleteAccount(confirmEmail: confirm)
                model.accountDeleted()
            } catch let e as APIError {
                error = e.userMessage
            } catch {
                self.error = "Couldn't delete the account. Please try again."
            }
        }
    }
}
