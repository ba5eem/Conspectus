import MapKit
import SwiftUI
import ConspectusKit

/// What the map shows: an event you were invited to, or a public demo.
enum WatchSource: Hashable {
    case event(EventSummary)
    case demo(DemoScenario)

    var id: String { switch self { case .event(let e): "event-\(e.id)"; case .demo(let d): "demo-\(d.id)" } }
    var title: String { switch self { case .event(let e): e.name; case .demo(let d): d.title } }
    var isDemo: Bool { if case .demo = self { true } else { false } }
}

/// Watching one event or demo: live map, devices and alerts. Read-only.
struct EventView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(Settings.mapStyleKey) private var mapStyle = MapStyleChoice.standard
    let source: WatchSource

    init(event: EventSummary) { source = .event(event) }
    init(demo: DemoScenario) { source = .demo(demo) }

    @State private var state: LiveState?
    @State private var alerts: [EventAlert] = []
    @State private var status: FeedStatus = .connecting
    @State private var updatedAt: Date?
    @State private var schema = EventSchema()
    @State private var fences: [Geofence] = []
    @State private var feed: (any MapFeed)?
    @State private var tracks: [Track] = []
    @State private var demo: DemoDetail?
    @State private var showIntro = true
    @State private var sharing: SharingStatus?
    @State private var showShare = false
    @State private var camera: MapCameraPosition = .automatic
    @State private var framed = false
    @State private var selectedId: String?
    @State private var sheet: Panel?

    enum Panel: String, Identifiable { case devices, alerts, about; var id: String { rawValue } }

    /// The invited event, when watching one (nil for a demo).
    private var event: EventSummary? { if case .event(let e) = source { e } else { nil } }
    private var isLive: Bool { event.map { $0.phase == .live } ?? true }
    private var showsMap: Bool { isLive && status != .notLive && status != .noAccess }

    private var devices: [Device] { state?.devices.filter { !$0.revoked } ?? [] }
    private var selected: Device? { devices.first { $0.deviceId == selectedId } }
    private var currentAlerts: [EventAlert] { alerts.filter(\.isCurrent) }

    var body: some View {
        Group {
            if let event, event.phase == .upcoming {
                NotLiveView(event: event, ended: false)
            } else if let event, status == .notLive || event.phase == .ended || event.phase == .failed {
                NotLiveView(event: event, ended: true)
            } else if source.isDemo && status == .noAccess {
                ContentUnavailableView("Demo not running", systemImage: "pause.circle",
                                       description: Text("This demonstration has been switched off. Try another one, or check back later."))
            } else if status == .noAccess {
                ContentUnavailableView("No longer available", systemImage: "lock",
                                       description: Text("Your invitation to this event was removed, or the event was deleted."))
            } else {
                map
            }
        }
        .navigationTitle(source.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if showsMap {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if source.isDemo {
                        Button { sheet = .about } label: { Image(systemName: "info.circle") }
                            .accessibilityLabel("About this demo")
                            .accessibilityIdentifier("about-demo")
                    }
                    Button { sheet = .devices } label: { Image(systemName: "list.bullet") }
                        .accessibilityLabel("Devices")
                        .accessibilityIdentifier("devices")
                    Button { sheet = .alerts } label: {
                        Image(systemName: currentAlerts.isEmpty ? "bell" : "bell.badge")
                            .symbolRenderingMode(.multicolor)
                    }
                    .accessibilityLabel(currentAlerts.isEmpty ? "Alerts" : "Alerts, \(currentAlerts.count) current")
                    .accessibilityIdentifier("alerts")
                }
            }
        }
        .sheet(item: $sheet) { panel in
            NavigationStack {
                switch panel {
                case .devices: DeviceList(devices: devices) { selectedId = $0; sheet = nil; focus(on: $0) }
                case .alerts: AlertList(alerts: alerts, devices: devices)
                case .about: DemoAbout(title: source.title, description: demo?.description ?? "")
                }
            }
            .presentationDetents([.medium, .large])
        }
        .task(id: source.id) { await start() }
        .task(id: source.id) { await followTracks() }
        .onDisappear { feed?.stop(); feed = nil }
        .onChange(of: scenePhase) { _, phase in
            // No live connection in the background; catch up when the app returns.
            if phase == .active { feed?.start() } else if phase == .background { feed?.stop() }
        }
        .onChange(of: status) { _, s in if s == .signedOut { model.accountDeleted() } }
    }

    private var map: some View {
        Map(position: $camera, selection: $selectedId) {
            ForEach(fences) { fence in
                MapPolygon(coordinates: fence.ring.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) })
                    .foregroundStyle(Theme.accent.opacity(0.12))
                    .stroke(Theme.accent, lineWidth: 1.5)
            }
            ForEach(tracks) { t in
                if t.points.count > 1 {
                    MapPolyline(coordinates: t.points.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) })
                        .stroke(trailColor(t.deviceId).opacity(0.55), lineWidth: 2)
                }
            }
            ForEach(devices.filter { $0.position != nil }) { d in
                Annotation(d.displayName, coordinate: CLLocationCoordinate2D(latitude: d.position!.lat, longitude: d.position!.lon), anchor: .center) {
                    DeviceDot(device: d, selected: d.deviceId == selectedId)
                }
                .tag(d.deviceId)
                .annotationTitles(d.deviceId == selectedId ? .visible : .hidden)
            }
        }
        .mapStyle(mapStyle == .satellite ? .hybrid(pointsOfInterest: .excludingAll) : .standard(pointsOfInterest: .excludingAll))
        .mapControls { MapCompass(); MapScaleView() }
        .accessibilityIdentifier("event-map")
        .safeAreaInset(edge: .top) { StatusBanner(status: status, updatedAt: updatedAt, devices: devices, demo: source.isDemo).padding(.horizontal) }
        .safeAreaInset(edge: .bottom) {
            if let d = selected {
                DeviceCard(device: d, schema: schema) { selectedId = nil }
                    .padding(.horizontal).padding(.bottom, 8)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if source.isDemo && showIntro {
                DemoIntro(starting: demo?.live == false && devices.isEmpty) { showIntro = false }
                    .padding(.horizontal).padding(.bottom, 8)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if let event {
                ShareBar(event: event, status: sharing) { showShare = true }
                    .padding(.horizontal).padding(.bottom, 8)
            }
        }
        .sheet(isPresented: $showShare) {
            if let event, let sharing {
                ShareLocationSheet(event: event, status: sharing, defaultName: defaultName) { Task { await loadSharing() } }
            }
        }
        .task(id: model.sharer.active?.eventId) { await loadSharing() }
        .animation(.snappy, value: selectedId)
    }

    private func start() async {
        let deliver: @MainActor (FeedUpdate) -> Void = { update in
            if let s = update.state { state = s; updatedAt = update.at; if !source.isDemo { frameOnce() } }
            if let a = update.alerts { alerts = a }
            status = update.status
        }
        switch source {
        case .event(let event):
            center(on: event.mapCenter)
            guard event.phase == .live else { return }
            let svc = EventsService(api: model.api)
            async let f = try? svc.schema(event.id)
            async let g = try? svc.geofences(event.id)
            let feed = LiveFeed(api: model.api, eventId: event.id, onUpdate: deliver)
            self.feed = feed
            feed.start()
            schema = await f ?? EventSchema()
            fences = await g ?? []
        case .demo(let scenario):
            let feed = DemoFeed(api: model.api, scenario: scenario.id, onUpdate: deliver)
            self.feed = feed
            feed.start()
            if let d = try? await DemoService(api: model.api).detail(scenario.id) {
                demo = d
                schema = d.schema
                fences = d.geofences
                // Demos keep their own view (the city around the devices), not a fit to the devices.
                center(on: d.center)
            }
        }
    }

    /// Whether this phone can share its location with the event (events only; not demos).
    private func loadSharing() async {
        guard let event, event.phase == .live else { return }
        sharing = try? await LocationService(api: model.api).status(event.id)
    }

    private var defaultName: String {
        if case .signedIn(let u) = model.phase { return String(u.email.split(separator: "@").first ?? "").capitalized }
        return ""
    }

    private func center(on c: MapCenter?) {
        guard let c, let lat = c.lat, let lon = c.lon else { return }
        let span = 360 / pow(2, (c.zoom ?? 11)) * 1.5
        camera = .region(MKCoordinateRegion(center: .init(latitude: lat, longitude: lon), span: .init(latitudeDelta: span, longitudeDelta: span)))
    }

    /// Demo only: device trails for the last 15 minutes, refreshed every 15 seconds.
    private func followTracks() async {
        guard case .demo(let scenario) = source else { return }
        while !Task.isCancelled {
            if scenePhase == .active, let t = try? await DemoService(api: model.api).tracks(scenario.id) { tracks = t }
            try? await Task.sleep(for: .seconds(15))
        }
    }

    private func trailColor(_ id: String) -> Color {
        devices.first { $0.deviceId == id }?.color.flatMap(Color.init(hex:)) ?? Theme.device
    }

    /// Fits the map to the devices the first time positions arrive.
    private func frameOnce() {
        guard !framed else { return }
        let pts = devices.compactMap(\.position)
        guard !pts.isEmpty else { return }
        framed = true
        let lats = pts.map(\.lat), lons = pts.map(\.lon)
        let span = max(0.01, (lats.max()! - lats.min()!) * 1.4, (lons.max()! - lons.min()!) * 1.4)
        camera = .region(MKCoordinateRegion(center: .init(latitude: (lats.max()! + lats.min()!) / 2, longitude: (lons.max()! + lons.min()!) / 2),
                                            span: .init(latitudeDelta: span, longitudeDelta: span)))
    }

    private func focus(on id: String) {
        guard let p = devices.first(where: { $0.deviceId == id })?.position else { return }
        withAnimation { camera = .region(MKCoordinateRegion(center: .init(latitude: p.lat, longitude: p.lon), latitudinalMeters: 1500, longitudinalMeters: 1500)) }
    }
}

