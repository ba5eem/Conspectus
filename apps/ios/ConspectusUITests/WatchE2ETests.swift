import XCTest

/// End-to-end "watch an event" (I2) against the local stack: an owner creates a live event with two devices,
/// readings and an alert rule, and invites a guest; the app signs in as the guest and watches it.
@MainActor
final class WatchE2ETests: XCTestCase {
    let api = URL(string: "http://conspectus.localhost:8080")!
    let helper = SignInE2ETests()

    override func setUp() async throws {
        continueAfterFailure = false
        let up = try? await URLSession.shared.data(from: URL(string: "http://conspectus.localhost:8080/healthz")!)
        try XCTSkipIf(up == nil, "local stack not running (docker compose up)")
    }

    // MARK: Small REST client for setting up the event as its owner

    @discardableResult
    func call(_ method: String, _ path: String, token: String? = nil, _ body: Any? = nil, expect: Int? = nil) async throws -> [String: Any] {
        var req = URLRequest(url: URL(string: path, relativeTo: api)!)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if method != "GET" { req.httpBody = try JSONSerialization.data(withJSONObject: body ?? [String: Any]()) }
        let (data, res) = try await URLSession.shared.data(for: req)
        let status = (res as! HTTPURLResponse).statusCode
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        if let expect { XCTAssertEqual(status, expect, "\(method) \(path): \(String(data: data, encoding: .utf8) ?? "")") }
        return json
    }

    func appToken(_ email: String) async throws -> String {
        let since = Date()
        try await call("POST", "/api/auth/request-code", ["email": email], expect: 202)
        let code = try helper.code(for: email, since: since)
        return try await call("POST", "/api/auth/verify", ["email": email, "code": code, "client": "app"], expect: 200)["token"] as! String
    }

    /// Destroys the test event (teardown; captures only Sendable values).
    nonisolated static func destroy(base: URL, id: String, slug: String, token: String) async {
        var req = URLRequest(url: URL(string: "/api/events/\(id)/destroy", relativeTo: base)!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = Data(#"{"confirmSlug":"\#(slug)"}"#.utf8)
        _ = try? await URLSession.shared.data(for: req)
    }

    func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

    func testGuestWatchesLiveEvent() async throws {
        let run = UUID().uuidString.prefix(6).lowercased()
        let owner = try await appToken("ios-owner-\(run)@example.test")
        let guestEmail = "ios-guest-\(run)@example.test"
        let name = "Lagoon watch \(run)"

        let ev = try await call("POST", "/api/events", token: owner, [
            "name": name, "slug": "ios-\(run)", "startsAt": iso(Date().addingTimeInterval(2)), "endsAt": iso(Date().addingTimeInterval(3600)),
            "preflightSeconds": 600, "mapCenter": ["lat": 45.4044247, "lon": 12.222526, "zoom": 11],
        ], expect: 201)["event"] as! [String: Any]
        let id = ev["id"] as! String, slug = ev["slug"] as! String
        let base = api
        addTeardownBlock { await Self.destroy(base: base, id: id, slug: slug, token: owner) }

        var state = ""
        for _ in 0..<120 where !["preflight", "active"].contains(state) {
            state = (try await call("GET", "/api/events/\(id)", token: owner)["event"] as! [String: Any])["state"] as! String
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertTrue(["preflight", "active"].contains(state), "event became live (state \(state))")

        try await call("PUT", "/api/events/\(id)/schema", token: owner, [
            "fields": [["name": "lat", "type": "number"], ["name": "lon", "type": "number"],
                       ["name": "temp", "type": "number", "label": "Water temperature", "unit": "°C"]],
            "mapping": ["latitude": "lat", "longitude": "lon"],
        ])
        let created = try await call("POST", "/api/events/\(id)/devices/csv", token: owner,
                                     ["csv": "device_id,name\nboat-1,Boat 1\nbuoy-2,Buoy 2\n"])["created"] as! [[String: Any]]
        let tokens = Dictionary(uniqueKeysWithValues: created.map { ($0["deviceId"] as! String, $0["token"] as! String) })
        try await call("POST", "/api/events/\(id)/rules", token: owner, ["name": "Too warm", "field": "temp", "op": ">", "threshold": 25], expect: 201)
        for (device, lat, lon, temp) in [("boat-1", 45.42, 12.26, 21.5), ("buoy-2", 45.39, 12.30, 30.0)] {
            try await call("POST", "/api/v1/ingest/\(slug)/telemetry", token: tokens[device], [
                "message_id": "\(device)-1", "timestamp": iso(Date()), "lat": lat, "lon": lon, "temp": temp,
            ], expect: 200)
        }
        try await call("POST", "/api/events/\(id)/members", token: owner, ["email": guestEmail, "role": "observer"], expect: 201)

        // The guest opens the app.
        let app = XCUIApplication()
        app.launchArguments = ["-server", "local", "-resetSession", "YES"]
        app.launch()
        try helper.signInApp(app, email: guestEmail)
        do {
            let row = app.buttons["event-\(name)"]
            XCTAssertTrue(row.waitForExistence(timeout: 10), "event in the list")
            XCTAssertTrue(app.staticTexts["Live now"].exists)
            helper.snapAttach(app, "5-events", to: self)
            row.tap()

            let status = app.descendants(matching: .any)["feed-status"].firstMatch
            XCTAssertTrue(status.waitForExistence(timeout: 15))
            let live = NSPredicate(format: "label CONTAINS 'Live' AND label CONTAINS '2/2 reporting'")
            await fulfillment(of: [expectation(for: live, evaluatedWith: status)], timeout: 20)
            helper.snapAttach(app, "6-map", to: self)

            app.buttons["devices"].tap()
            XCTAssertTrue(app.buttons.containing(NSPredicate(format: "label CONTAINS 'Boat 1'")).firstMatch.waitForExistence(timeout: 5))
            app.buttons.containing(NSPredicate(format: "label CONTAINS 'Boat 1'")).firstMatch.tap()
            let card = app.descendants(matching: .any)["device-card"].firstMatch
            XCTAssertTrue(card.waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["Water temperature"].exists)
            XCTAssertTrue(app.staticTexts["21.5 °C"].exists)
            helper.snapAttach(app, "7-device", to: self)

            app.buttons["alerts"].tap()
            XCTAssertTrue(app.staticTexts["Current"].waitForExistence(timeout: 10), "the Too warm alert is current")
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Buoy 2'")).firstMatch.exists)
            helper.snapAttach(app, "8-alerts", to: self)
        }

        // Removing the invitation takes the event away.
        try await call("DELETE", "/api/events/\(id)/members/\(guestEmail)", token: owner, expect: 200)
        do {
            app.swipeDown(velocity: .fast) // close the alerts sheet
            XCTAssertTrue(app.staticTexts["No longer available"].waitForExistence(timeout: 20))
        }
    }
}
