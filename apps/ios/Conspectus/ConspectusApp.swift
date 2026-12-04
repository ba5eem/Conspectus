import SwiftUI
import ConspectusKit

/// Conspectus for iPhone (ADR 0040): a guest app that does two things only. It lets you watch an event you
/// were invited to, and, if you opt in, share your phone's location to that event's map.
@main
struct ConspectusApp: App {
    @State private var model = AppModel()
    @AppStorage(Settings.appearanceKey) private var appearance = Appearance.system

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .tint(Theme.accent)
                // Set on the windows rather than with preferredColorScheme, so open sheets (Settings) switch too,
                // and "System" really returns to the phone's setting.
                .onAppear { Appearance.apply(appearance) }
                .onChange(of: appearance) { _, a in Appearance.apply(a) }
                .task { await model.restore() }
        }
    }
}
