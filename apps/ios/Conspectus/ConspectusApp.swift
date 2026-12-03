import SwiftUI
import ConspectusKit

/// Conspectus for iPhone (ADR 0040): a guest app that does two things only. It lets you watch an event you
/// were invited to, and, if you opt in, share your phone's location to that event's map.
@main
struct ConspectusApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .tint(Theme.accent)
                .task { await model.restore() }
        }
    }
}
