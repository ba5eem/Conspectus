import Foundation
import Testing
@testable import ConspectusKit

private let eventJSON = #"""
{"id":"e1","name":"Lagoon survey","description":null,"state":"active","role":"observer","timezone":"Europe/Rome",
 "startsAt":"2026-12-04T08:00:00.000Z","endsAt":"2026-12-05T08:00:00Z","expectedIntervalSeconds":30,
 "mapCenter":{"lat":45.4,"lon":12.2,"zoom":11},"slug":"lagoon","tier":"free","extra":{"ignored":true}}
"""#

private let stateJSON = #"""
{"event":{"id":"e1"},"counts":{"accepted":42,"pending":0,"rejected":1,"alerts":2},
 "devices":[{"deviceId":"boat-1","name":"Boat 1","revoked":false,"position":{"lat":45.41,"lon":12.25,"source":"telemetry"},
   "lastMeasuredAt":"2026-12-04T09:00:00.123Z","lastReceivedAt":"2026-12-04T09:00:01.5Z","values":{"temp":21.5,"status":"ok","pump":true,"n":3,"x":null,"arr":[1]},
   "messageCount":10,"lateCount":0,"online":true,"expectedIntervalSeconds":30,"groupIds":[],"simulated":false,"icon":null,"color":"#2a78d6"},
  {"deviceId":"buoy","name":null,"revoked":false,"position":null,"lastMeasuredAt":null,"lastReceivedAt":null,"values":{},
   "messageCount":0,"lateCount":0,"online":false,"expectedIntervalSeconds":null,"groupIds":[],"simulated":true,"icon":null,"color":null}],
 "groups":[]}
