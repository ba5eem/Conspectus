import CoreLocation
import XCTest

/// End-to-end "share my location" (I3) against the local stack: a guest opts in from the event map, appears on
/// the owner's map at the simulator's location, sees the sharing bar, and stops. Then the owner turns sharing
/// off for the event while the guest shares again, and the app stops.
@MainActor
final class ShareE2ETests: XCTestCase {
    let watch = WatchE2ETests()
    let helper = SignInE2ETests()

    override func setUp() async throws {
        continueAfterFailure = false
        let up = try? await URLSession.shared.data(from: URL(string: "http://conspectus.localhost:8080/healthz")!)
        try XCTSkipIf(up == nil, "local stack not running (docker compose up)")
    }

    func phone(_ owner: String, _ id: String) async throws -> [String: Any]? {
        let state = try await watch.call("GET", "/api/events/\(id)/state", token: owner)
        return (state["devices"] as? [[String: Any]] ?? []).first { ($0["deviceId"] as? String)?.hasPrefix("phone-") == true && $0["revoked"] as? Bool == false }
    }

    func testGuestSharesLocationAndStops() async throws {
        let run = UUID().uuidString.prefix(6).lowercased()
        let owner = try await watch.appToken("ios-share-owner-\(run)@example.test")
        let guestEmail = "ios-share-guest-\(run)@example.test"
        let name = "Harbour watch \(run)"
        let ev = try await watch.call("POST", "/api/events", token: owner, [
            "name": name, "slug": "ios-sh-\(run)", "startsAt": watch.iso(Date().addingTimeInterval(2)), "endsAt": watch.iso(Date().addingTimeInterval(3600)),
            "preflightSeconds": 600, "expectedIntervalSeconds": 10, "mapCenter": ["lat": 45.4371, "lon": 12.3326, "zoom": 13],
        ], expect: 201)["event"] as! [String: Any]
        let id = ev["id"] as! String, slug = ev["slug"] as! String
        let base = watch.api
        addTeardownBlock { await WatchE2ETests.destroy(base: base, id: id, slug: slug, token: owner) }
        var state = ""
        for _ in 0..<120 where !["preflight", "active"].contains(state) {
            state = (try await watch.call("GET", "/api/events/\(id)", token: owner)["event"] as! [String: Any])["state"] as! String
            try await Task.sleep(for: .seconds(1))
        }
        try await watch.call("PUT", "/api/events/\(id)/schema", token: owner, [
            "fields": [["name": "lat", "type": "number"], ["name": "lon", "type": "number"]], "mapping": ["latitude": "lat", "longitude": "lon"],
        ])
        try await watch.call("POST", "/api/events/\(id)/members", token: owner, ["email": guestEmail, "role": "observer"], expect: 201)

        XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: 45.4341, longitude: 12.3388)) // St Mark's Square
        let app = XCUIApplication()
        app.resetAuthorizationStatus(for: .location)
        app.launchArguments = ["-server", "local", "-resetSession", "YES"]
        app.launch()
        try helper.signInApp(app, email: guestEmail)
        app.buttons["event-\(name)"].firstMatch.tap()

        let share = app.buttons["share-location"]
        XCTAssertTrue(share.waitForExistence(timeout: 15), "share button on a live event")
        share.tap()
        let field = app.textFields["share-name"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.press(forDuration: 1.0)
        if app.menuItems["Select All"].waitForExistence(timeout: 2) { app.menuItems["Select All"].tap() }
        field.typeText("Ada on the quay")
        helper.snapAttach(app, "14-share-sheet", to: self)
        app.buttons["start-sharing"].tap()

        // The system asks for location permission.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons["Allow While Using App"]
        if allow.waitForExistence(timeout: 10) { allow.tap() }

        let bar = app.descendants(matching: .any)["sharing-now"].firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 20), "sharing bar shown")

        var device: [String: Any]?
        for _ in 0..<40 where device?["position"] == nil || device?["position"] is NSNull {
            device = try await phone(owner, id)
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertEqual(device?["name"] as? String, "Ada on the quay")
        let pos = device?["position"] as? [String: Any]
        XCTAssertEqual(pos?["lat"] as? Double ?? 0, 45.4341, accuracy: 0.001)
        XCTAssertEqual(pos?["lon"] as? Double ?? 0, 12.3388, accuracy: 0.001)
        helper.snapAttach(app, "15-sharing", to: self)

        app.buttons["stop-sharing"].firstMatch.tap()
        XCTAssertTrue(share.waitForExistence(timeout: 10), "share button back after stopping")
        let shares = try await watch.call("GET", "/api/events/\(id)/location-shares", token: owner)
        XCTAssertEqual((shares["shares"] as? [[String: Any]])?.filter { $0["stoppedAt"] is NSNull }.count, 0)

        // Share again; the owner turns sharing off; the next upload stops it in the app.
        share.tap()
        XCTAssertTrue(app.buttons["start-sharing"].waitForExistence(timeout: 5))
        app.buttons["start-sharing"].tap()
        XCTAssertTrue(bar.waitForExistence(timeout: 15))
        try await watch.call("PATCH", "/api/events/\(id)/location-shares", token: owner, ["allowed": false], expect: 200)
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: 45.4300, longitude: 12.3450))
        XCTAssertTrue(app.descendants(matching: .any)["sharing-stopped"].firstMatch.waitForExistence(timeout: 45), "app shows that sharing stopped")
        helper.snapAttach(app, "16-sharing-stopped", to: self)
        XCTAssertFalse(app.buttons["share-location"].exists)
    }
}
