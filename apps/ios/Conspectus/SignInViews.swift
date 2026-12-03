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
                TextField("you@example.org", text: $email)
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
                    HStack { Spacer(); if busy { ProgressView() } else { Text("Send code").bold() }; Spacer() }
                }
                .disabled(busy || !AuthService.looksLikeEmail(email))
                .accessibilityIdentifier("send-code")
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
            Section {
                Button(action: verify) {
                    HStack { Spacer(); if busy { ProgressView() } else { Text("Sign in").bold() }; Spacer() }
                }
                .disabled(busy || !AuthService.isCode(code))
                .accessibilityIdentifier("verify")
                Button(resent ? "New code sent" : "Send a new code", action: resend)
                    .disabled(busy || resent)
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