"""#

extension NetworkTests {
@Suite("Events")
struct EventsTests {
    @Test func decodesEventsAndHidesDestroyed() async throws {
        StubProtocol.reset(["GET /api/events": (200, #"{"events":[\#(eventJSON),{"id":"e2","name":"Old","description":"x","state":"destroyed","role":"owner","timezone":null,"startsAt":"2026-01-01T00:00:00Z","endsAt":"2026-01-02T00:00:00Z","expectedIntervalSeconds":null,"mapCenter":null}],"capacity":{}}"#)])
        let events = try await EventsService(api: stubbedClient(token: "t")).list()
        #expect(events.map(\.id) == ["e1"])
        #expect(events[0].phase == .live)
        #expect(events[0].mapCenter?.lat == 45.4)
        #expect(events[0].startsAt == ISO8601DateFormatter().date(from: "2026-12-04T08:00:00Z"))
    }

    @Test func decodesLiveState() async throws {
        StubProtocol.reset(["GET /api/events/e1/state": (200, stateJSON)])
        let s = try await EventsService(api: stubbedClient(token: "t")).state("e1")
        #expect(s.devices.count == 2)
        let d = s.devices[0]
        #expect(d.displayName == "Boat 1")
        #expect(d.values["temp"] == .number(21.5))
        #expect(d.values["pump"] == .bool(true))
        #expect(d.values["x"] == .null)
        #expect(d.values["arr"] == .other)
        #expect(s.devices[1].displayName == "buoy")
        #expect(s.devices[1].position == nil)
        #expect(s.counts?.accepted == 42)
    }

    @Test func decodesSchemaFieldsAndGeofences() async throws {
        StubProtocol.reset([
            "GET /api/events/e1/schema": (200, #"{"schema":{"version":2,"definition":{"fields":[{"name":"temp","label":"Water temperature","type":"number","unit":"°C","required":false}],"mapping":{}}}}"#),
            "GET /api/events/e1/geofences": (200, #"{"geofences":[{"id":"g1","name":"Harbour","active":true,"geometry":{"type":"Polygon","coordinates":[[[12.2,45.4],[12.3,45.4],[12.3,45.5],[12.2,45.4]]]},"created_at":"2026-12-04T00:00:00Z"},{"id":"g2","name":"Off","active":false,"geometry":{"type":"Polygon","coordinates":[]},"created_at":"2026-12-04T00:00:00Z"}]}"#),
        ])
        let svc = EventsService(api: stubbedClient(token: "t"))
        let schema = try await svc.schema("e1")
        let fields = schema.byName
        #expect(Reading.label("temp", fields: fields) == "Water temperature")
        #expect(Reading.label("wind_speed", fields: fields) == "Wind Speed")
        #expect(Reading.value(.number(21.5), unit: fields["temp"]?.unit) == "21.5 °C")
        let fences = try await svc.geofences("e1")
        #expect(fences.map(\.id) == ["g1"])
        #expect(fences[0].ring.first! == (lat: 45.4, lon: 12.2))
    }

    @Test func emptySchema() async throws {
        StubProtocol.reset(["GET /api/events/e1/schema": (200, #"{"schema":null}"#)])
        #expect(try await EventsService(api: stubbedClient(token: "t")).schema("e1") == EventSchema())
    }

    @Test func sectionsAndPhases() throws {
        func ev(_ id: String, _ state: String, start: TimeInterval) -> EventSummary {
            let json = #"{"id":"\#(id)","name":"\#(id)","description":null,"state":"\#(state)","role":"observer","timezone":null,"startsAt":"\#(ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: start)))","endsAt":"\#(ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: start + 3600)))","expectedIntervalSeconds":null,"mapCenter":null}"#
            return try! JSONDecoder.conspectus.decode(EventSummary.self, from: Data(json.utf8))
        }
        let s = EventsService.sections([ev("up2", "scheduled", start: 300), ev("live", "post_event", start: 0), ev("up1", "provisioning", start: 200), ev("gone", "destroying", start: 0)])
        #expect(s.map(\.title) == ["Live now", "Upcoming", "Ended"])
        #expect(s[1].events.map(\.id) == ["up1", "up2"])
        #expect(EventPhase(state: "preflight") == .live)
        #expect(EventPhase(state: "draft") == .upcoming)
        #expect(EventPhase(state: "failed") == .failed)
    }

    @Test func readingsHideEnvelopeAndPosition() {
        let values: [String: JSONValue] = ["message_id": .string("m1"), "timestamp": .string("t"), "y": .number(45), "x": .number(12),
                                           "temp": .number(21), "depth": .number(3), "notes": .string("calm"), "arr": .other]
        let s = EventSchema(fields: [FieldDef(name: "depth", label: nil, type: "number", unit: "m"), FieldDef(name: "temp", label: nil, type: "number", unit: nil)],
                            mapping: ["latitude": "y", "longitude": "x"])
        #expect(s.readings(values).map(\.key) == ["depth", "temp", "notes"])
        let noMapping = EventSchema()
        #expect(noMapping.readings(["lat": .number(1), "lon": .number(2), "temp": .number(3)]).map(\.key) == ["temp"])
    }

    @Test func readingFormats() {
        #expect(Reading.value(.number(3), unit: nil) == "3")
        #expect(Reading.value(.number(3), unit: "m") == "3 m")
        #expect(Reading.value(.string("ok"), unit: "m") == "ok")
        #expect(Reading.value(.bool(false), unit: nil) == "No")
        #expect(Reading.value(.null, unit: nil) == "–")
    }

    @Test func freshness() {
        let now = Date(timeIntervalSince1970: 100_000)
        #expect(Freshness.ago(nil, now: now) == "No data yet")
        #expect(Freshness.ago(now.addingTimeInterval(-2), now: now) == "Just now")
        #expect(Freshness.ago(now.addingTimeInterval(-42), now: now) == "42 s ago")
        #expect(Freshness.ago(now.addingTimeInterval(-600), now: now) == "10 min ago")
        #expect(Freshness.ago(now.addingTimeInterval(-7200), now: now) == "2 h ago")
    }
}

@Suite("LiveFeed")
struct LiveFeedTests {
    /// Polls once (the socket can't connect through the stub) and reports what it saw.
    @MainActor func firstUpdate(routes: [String: (Int, String)]) async -> LiveFeed.Update? {
        StubProtocol.reset(routes)
        var got: LiveFeed.Update?
        let feed = LiveFeed(api: stubbedClient(token: "t"), eventId: "e1", pollEvery: .seconds(60)) { u in if got == nil { got = u } }
        await feed.refresh()
        feed.stop()
        return got
    }

    @Test @MainActor func pollingDeliversStateAndAlerts() async {
        let u = await firstUpdate(routes: ["GET /api/events/e1/state": (200, stateJSON), "GET /api/events/e1/alerts": (200, #"{"alerts":[{"id":7,"kind":"threshold","deviceId":"boat-1","geofenceId":null,"ruleId":null,"measuredAt":"2026-12-04T09:00:00Z","receivedAt":"2026-12-04T09:00:01Z","value":30,"message":"Hot","createdAt":"2026-12-04T09:00:02Z","severity":"critical","status":"open","historical":false}]}"#)])
        #expect(u?.status == .polling)
        #expect(u?.state?.devices.count == 2)
        #expect(u?.alerts?.first?.isCurrent == true)
    }

    @Test @MainActor func mapsErrorsToStatuses() async {
        #expect(await firstUpdate(routes: ["GET /api/events/e1/state": (409, #"{"error":"event_not_live"}"#), "GET /api/events/e1/alerts": (409, "{}")])?.status == .notLive)
        #expect(await firstUpdate(routes: ["GET /api/events/e1/state": (404, #"{"error":"not_found"}"#), "GET /api/events/e1/alerts": (404, "{}")])?.status == .noAccess)
        #expect(await firstUpdate(routes: ["GET /api/events/e1/state": (401, #"{"error":"unauthenticated"}"#), "GET /api/events/e1/alerts": (401, "{}")])?.status == .signedOut)
        if case .offline = await firstUpdate(routes: ["GET /api/events/e1/state": (503, "{}"), "GET /api/events/e1/alerts": (503, "{}")])?.status {} else { Issue.record("expected offline") }
    }
}
}
