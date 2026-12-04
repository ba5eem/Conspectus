import Foundation

/// A public demo scenario (ADR 0021): simulated devices sending real telemetry through the platform.
/// Anyone can watch, signed in or not. Same data as the website's demo page.
public struct DemoScenario: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let title: String
    public let description: String
    public let devices: Int
    public let available: Bool
    /// "live", "starting" or "offline".
    public let status: String

    public var isLive: Bool { status == "live" }
}

/// Everything about one demo that doesn't change while you watch: map centre, fields and the zones.
public struct DemoDetail: Sendable, Equatable {
    public let scenario: DemoScenario.ID
    public let title: String
    public let description: String
    public let center: MapCenter
    public let schema: EventSchema
    public let geofences: [Geofence]
    public let live: Bool
}

/// A device's recent path (oldest first), for trails on the demo map.
public struct Track: Sendable, Equatable, Identifiable {
    public let deviceId: String
    public let points: [(lat: Double, lon: Double)]
    public var id: String { deviceId }
    public static func == (a: Track, b: Track) -> Bool {
        a.deviceId == b.deviceId && a.points.count == b.points.count && a.points.last?.lat == b.points.last?.lat && a.points.last?.lon == b.points.last?.lon
    }
}

/// Read-only access to the public demo (`/api/demo`). Needs no sign-in.
public struct DemoService: Sendable {
    public let api: APIClient
    public init(api: APIClient) { self.api = api }

    private struct List: Decodable { let enabled: Bool; let scenarios: [DemoScenario] }
    private struct Detail: Decodable {
        struct Scenario: Decodable { let id: String; let title: String; let description: String; let center: MapCenter; let fields: [FieldDef] }
        struct Fence: Decodable { let name: String; let geometry: Geofence.Geometry }
        let scenario: Scenario
        let status: String
        let geofences: [Fence]
    }
    private struct State: Decodable {
        struct DemoAlert: Decodable { let kind: String; let deviceId: String; let measuredAt: Date?; let message: String? }
        let devices: [Device]
        let counts: LiveCounts?
        let alerts: [DemoAlert]
    }
    private struct Tracks: Decodable {
        struct One: Decodable { let deviceId: String; let points: [[Double]] }
        let devices: [One]
    }

    /// The scenarios switched on by the platform admin (starting or live). Empty when the demo is off.
    public func scenarios() async throws -> [DemoScenario] {
        let r: List = try await api.send("GET", "/api/demo")
        return r.enabled ? r.scenarios.filter(\.available) : []
    }

    public func detail(_ id: String) async throws -> DemoDetail {
        let r: Detail = try await api.send("GET", "/api/demo/\(id)")
        // The demo's position fields are named latitude/longitude, and come back in the readings.
        let schema = EventSchema(fields: r.scenario.fields, mapping: ["latitude": "latitude", "longitude": "longitude"])
        let fences = r.geofences.map { Geofence(id: $0.name, name: $0.name, active: true, geometry: $0.geometry) }
        return DemoDetail(scenario: r.scenario.id, title: r.scenario.title, description: r.scenario.description,
                          center: r.scenario.center, schema: schema, geofences: fences, live: r.status == "live")
    }

    /// Current map state and the latest alerts. Alerts from the last two minutes count as current.
    public func state(_ id: String, now: Date = Date()) async throws -> (LiveState, [EventAlert]) {
        let r: State = try await api.send("GET", "/api/demo/\(id)/state")
        let alerts = r.alerts.enumerated().map { i, a in
            let at = a.measuredAt ?? now
            return EventAlert(id: r.alerts.count - i, kind: a.kind, deviceId: a.deviceId, message: a.message,
                              severity: "warning", status: now.timeIntervalSince(at) < 120 ? "open" : "resolved",
                              historical: false, createdAt: at, measuredAt: a.measuredAt)
        }
        return (LiveState(devices: r.devices, counts: r.counts), alerts)
    }

    public func tracks(_ id: String, minutes: Int = 15) async throws -> [Track] {
        let r: Tracks = try await api.send("GET", "/api/demo/\(id)/tracks?minutes=\(minutes)")
        return r.devices.map { d in Track(deviceId: d.deviceId, points: d.points.compactMap { $0.count >= 3 ? (lat: $0[1], lon: $0[2]) : nil }) }
    }
}

/// Keeps a demo map current by polling (the demo has no live push). Readings arrive every 10 seconds.
@MainActor
public final class DemoFeed: MapFeed {
    private let service: DemoService
    private let scenario: String
    private let pollEvery: Duration
    private let onUpdate: @MainActor (FeedUpdate) -> Void
    private var task: Task<Void, Never>?
    private var lastSuccess: Date?
    private var offlineSince: Date?

    public init(api: APIClient, scenario: String, pollEvery: Duration = .seconds(5), onUpdate: @escaping @MainActor (FeedUpdate) -> Void) {
        service = DemoService(api: api)
        self.scenario = scenario
        self.pollEvery = pollEvery
        self.onUpdate = onUpdate
    }

    public func start() {
        task?.cancel()
        task = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                await self.refresh()
                try? await Task.sleep(for: self.pollEvery)
            }
        }
    }

    public func stop() { task?.cancel(); task = nil }

    public func refresh() async {
        do {
            let (state, alerts) = try await service.state(scenario)
            lastSuccess = Date(); offlineSince = nil
            onUpdate(FeedUpdate(state: state, alerts: alerts, status: .polling, at: Date()))
        } catch let e as APIError where e.status == 404 {
            onUpdate(FeedUpdate(state: nil, alerts: nil, status: .noAccess, at: Date()))
            stop()
        } catch {
            if offlineSince == nil { offlineSince = lastSuccess ?? Date() }
            onUpdate(FeedUpdate(state: nil, alerts: nil, status: .offline(since: offlineSince!), at: Date()))
        }
    }
}
