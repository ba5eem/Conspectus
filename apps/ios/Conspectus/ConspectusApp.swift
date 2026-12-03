import SwiftUI
import ConspectusKit

/// Conspectus for iPhone (ADR 0040): a guest app that does two things only. It lets you watch an event you
/// were invited to, and, if you opt in, share your phone's location to that event's map.
@main
struct ConspectusApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
                .tint(Theme.accent)
        }
    }
}
