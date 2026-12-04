import XCTest

/// End-to-end "try a demo" and settings (I2b) against the local stack: a platform admin switches the drone
/// demo on, and the app, signed out, opens it from the welcome screen.
@MainActor
final class DemoE2ETests: XCTestCase {
    let watch = WatchE2ETests()
    let helper = SignInE2ETests()

    override func setUp() async throws {
        continueAfterFailure = false
        let up = try? await URLSession.shared.data(from: URL(string: "http://conspectus.localhost:8080/healthz")!)
        try XCTSkipIf(up == nil, "local stack not running (docker compose up)")
    }

    nonisolated static func setDemo(enabled: Bool, token: String) async {
        var req = URLRequest(url: URL(string: "http://conspectus.localhost:8080/api/admin/settings")!)
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = Data(#"{"demo":{"enabled":\#(enabled),"scenarios":["drones"]}}"#.utf8)
        _ = try? await URLSession.shared.data(for: req)
    }

    func testTryTheDemoSignedOut() async throws {
        let admin = try await watch.appToken("platform-admin@example.test")
        await Self.setDemo(enabled: true, token: admin)
        addTeardownBlock { await Self.setDemo(enabled: false, token: admin) }

        // Wait for the demo stack to be provisioned and its devices to report.
        var reporting = 0
        for _ in 0..<150 where reporting < 5 {
            let state = try await watch.call("GET", "/api/demo/drones/state")
            reporting = (state["devices"] as? [[String: Any]] ?? []).filter { $0["online"] as? Bool == true }.count
            try await Task.sleep(for: .seconds(2))
        }
        XCTAssertEqual(reporting, 5, "the drone demo is live")

        let app = XCUIApplication()
        app.launchArguments = ["-server", "local", "-resetSession", "YES"]
        app.launch()
        XCTAssertTrue(app.buttons["try-demo"].waitForExistence(timeout: 10))
        app.buttons["try-demo"].tap()
        let row = app.buttons["demo-drones"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "drone demo listed")
        helper.snapAttach(app, "9-demos", to: self)
        row.tap()

        XCTAssertTrue(app.descendants(matching: .any)["demo-intro"].firstMatch.waitForExistence(timeout: 10))
        let status = app.descendants(matching: .any)["feed-status"].firstMatch
        let live = NSPredicate(format: "label CONTAINS 'Demo' AND label CONTAINS '5/5 reporting'")
        await fulfillment(of: [expectation(for: live, evaluatedWith: status)], timeout: 20)
        try await Task.sleep(for: .seconds(6)) // let the map tiles load for the screenshot
        helper.snapAttach(app, "10-demo-map", to: self)

        app.buttons["devices"].tap()
        let drone = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Drone 1'")).firstMatch
        XCTAssertTrue(drone.waitForExistence(timeout: 5))
        drone.tap()
        XCTAssertTrue(app.descendants(matching: .any)["device-card"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Battery"].exists)
        XCTAssertFalse(app.staticTexts["Latitude"].exists, "position fields are not readings")
        helper.snapAttach(app, "11-demo-device", to: self)

        app.buttons["about-demo"].tap()
        XCTAssertTrue(app.staticTexts["How the demo works"].waitForExistence(timeout: 5))
        app.buttons["Done"].tap()
    }

    func testSettingsSignedOut() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-server", "local", "-resetSession", "YES"]
        app.launch()
        XCTAssertTrue(app.buttons["welcome-settings"].waitForExistence(timeout: 10))
        app.buttons["welcome-settings"].tap()
        XCTAssertTrue(app.buttons["Dark"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["sign-out"].exists, "no account section when signed out")
        app.buttons["Dark"].tap()
        XCTAssertTrue(app.buttons["Dark"].isSelected)
        helper.snapAttach(app, "12-settings-dark", to: self)
        app.buttons["Light"].tap()
        helper.snapAttach(app, "13-settings-light", to: self)
        app.buttons["System"].tap()
        app.buttons["settings-done"].tap()
        XCTAssertTrue(app.buttons["sign-in"].waitForExistence(timeout: 5))
    }
}