// MARK: Pieces

/// The map marker: the device's colour (or the default), greyed when it hasn't reported recently.
struct DeviceDot: View {
    let device: Device
    let selected: Bool
    var body: some View {
        Circle()
            .fill(device.online ? (device.color.flatMap(Color.init(hex:)) ?? Theme.device) : Theme.muted)
            .frame(width: selected ? 22 : 16, height: selected ? 22 : 16)
            .overlay(Circle().stroke(.white, lineWidth: 2))
            .shadow(color: .black.opacity(0.25), radius: 2, y: 1)
            .frame(width: 44, height: 44) // a comfortable tap target around the small dot
            .contentShape(Circle())
            .accessibilityLabel("\(device.displayName), \(device.online ? "reporting" : "not reporting")")
    }
}

private struct StatusBanner: View {
    let status: FeedStatus
    let updatedAt: Date?
    let devices: [Device]
    var demo = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 5)) { ctx in
            HStack(spacing: 8) {
                Circle().fill(color).frame(width: 8, height: 8)
                Text(text(now: ctx.date)).font(.footnote.weight(.medium))
                Spacer(minLength: 4)
                Text("\(devices.filter(\.online).count)/\(devices.count) reporting").font(.footnote).foregroundStyle(Theme.muted)
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(.regularMaterial, in: .capsule)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("feed-status")
        }
    }

    private var color: Color {
        switch status {
        case .live: Theme.accent
        case .polling where demo: Theme.accent
        case .polling, .connecting: .orange
        default: Theme.alert
        }
    }

    private func text(now: Date) -> String {
        switch status {
        case .connecting: "Connecting…"
        case .live: "Live"
        case .polling where demo: "Demo · simulated · \(Freshness.ago(updatedAt, now: now))"
        case .polling: "Updating every few seconds · \(Freshness.ago(updatedAt, now: now))"
        case .offline(let since): "Offline · showing data from \(Freshness.ago(since, now: now))"
        case .notLive: "Event not live"
        case .noAccess: "No access"
        case .signedOut: "Signed out"
        }
    }
}

