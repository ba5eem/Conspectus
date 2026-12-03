import SwiftUI
import ConspectusKit

/// Signed-in home. I1: who you are and the account; the event list arrives in I2.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    let user: User
    @State private var showAccount = false

    var body: some View {
        NavigationStack {
            ZStack {
                Theme.bg.ignoresSafeArea()
                ContentUnavailableView {
                    Label("Your events", systemImage: "map")
                } description: {
                    Text("Events you've been invited to will appear here.")
                }
            }
            .navigationTitle("Events")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showAccount = true } label: { Image(systemName: "person.crop.circle") }
                        .accessibilityLabel("Account")
                        .accessibilityIdentifier("account")
                }
            }
            .sheet(isPresented: $showAccount) { AccountView(user: user) }
        }
    }
}

/// Account: sign out, or delete the account (App Store guideline 5.1.1(v)).
struct AccountView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let user: User
    @State private var confirm = ""
    @State private var askDelete = false
    @State private var busy = false
    @State private var error: String?

    private var confirmed: Bool { AuthService.normalize(confirm) == user.email }

    var body: some View {
        NavigationStack {
            Form {
                Section("Signed in as") {
                    Text(user.email).accessibilityIdentifier("account-email")
                    Button("Sign out") {
                        Task { await model.signOut() }
                    }
                    .accessibilityIdentifier("sign-out")
                }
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
                } header: {
                    Text("Delete account")
                } footer: {
                    Text("Deletes your account and removes you from every event you were invited to. Readings you already shared stay with those events until each event is deleted. Events you own on the website must be cancelled or deleted first. This can't be undone.")
                }
            }
            .navigationTitle("Account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog("Delete your Conspectus account?", isPresented: $askDelete, titleVisibility: .visible) {
                Button("Delete account", role: .destructive, action: delete)
            } message: {
                Text("This can't be undone.")
            }
        }
    }

    private func delete() {
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                try await model.auth.deleteAccount(confirmEmail: confirm)
                dismiss()
                model.accountDeleted()
            } catch let e as APIError {
                error = e.userMessage
            } catch {
                self.error = "Couldn't delete the account. Please try again."
            }
        }
    }
}
