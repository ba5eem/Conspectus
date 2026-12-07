import SwiftUI
import ConspectusKit

/// Decides what to show: a launch screen while the stored session is checked, the welcome and sign-in flow,
/// or the signed-in home.
struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        switch model.phase {
        case .loading:
            ZStack { Theme.bg.ignoresSafeArea(); Logo(size: 72) }
        case .reconnecting:
            ReconnectingView()
        case .signedOut:
            NavigationStack { WelcomeView() }
        case .signedIn(let user):
            HomeView(user: user)
        }
    }
}

/// Shown when a session is stored but the server can't be reached yet and no account is remembered (#76).
/// Nothing on the phone is cleared meanwhile, including locations waiting to be sent.
struct ReconnectingView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            VStack(spacing: 16) {
                Logo(size: 72)
                Text("Can't reach Conspectus")
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.text)
                Text("You're still signed in, and anything waiting to be sent is kept on this phone. We'll keep trying.")
                    .font(.body)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                Button("Try again") { model.retryNow() }
                    .buttonStyle(.borderedProminent)
            }
            .padding(32)
        }
    }
}

struct WelcomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showSettings = false

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 28) {
                    Logo(size: 96).padding(.top, 48)
                    VStack(spacing: 10) {
                        Text("Conspectus")
                            .font(.largeTitle.weight(.semibold))
                            .foregroundStyle(Theme.text)
                        Text("Watch research events you've been invited to, live on the map.")
                            .font(.body)
                            .foregroundStyle(Theme.muted)
                            .multilineTextAlignment(.center)
                    }
                    VStack(alignment: .leading, spacing: 14) {
                        Feature(symbol: "map", title: "Watch live", detail: "See devices move and readings arrive as they happen.")
                        Feature(symbol: "location.circle", title: "Share your location, if you choose",
                                detail: "Appear on the event's map as a device. Opt in or out at any time.")
                    }
                    .padding(18)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.panel, in: .rect(cornerRadius: 16))
                    .overlay(RoundedRectangle(cornerRadius: 16).stroke(Theme.border))
                }
                .padding(24)
                .frame(maxWidth: 520)
                .frame(maxWidth: .infinity)
                // At accessibility text sizes the actions scroll with the content, so nothing overlaps.
                if typeSize.isAccessibilitySize { actions.padding(.bottom, 24) }
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .safeAreaInset(edge: .bottom) {
            if !typeSize.isAccessibilitySize { actions.background(Theme.bg) }
        }
        .overlay(alignment: .topTrailing) {
            settingsButton
        }
        .sheet(isPresented: $showSettings) { SettingsView(user: nil) }
        .toolbar(.hidden, for: .navigationBar)
    }

    private var actions: some View {
            VStack(spacing: 10) {
                NavigationLink("Sign in with email") { EmailStep() }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("sign-in")
                Text("Use the email address your invitation was sent to.")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                NavigationLink { DemoListView() } label: {
                    Label("Try a demo, no account needed", systemImage: "play.circle")
                        .font(.headline)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true) // wraps at large text sizes instead of clipping
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityIdentifier("try-demo")
                #if DEBUG
                ServerPicker()
                #endif
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 12)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
    }

    private var settingsButton: some View {
        Button { showSettings = true } label: {
            Image(systemName: "gearshape").font(.title3).foregroundStyle(Theme.muted).frame(width: 44, height: 44)
        }
        .accessibilityLabel("Settings")
        .accessibilityIdentifier("welcome-settings")
        .padding(.trailing, 8)
    }
}

#if DEBUG
/// Debug builds only: switch between production and the local development stack.
private struct ServerPicker: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        Menu {
            ForEach(Server.allCases, id: \.self) { s in
                Button { model.use(s) } label: { Label(s.label, systemImage: s == model.server ? "checkmark" : "") }
            }
        } label: {
            Text("Server: \(model.server.baseURL.host() ?? "")").font(.caption2).foregroundStyle(Theme.muted)
        }
        .accessibilityIdentifier("server-picker")
    }
}
#endif

private struct Feature: View {
    let symbol: String
    let title: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: symbol)
                .font(.title2)
                .foregroundStyle(Theme.accent)
                .frame(width: 30)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline).foregroundStyle(Theme.text)
                Text(detail).font(.subheadline).foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

#Preview("Light") { NavigationStack { WelcomeView() }.environment(AppModel()) }
#Preview("Dark") { NavigationStack { WelcomeView() }.environment(AppModel()).preferredColorScheme(.dark) }