private struct DeviceCard: View {
    let device: Device
    let schema: EventSchema
    let close: () -> Void
    private var fields: [String: FieldDef] { schema.byName }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                DeviceDot(device: device, selected: false)
                VStack(alignment: .leading, spacing: 1) {
                    Text(device.displayName).font(.headline)
                    TimelineView(.periodic(from: .now, by: 5)) { ctx in
                        Text("\(device.online ? "Reporting" : "Not reporting") · \(Freshness.ago(device.lastSeen, now: ctx.date))")
                            .font(.caption).foregroundStyle(device.online ? Theme.muted : Theme.alert)
                    }
                }
                Spacer()
                Button(action: close) { Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Theme.muted) }
                    .accessibilityLabel("Close")
            }
            let readings = schema.readings(device.values)
            if readings.isEmpty {
                Text("No readings yet.").font(.subheadline).foregroundStyle(Theme.muted)
            } else {
                Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                    ForEach(readings.prefix(8), id: \.key) { k, v in
                        GridRow {
                            Text(Reading.label(k, fields: fields)).font(.subheadline).foregroundStyle(Theme.muted)
                            Text(Reading.value(v, unit: fields[k]?.unit)).font(.subheadline.monospacedDigit()).foregroundStyle(Theme.text)
                        }
                    }
                }
                if readings.count > 8 { Text("+\(readings.count - 8) more readings").font(.caption).foregroundStyle(Theme.muted) }
            }
        }
        .padding(14)
        .background(.regularMaterial, in: .rect(cornerRadius: 16))
        .accessibilityIdentifier("device-card")
    }
}

private struct DeviceList: View {
    let devices: [Device]
    let pick: (String) -> Void

