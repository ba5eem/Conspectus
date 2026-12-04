import Foundation
import Testing
@testable import ConspectusKit

extension NetworkTests {
@Suite("Demo")
struct DemoTests {
    @Test func listsOnlyAvailableScenarios() async throws {
        StubProtocol.reset(["GET /api/demo": (200, #"{"enabled":true,"scenarios":[{"id":"drones","title":"Drone search exercise","description":"Five drones","devices":5,"available":true,"status":"live"},{"id":"robots","title":"Robots","description":"x","devices":4,"available":false,"status":"offline"}]}"#)])
        let list = try await DemoService(api: stubbedClient()).scenarios()
        #expect(list.map(\.id) == ["drones"])
        #expect(list[0].isLive)
        #expect(StubProtocol.last("/api/demo")?.value(forHTTPHeaderField: "Authorization") == nil)

        StubProtocol.reset(["GET /api/demo": (200, #"{"enabled":false,"scenarios":[{"id":"drones","title":"D","description":"x","devices":5,"available":true,"status":"live"}]}"#)])
        #expect(try await DemoService(api: stubbedClient()).scenarios().isEmpty)
    }

    @Test func detailHidesPositionFields() async throws {
        StubProtocol.reset(["GET /api/demo/drones": (200, #"{"scenario":{"id":"drones","title":"Drone search exercise","description":"Five drones","center":{"lat":45.4,"lon":12.3,"zoom":13},"fields":[{"name":"altitude","type":"number","unit":"m"},{"name":"battery","type":"number","unit":"%","min":0,"max":100},{"name":"mode","type":"string"}],"rules":[]},"status":"live","startsAt":"2026-12-03T04:54:07.492Z","geofences":[{"name":"No-fly zone","geometry":{"type":"Polygon","coordinates":[[[12.3,45.4],[12.31,45.4],[12.31,45.41],[12.3,45.4]]]}}]}"#)])
        let d = try await DemoService(api: stubbedClient()).detail("drones")
        #expect(d.live)
        #expect(d.center.zoom == 13)
        #expect(d.geofences.map(\.name) == ["No-fly zone"])
        #expect(d.geofences[0].ring.first! == (lat: 45.4, lon: 12.3))
        let values: [String: JSONValue] = ["latitude": .number(45.4), "longitude": .number(12.3), "message_id": .string("m"), "timestamp": .string("t"),
                                           "mode": .string("SEARCH"), "battery": .number(72.9), "altitude": .number(70)]
        #expect(d.schema.readings(values).map(\.key) == ["altitude", "battery", "mode"])
    }

    @Test func stateDecodesReducedDevicesAndRecentAlerts() async throws {
        let now = ISO8601DateFormatter().date(from: "2026-12-04T03:32:00Z")!
        StubProtocol.reset(["GET /api/demo/drones/state": (200, #"{"counts":{"accepted":40645,"pending":0,"rejected":0,"alerts":568},"devices":[{"deviceId":"drone-1","name":"Drone 1","position":{"lat":45.41,"lon":12.32,"source":"telemetry"},"lastMeasuredAt":"2026-12-04T03:31:30.000Z","online":true,"values":{"battery":72.9},"messageCount":8129}],"alerts":[{"kind":"threshold","deviceId":"drone-2","measuredAt":"2026-12-04T03:31:00Z","message":"Low battery"},{"kind":"geofence_enter","deviceId":"drone-1","measuredAt":"2026-12-04T03:00:00Z","message":"Entered No-fly zone"}]}"#)])
        let (state, alerts) = try await DemoService(api: stubbedClient()).state("drones", now: now)
        let d = state.devices[0]
        #expect(d.displayName == "Drone 1")
        #expect(!d.revoked)
        #expect(d.lastSeen == ISO8601DateFormatter().date(from: "2026-12-04T03:31:30Z"))
        #expect(state.counts?.accepted == 40645)
        #expect(alerts.map(\.isCurrent) == [true, false])
        #expect(Set(alerts.map(\.id)).count == 2)
    }

    @Test func tracksAreLatLon() async throws {
        StubProtocol.reset(["GET /api/demo/drones/tracks": (200, #"{"minutes":15,"devices":[{"deviceId":"drone-1","points":[[1796355090000,45.41,12.32],[1796355100000,45.42,12.33],[1]]}]}"#)])
        let t = try await DemoService(api: stubbedClient()).tracks("drones")
        #expect(t[0].points.count == 2)
        #expect(t[0].points[1] == (lat: 45.42, lon: 12.33))
        #expect(StubProtocol.last("/api/demo/drones/tracks")?.url?.query == "minutes=15")
    }

    @Test @MainActor func feedReportsAStoppedDemo() async {
        StubProtocol.reset(["GET /api/demo/drones/state": (404, #"{"error":"not_found"}"#)])
        var got: FeedUpdate?
        let feed = DemoFeed(api: stubbedClient(), scenario: "drones", pollEvery: .seconds(60)) { got = $0 }
        await feed.refresh()
        feed.stop()
        #expect(got?.status == .noAccess)
    }
}
}
