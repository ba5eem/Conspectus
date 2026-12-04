import SwiftUI
import ConspectusKit

/// Signed-in home: the events you can watch, grouped into live, upcoming and ended.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    let user: User
    @State private var showSettings = false
    @State private var catalog = DemoCatalog()
    @State private var events: [EventSummary]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let a = model.sharer.active {
                    Section { SharingNow(active: a, lastSent: model.sharer.lastSent, pending: model.sharer.pending, showEvent: true) }
                        .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                }
                if let error {
                    Section { Label(error, systemImage: "wifi.exclamationmark").foregroundStyle(Theme.alert) }
                }
                if events?.isEmpty == true {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Label("No invitations yet", systemImage: "envelope.open").font(.headline)
                            Text("When someone invites \(user.email) to an event, it appears here. Pull down to check again. Meanwhile, try a demo below.")
                                .font(.subheadline).foregroundStyle(Theme.muted)
                        }
                        .padding(.vertical, 4)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("no-events")
                    }
                }
                if let events {
                    ForEach(EventsService.sections(events), id: \.title) { section in
                        Section(section.title) {
                            ForEach(section.events) { ev in
                                NavigationLink(value: ev) { EventRow(event: ev) }
                                    .accessibilityIdentifier("event-\(ev.name)")
                            }
                        }
                    }
                }
                if events != nil || error != nil {
                    Section {
                        DemoRows(catalog: catalog)
                    } header: {
                        Text("Try a demo")
                    } footer: {
                        Text("Simulated devices with live readings, so you can see how watching an event works.")
                    }
                }
            }
            .overlay { if events == nil && error == nil { ProgressView() } }
            .scrollContentBackground(.hidden)
            .background(Theme.bg)
            .refreshable { async let a: Void = load(); async let b: Void = catalog.load(model.api); _ = await (a, b) }
            .navigationTitle("Events")
            .navigationDestination(for: EventSummary.self) { EventView(event: $0) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showSettings = true } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel("Settings")
                        .accessibilityIdentifier("settings")
                }
            }
            .sheet(isPresented: $showSettings) { SettingsView(user: user) }
            .task { async let a: Void = load(); async let b: Void = catalog.load(model.api); _ = await (a, b) }
        }
    }

    private func load() async {
        do {
            events = try await EventsService(api: model.api).list()
            error = nil
        } catch let e as APIError {
            if e.status == 401 { model.accountDeleted(); return }
            error = e.userMessage
        } catch {
            self.error = "Couldn't load your events."
        }
    }
}

private struct EventRow: View {
    let event: EventSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(event.name).font(.headline).foregroundStyle(Theme.text)
                Spacer()
                PhaseBadge(event: event)
            }
            Text(when).font(.subheadline).foregroundStyle(Theme.muted)
            if event.role != "observer" {
                Text(event.role == "owner" ? "Your event" : "You're a \(event.role)").font(.caption).foregroundStyle(Theme.muted)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var when: String {
        let tz = event.timezone.flatMap(TimeZone.init(identifier:)) ?? .current
        var style = Date.IntervalFormatStyle(date: .abbreviated, time: .shortened)
        style.timeZone = tz
        let range = (event.startsAt..<max(event.endsAt, event.startsAt)).formatted(style)
        // Times are in the event's time zone; say which when it isn't the phone's.
        guard tz.secondsFromGMT(for: event.startsAt) != TimeZone.current.secondsFromGMT(for: event.startsAt) else { return range }
        return "\(range) \(tz.abbreviation(for: event.startsAt) ?? tz.identifier)"
    }
}

struct PhaseBadge: View {
    let event: EventSummary
    var body: some View {
        let (text, color): (String, Color) = switch event.phase {
        case .live: (event.isCollecting ? "Live" : "Wrapping up", Theme.accent)
        case .upcoming: ("Upcoming", Theme.muted)
        case .ended: ("Ended", Theme.muted)
        case .failed: ("Unavailable", Theme.alert)
        }
        Text(text)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .foregroundStyle(color)
            .background(color.opacity(0.14), in: .capsule)
    }
}