    var body: some View {
        List(devices.sorted { ($0.online ? 0 : 1, $0.displayName) < ($1.online ? 0 : 1, $1.displayName) }) { d in
            Button { pick(d.deviceId) } label: {
                HStack {
                    DeviceDot(device: d, selected: false)
                    VStack(alignment: .leading) {
                        Text(d.displayName).foregroundStyle(Theme.text)
                        Text(Freshness.ago(d.lastSeen)).font(.caption).foregroundStyle(Theme.muted)
                    }
                    .fixedSize(horizontal: false, vertical: true) // wrap rather than clip at large text sizes
                    Spacer()
                    if d.position == nil { Text("No position").font(.caption).foregroundStyle(Theme.muted) }
                }
            }
            .disabled(d.position == nil)
            .listRowBackground(Theme.panel)
        }
        .overlay { if devices.isEmpty { ContentUnavailableView("No devices yet", systemImage: "sensor") } }
        // Solid backgrounds: grey text on the glass sheet over the map is too faint to read.
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle("Devices (\(devices.count))")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct AlertList: View {
    let alerts: [EventAlert]
    let devices: [Device]

    var body: some View {
        List {
            let current = alerts.filter(\.isCurrent), past = alerts.filter { !$0.isCurrent }
            if !current.isEmpty { Section("Current") { ForEach(current) { AlertRow(alert: $0, devices: devices).listRowBackground(Theme.panel) } } }
            if !past.isEmpty { Section("Earlier") { ForEach(past.prefix(50)) { AlertRow(alert: $0, devices: devices).listRowBackground(Theme.panel) } } }
        }
        .overlay { if alerts.isEmpty { ContentUnavailableView("No alerts", systemImage: "bell.slash") } }
        // Solid backgrounds: grey text on the glass sheet over the map is too faint to read.
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle("Alerts")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct AlertRow: View {
    let alert: EventAlert
    let devices: [Device]
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: alert.severity == "critical" ? "exclamationmark.octagon.fill" : alert.severity == "info" ? "info.circle.fill" : "exclamationmark.triangle.fill")
                .foregroundStyle(alert.severity == "info" ? Theme.device : alert.severity == "critical" ? Theme.alert : .orange)
                .accessibilityLabel(alert.severity)
            VStack(alignment: .leading, spacing: 2) {
                Text(alert.message ?? alert.kind.capitalized).font(.subheadline)
                Text("\(devices.first { $0.deviceId == alert.deviceId }?.displayName ?? alert.deviceId) · \(alert.createdAt.formatted(date: .omitted, time: .shortened))\(alert.status == "acknowledged" ? " · acknowledged" : "")")
                    .font(.caption).foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The first thing you see in a demo: what you're looking at, and how to explore it.
private struct DemoIntro: View {
    let starting: Bool
    let close: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label(starting ? "Starting up" : "This is a demo", systemImage: starting ? "hourglass" : "sparkles")
                    .font(.headline)
                Spacer()
                Button(action: close) { Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Theme.muted) }
                    .accessibilityLabel("Close")
                    .accessibilityIdentifier("demo-intro-close")
            }
            Text(starting
                 ? "The simulated devices are getting ready. They appear on the map within a minute or two."
                 : "These devices are simulated, but their readings travel through Conspectus exactly like a real event's. Tap a dot to see its readings, the list for every device, and the bell for alerts.")
                .font(.subheadline).foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .background(.regularMaterial, in: .rect(cornerRadius: 16))
        .accessibilityIdentifier("demo-intro")
    }
}

private struct DemoAbout: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    let description: String
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(description).font(.body)
                Text("How the demo works").font(.headline)
                Text("Each simulated device sends a reading every 10 seconds. The readings go through the same pipeline as a real event's: they are checked against the event's schema, stored, placed on the map, and tested against its zones and alert rules.")
                    .foregroundStyle(Theme.muted)
                Text("When someone invites you to a real event, you watch it the same way. If they allow it, you can also share your phone's location to the event's map.")
                    .foregroundStyle(Theme.muted)
            }
            .padding()
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button { dismiss() } label: { Text("Done").foregroundStyle(Theme.text) } } }
    }
}

private struct NotLiveView: View {
    let event: EventSummary
    let ended: Bool
    var body: some View {
        ContentUnavailableView {
            Label(ended ? "This event has ended" : "Not started yet", systemImage: ended ? "flag.checkered" : "clock")
        } description: {
            if ended {
                Text("Its live data is no longer available here.")
            } else {
                Text("It starts \(event.startsAt.formatted(date: .abbreviated, time: .shortened)). The map appears here once it's live.")
            }
        }
        .background(Theme.bg)
    }
}

extension Color {
    /// `#rrggbb` from the API.
    init?(hex: String) {
        let s = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
        self.init(red: Double(v >> 16 & 255) / 255, green: Double(v >> 8 & 255) / 255, blue: Double(v & 255) / 255)
    }
}
