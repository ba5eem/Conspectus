import Foundation
import Testing
@testable import ConspectusKit

@Suite("Location queue and throttle")
struct LocationLocalTests {
    @Test func throttleKeepsOneFixPerInterval() {
        var t = SharingThrottle(interval: 10)
        let t0 = Date(timeIntervalSince1970: 1000)
        var ok = false
        ok = t.accept(t0); #expect(ok)
        ok = t.accept(t0.addingTimeInterval(4)); #expect(!ok)
        ok = t.accept(t0.addingTimeInterval(9.9)); #expect(!ok)
        ok = t.accept(t0.addingTimeInterval(10)); #expect(ok)
        ok = t.accept(t0.addingTimeInterval(15)); #expect(!ok)
        ok = t.accept(t0.addingTimeInterval(25)); #expect(ok)
    }

    @Test func pointsAreRoundedAndTimestamped() throws {
        let p = LocationPoint(id: "a", at: Date(timeIntervalSince1970: 1_796_355_090.25), lat: 45.43412345678, lon: 12.338898765, accuracy: 6.54)
        #expect(p.lat == 45.434123)
        #expect(p.lon == 12.338899)
        #expect(p.accuracy == 6.5)
        #expect(p.t == "2026-12-04T03:31:30.250Z")
        #expect(LocationPoint(at: Date(), lat: 0, lon: 0, accuracy: nil).id.count == 36)
    }

    @Test func queuePersistsDropsOldestAndRemovesSent() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "cx-queue-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let q = LocationQueue(file: file, limit: 3)
        for i in 0..<5 { await q.append(LocationPoint(id: "p\(i)", at: Date(), lat: 1, lon: 2, accuracy: nil)) }
        #expect(await q.count == 3)
        let batch = await q.peek(2)
        #expect(batch.map(\.id) == ["p2", "p3"])
        // A relaunch reads the backlog back.
        let again = LocationQueue(file: file, limit: 3)
        #expect(await again.peek(10).map(\.id) == ["p2", "p3", "p4"])
        await again.append(LocationPoint(id: "p5", at: Date(), lat: 1, lon: 2, accuracy: nil))
        await again.remove(batch)
        #expect(await again.peek(10).map(\.id) == ["p4", "p5"])
        await again.clear()
        #expect(!FileManager.default.fileExists(atPath: file.path()))
    }
}

extension NetworkTests {
@Suite("Location service")
struct LocationServiceTests {
    @Test func statusStartUploadStop() async throws {
        StubProtocol.reset([
            "GET /api/events/e1/location-sharing": (200, #"{"available":false,"reason":"sharing_off","message":"the event owner has turned off location sharing for this event","sharing":false,"name":null,"deviceId":null,"since":null,"intervalSeconds":30,"endsAt":"2026-12-05T08:00:00.000Z"}"#),
            "PUT /api/events/e1/location-sharing": (200, #"{"sharing":true,"name":"Ada","deviceId":"phone-1a2b3c4d","intervalSeconds":15}"#),
            "POST /api/events/e1/locations": (200, #"{"accepted":2,"duplicates":0,"rejected":0,"intervalSeconds":15,"results":[]}"#),
            "DELETE /api/events/e1/location-sharing": (200, #"{"sharing":false}"#),
        ])
        let svc = LocationService(api: stubbedClient(token: "t"))
        let s = try await svc.status("e1")
        #expect(!s.available)
        #expect(s.unavailableText == "The event's organiser has turned off location sharing.")
        #expect(s.intervalSeconds == 30)
        #expect(try await svc.start("e1", name: "Ada") == 15)
        #expect(json(StubProtocol.last("/api/events/e1/location-sharing")) == ["name": "Ada"])
        let pts = [LocationPoint(id: "a", at: Date(timeIntervalSince1970: 0), lat: 1, lon: 2, accuracy: 5), LocationPoint(id: "b", at: Date(timeIntervalSince1970: 15), lat: 1, lon: 2, accuracy: nil)]
        #expect(try await svc.upload("e1", points: pts).accepted == 2)
        let sent = try JSONSerialization.jsonObject(with: StubProtocol.last("/api/events/e1/locations")!.httpBody!) as! [String: [[String: Any]]]
        #expect(sent["points"]?.map { $0["id"] as! String } == ["a", "b"])
        #expect(sent["points"]?.first?["t"] as? String == "1970-01-01T00:00:00.000Z")
        try await svc.stop("e1")
        #expect(StubProtocol.last("/api/events/e1/location-sharing")?.httpMethod == "DELETE")
    }

    /// #59: the heartbeat asks whether sharing is on; it never uploads a position.
    @Test func livenessNeverUploads() async {
        let status = { (sharing: Bool) in #"{"available":true,"reason":null,"message":null,"sharing":\#(sharing),"name":"Ada","deviceId":"phone-1","since":null,"intervalSeconds":20,"endsAt":"2026-12-05T08:00:00.000Z"}"# }
        let svc = LocationService(api: stubbedClient(token: "t"))
        StubProtocol.reset(["GET /api/events/e1/location-sharing": (200, status(true))])
        #expect(await svc.liveness("e1") == .sharing(intervalSeconds: 20))
        StubProtocol.reset(["GET /api/events/e1/location-sharing": (200, status(false))])
        #expect(await svc.liveness("e1") == .stopped(APIError(status: 409, code: "not_sharing")))
        StubProtocol.reset(["GET /api/events/e1/location-sharing": (503, #"{"error":"unavailable"}"#)])
        #expect(await svc.liveness("e1") == .unknown)
        StubProtocol.reset(["GET /api/events/e1/location-sharing": (403, #"{"error":"sharing_off"}"#)])
        if case .stopped(let e) = await svc.liveness("e1") { #expect(e.code == "sharing_off") } else { Issue.record("expected stopped") }
        #expect(StubProtocol.last("/api/events/e1/locations") == nil)
    }

    @Test func finalErrors() {
        #expect(LocationService.isFinal(APIError(status: 409, code: "not_sharing", message: "")))
        #expect(LocationService.isFinal(APIError(status: 404, code: "not_found", message: "")))
        #expect(!LocationService.isFinal(APIError(status: 0, code: "offline", message: "")))
        #expect(!LocationService.isFinal(APIError(status: 503, code: "x", message: "")))
        #expect(!LocationService.isFinal(APIError(status: 429, code: "rate_limited", message: "")))
    }
}
}
