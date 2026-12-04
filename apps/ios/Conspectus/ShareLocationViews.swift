import SwiftUI
import ConspectusKit

/// The bar at the bottom of an event's map: offer to share, or show that this phone is sharing (I3).
struct ShareBar: View {
    @Environment(AppModel.self) private var model
    let event: EventSummary
    let status: SharingStatus?
    let ask: () -> Void

    var body: some View {
        let sharer = model.sharer
        if sharer.isSharing(event.id), let a = sharer.active {
            SharingNow(active: a, lastSent: sharer.lastSent, pending: sharer.pending)
        } else if case .stopped(let text) = sharer.problem {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "location.slash").foregroundStyle(Theme.muted).accessibilityHidden(true)
                Text(text).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button { sharer.clearProblem() } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.muted) }
                    .accessibilityLabel("Dismiss")
            }
            .padding(12)
            .background(.regularMaterial, in: .rect(cornerRadius: 14))
            .accessibilityIdentifier("sharing-stopped")
        } else if status?.available == true {
            Button(action: ask) {
                Label("Share my location", systemImage: "location.circle")
                    .font(.headline)
                    .foregroundStyle(Theme.accentInk) // white on the dark theme's bright teal is too faint
                    .frame(maxWidth: .infinity, minHeight: 46)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .accessibilityIdentifier("share-location")
        }
    }
}

/// Always visible while sharing: who you appear as, how fresh, and one tap to stop.
struct SharingNow: View {
    @Environment(AppModel.self) private var model
    let active: LocationSharer.Active
    let lastSent: Date?
    let pending: Int
    var showEvent = false

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "location.fill")
                .foregroundStyle(Theme.accentInk)
                .padding(7)
                .background(Theme.accent, in: .circle)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(showEvent ? "Sharing with \(active.eventName)" : "Sharing your location as \(active.name)")
                    .font(.subheadline.weight(.semibold)).lineLimit(2)
                TimelineView(.periodic(from: .now, by: 5)) { ctx in
                    Text(detail(now: ctx.date)).font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 4)
            Button("Stop") { Task { await model.sharer.stop() } }
                .buttonStyle(.bordered)
                .tint(Theme.alert)
                .accessibilityIdentifier("stop-sharing")
        }
        .padding(10)
        .background(.regularMaterial, in: .rect(cornerRadius: 14))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("sharing-now")
    }

    private func detail(now: Date) -> String {
        let sent = lastSent.map { "Sent \(Freshness.ago($0, now: now).lowercased())" } ?? "Waiting for your first position"
        let queued = pending > 1 ? " · \(pending) waiting to send" : ""
        return "\(sent)\(queued) · every \(active.interval) s"
    }
}

/// Opt in: what is shared, with whom, and for how long; the name to appear as.
struct ShareLocationSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let event: EventSummary
    let status: SharingStatus
    let defaultName: String
    let started: () -> Void
    @State private var name = ""
    @State private var busy = false
    @State private var error: String?
    @State private var denied = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Point(symbol: "map", text: "You appear on this event's map as a device, with the name below. The organiser and everyone invited to the event can see it.")
                    Point(symbol: "timer", text: "Your phone sends its position every \(status.intervalSeconds) seconds while the event is live, including when the app is in the background or the phone is locked.")
                    Point(symbol: "hand.raised", text: "Stop at any time. Sharing also stops when the event ends, or if the organiser turns it off.")
                    Point(symbol: "archivebox", text: "Positions you've already shared stay with the event until it is deleted.")
                }
                Section {
                    TextField("Your name on the map", text: $name)
                        .textInputAutocapitalization(.words)
                        .accessibilityIdentifier("share-name")
                } header: {
                    Text("Appear as")
                } footer: {
                    Text("Shared only with \(event.name).")
                }
                if denied {
                    Section {
                        Label("Location access is off for Conspectus.", systemImage: "location.slash").foregroundStyle(Theme.alert)
                        Button("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
                    } footer: {
                        Text("Allow location access \"While Using the App\" in Settings, then try again.")
                    }
                }
                if let error {
                    Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Theme.alert) }
                }
            }
            .navigationTitle("Share my location")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button { dismiss() } label: { Text("Cancel").foregroundStyle(Theme.text) } } // accent on the grey glass pill is too faint
            }
            .safeAreaInset(edge: .bottom) {
                Button(action: start) {
                    if busy { ProgressView().tint(Theme.accentInk) } else { Text("Start sharing") }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty)
                .padding()
                .background(.bar)
                .accessibilityIdentifier("start-sharing")
            }
            .onAppear { if name.isEmpty { name = status.name ?? defaultName } }
        }
    }

    private func start() {
        busy = true; error = nil; denied = false
        Task {
            defer { busy = false }
            do {
                try await model.sharer.start(event: event, name: name.trimmingCharacters(in: .whitespaces))
                started()
                dismiss()
            } catch SharingError.permissionDenied {
                denied = true
            } catch let e as APIError {
                error = e.userMessage
            } catch {
                self.error = "Couldn't start sharing. Please try again."
            }
        }
    }
}

private struct Point: View {
    let symbol: String
    let text: String
    var body: some View {
        Label { Text(text).font(.subheadline) } icon: { Image(systemName: symbol).foregroundStyle(Theme.accent) }
    }
}
