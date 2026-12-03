import SwiftUI
import ConspectusKit

/// Signed-in home: the events you can watch, grouped into live, upcoming and ended.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    let user: User
    @State private var showAccount = false
    @State private var events: [EventSummary]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Section { Label(error, systemImage: "wifi.exclamationmark").foregroundStyle(Theme.alert) }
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
            }
            .overlay {
                if events == nil && error == nil {
                    ProgressView()
                } else if events?.isEmpty == true {
                    ContentUnavailableView {
                        Label("No events yet", systemImage: "map")
                    } description: {
                        Text("When someone invites \(user.email) to an event, it appears here. Pull down to check again.")
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg)
            .refreshable { await load() }
            .navigationTitle("Events")
            .navigationDestination(for: EventSummary.self) { EventView(event: $0) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showAccount = true } label: { Image(systemName: "person.crop.circle") }
                        .accessibilityLabel("Account")
                        .accessibilityIdentifier("account")
                }
            }
            .sheet(isPresented: $showAccount) { AccountView(user: user) }
            .task { await load() }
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

extension EventSummary: Hashable {
    public func hash(into h: inout Hasher) { h.combine(id) }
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
