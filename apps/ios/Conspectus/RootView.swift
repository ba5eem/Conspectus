import SwiftUI
import ConspectusKit

/// First screen. In I0 this is the welcome shell; sign-in arrives in I1.
struct RootView: View {
    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            VStack(spacing: 28) {
                Spacer()
                Logo(size: 96)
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
                .background(Theme.panel, in: .rect(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(Theme.border))
                Spacer()
                Button("Sign in with email") {}
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(true)
                    .accessibilityHint("Coming soon")
                Text(Server.production.baseURL.host() ?? "")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
            }
            .padding(24)
            .frame(maxWidth: 520)
        }
    }
}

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

#Preview("Light") { RootView() }
#Preview("Dark") { RootView().preferredColorScheme(.dark) }
