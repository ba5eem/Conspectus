import Foundation

/// Read-only access to events the signed-in person can see (I2). The app never changes an event.
public struct EventsService: Sendable {
    public let api: APIClient
    public init(api: APIClient) { self.api = api }

    private struct List: Decodable { let events: [EventSummary] }
    private struct One: Decodable { let event: EventSummary }
    private struct Alerts: Decodable { let alerts: [EventAlert] }
    private struct Schema: Decodable {
        struct Version: Decodable {
            struct Def: Decodable { let fields: [FieldDef]; let mapping: [String: String]? }
            let definition: Def
        }
        let schema: Version?
    }
    private struct Geofences: Decodable { let geofences: [Geofence] }

    public func list() async throws -> [EventSummary] {
        let r: List = try await api.send("GET", "/api/events")
        return r.events.filter { $0.state != "destroyed" }
    }

    public func event(_ id: String) async throws -> EventSummary {
        let r: One = try await api.send("GET", "/api/events/\(id)")
        return r.event
    }

    public func state(_ id: String) async throws -> LiveState {
        try await api.send("GET", "/api/events/\(id)/state")
    }

    public func alerts(_ id: String) async throws -> [EventAlert] {
        let r: Alerts = try await api.send("GET", "/api/events/\(id)/alerts")
        return r.alerts
    }

    public func schema(_ id: String) async throws -> EventSchema {
        let r: Schema = try await api.send("GET", "/api/events/\(id)/schema")
        return EventSchema(fields: r.schema?.definition.fields ?? [], mapping: r.schema?.definition.mapping ?? [:])
    }

    public func geofences(_ id: String) async throws -> [Geofence] {
        let r: Geofences = try await api.send("GET", "/api/events/\(id)/geofences")
        return r.geofences.filter(\.active)
    }

    /// Groups events for the list: live first, then upcoming (soonest first), then recently ended.
    public static func sections(_ events: [EventSummary]) -> [(title: String, events: [EventSummary])] {
        let live = events.filter { $0.phase == .live }.sorted { $0.startsAt < $1.startsAt }
        let upcoming = events.filter { $0.phase == .upcoming }.sorted { $0.startsAt < $1.startsAt }
        let ended = events.filter { $0.phase == .ended || $0.phase == .failed }.sorted { $0.endsAt > $1.endsAt }
        return [("Live now", live), ("Upcoming", upcoming), ("Ended", ended)].filter { !$0.1.isEmpty }
    }
}
