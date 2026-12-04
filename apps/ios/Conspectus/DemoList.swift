import SwiftUI
import ConspectusKit

/// Loads the public demos (the same ones as the website's demo page).
@MainActor @Observable
final class DemoCatalog {
    private(set) var scenarios: [DemoScenario]?
    private(set) var failed = false

    func load(_ api: APIClient) async {
        do { scenarios = try await DemoService(api: api).scenarios(); failed = false } catch { failed = scenarios == nil }
    }
}

/// Demo rows for a List section.
struct DemoRows: View {
    let catalog: DemoCatalog

    var body: some View {
        if let list = catalog.scenarios {
            if list.isEmpty {
                Text("No demos are running right now.").font(.body).foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(list) { s in
                NavigationLink { EventView(demo: s) } label: { DemoRow(scenario: s) }
                    .accessibilityIdentifier("demo-\(s.id)")
            }
        } else if catalog.failed {
            Label("Couldn't load the demos.", systemImage: "wifi.exclamationmark").foregroundStyle(Theme.muted)
        } else {
            HStack { Spacer(); ProgressView(); Spacer() }
        }
    }
}

private struct DemoRow: View {
    let scenario: DemoScenario
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(scenario.title).font(.headline).foregroundStyle(Theme.text)
                Spacer()
                Text(scenario.isLive ? "Live" : "Starting")
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .foregroundStyle(scenario.isLive ? Theme.accent : Theme.muted)
                    .background((scenario.isLive ? Theme.accent : Theme.muted).opacity(0.14), in: .capsule)
            }
            Text(scenario.description).font(.subheadline).foregroundStyle(Theme.muted).lineLimit(3)
            Text("\(scenario.devices) simulated devices").font(.caption).foregroundStyle(Theme.muted)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

/// The demo list on its own screen (from the welcome screen, signed out).
struct DemoListView: View {
    @Environment(AppModel.self) private var model
    @State private var catalog = DemoCatalog()

    var body: some View {
        List {
            Section {
                DemoRows(catalog: catalog)
            } footer: {
                Text("Simulated devices send live readings, so you can see how watching an event works before you're invited to one. No account needed.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle("Try a demo")
        .refreshable { await catalog.load(model.api) }
        .task { await catalog.load(model.api) }
    }
}
