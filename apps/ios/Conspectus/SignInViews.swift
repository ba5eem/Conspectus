import SwiftUI
import ConspectusKit

/// Step 1: the email address. The server answers the same way whether or not the address has an account.
struct EmailStep: View {
    @Environment(AppModel.self) private var model
    @State private var email = ""
    @State private var busy = false
    @State private var error: String?
    @State private var sentTo: String?
    @FocusState private var focused: Bool

    var body: some View {
        Form {
            Section {
                // Vertical axis: a long address wraps at large text sizes instead of being cut off. Return sends the code.
                TextField("you@example.org", text: $email, axis: .vertical)
                    .lineLimit(1...4)
                    .onChange(of: email) { _, new in
                        if new.contains("\n") { email = new.replacingOccurrences(of: "\n", with: ""); send() }
                    }
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.continue)
                    .focused($focused)
                    .onSubmit(send)
                    .accessibilityLabel("Email address")
                    .accessibilityIdentifier("email")
            } header: {
                Text("Email address")
            } footer: {
                Text("We'll email you a 6-digit code. There's no password.")
            }
            if let error {
                Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Theme.alert) }
                    .accessibilityIdentifier("email-error")
            }
            Section {
                Button(action: send) {
                    if busy { ProgressView().tint(Theme.accentInk) } else { Text("Send code") }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(busy || !AuthService.looksLikeEmail(email))
                .accessibilityIdentifier("send-code")
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle("Sign in")
        .navigationDestination(item: $sentTo) { CodeStep(email: $0) }
        .onAppear { focused = true }
    }

    private func send() {
        guard AuthService.looksLikeEmail(email), !busy else { return }
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                try await model.auth.requestCode(email: email)
                sentTo = AuthService.normalize(email)
            } catch let e as APIError {
                error = e.userMessage
            } catch {
                self.error = "Couldn't send the code. Please try again."
            }
        }
    }
}

/// Step 2: the 6-digit code from the email.
struct CodeStep: View {
    @Environment(AppModel.self) private var model
    let email: String
    @State private var code = ""
    @State private var busy = false
    @State private var error: String?
    @State private var resent = false
    @FocusState private var focused: Bool

    var body: some View {
        Form {
            Section {
                TextField("123456", text: $code)
                    .textContentType(.oneTimeCode)
                    .keyboardType(.numberPad)
                    .font(.title2.monospacedDigit())
                    .focused($focused)
                    .onChange(of: code) { _, new in
                        let digits = String(new.filter(\.isNumber).prefix(6))
                        if digits != new { code = digits }
                        if AuthService.isCode(digits) { verify() }
                    }
                    .accessibilityLabel("Sign-in code")
                    .accessibilityIdentifier("code")
            } header: {
                Text("Code")
            } footer: {
                Text("We sent a code to \(email). It works once and expires after 10 minutes. Check your spam folder if it doesn't arrive.")
            }
            if let error {
                Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Theme.alert) }
                    .accessibilityIdentifier("code-error")
            }
            // The code signs in by itself at six digits; the button appears only when it can act (a dimmed,
            // disabled button fails the accessibility audit's contrast check).
            if busy || AuthService.isCode(code) {
                Section {
                    Button(action: verify) {
                        if busy { ProgressView().tint(Theme.accentInk) } else { Text("Sign in") }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(busy)
                    .accessibilityIdentifier("verify")
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }
            Section {
                Button(resent ? "New code sent" : "Send a new code", action: resend)
                    .foregroundStyle(busy || resent ? Theme.muted : Theme.accent)
                    .disabled(busy || resent)
                    .listRowBackground(Theme.panel)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle("Enter code")
        .onAppear { focused = true }
    }

    private func verify() {
        guard AuthService.isCode(code), !busy else { return }
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                model.signedIn(try await model.auth.verify(email: email, code: code))
            } catch let e as APIError {
                error = e.userMessage
                code = ""
            } catch {
                self.error = "Couldn't sign in. Please try again."
            }
        }
    }

    private func resend() {
        Task {
            do {
                try await model.auth.requestCode(email: email)
                resent = true; error = nil; code = ""
            } catch let e as APIError {
                error = e.userMessage
            } catch {}
        }
    }
}
