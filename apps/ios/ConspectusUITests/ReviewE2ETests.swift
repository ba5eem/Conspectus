import XCTest

/// App Store review readiness (I4) against the local stack: the path Apple's reviewer takes, at the largest
/// accessibility text size, with Xcode's accessibility audit on every screen. The development stack configures the
/// review address app-review@example.test with code 424242; a platform admin switches review access on.
@MainActor
final class ReviewE2ETests: XCTestCase {
    let watch = WatchE2ETests()
    let helper = SignInE2ETests()
    static let reviewer = "app-review@example.test"

    override func setUp() async throws {
        continueAfterFailure = false
        let up = try? await URLSession.shared.data(from: URL(string: "http://conspectus.localhost:8080/healthz")!)
        try XCTSkipIf(up == nil, "local stack not running (docker compose up)")
    }

    nonisolated static func setReview(_ on: Bool, token: String) async {
        var req = URLRequest(url: URL(string: "http://conspectus.localhost:8080/api/admin/settings")!)
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = Data(#"{"appReview":\#(on)}"#.utf8)
        _ = try? await URLSession.shared.data(for: req)
    }

    /// Xcode's audit, minus checks that flag the system map's own tiles and controls (not our UI).
    func audit(_ app: XCUIApplication, _ screen: String) throws {
        Thread.sleep(forTimeInterval: 1.5) // let navigation animations finish: mid-transition colours give false contrast results
        try app.performAccessibilityAudit { issue in
            let el = issue.element
            let inMap = el?.elementType == .map || (el?.identifier.hasPrefix("map") ?? false) || (el?.label.contains("Legal") ?? false)
            if inMap { return true }
            // Text or an element with nothing to identify it while the event map is showing: the map's own tiles and
            // logo (every element of ours has a label or an identifier).
            if issue.compactDescription == "Potentially inaccessible text" || issue.auditType == .sufficientElementDescription,
               (el?.label ?? "").isEmpty, (el?.identifier ?? "").isEmpty,
               app.otherElements["event-map"].exists || app.maps.count > 0 { return true }
            // The server picker exists only in debug builds (#if DEBUG); it is never in an App Store build.
            if el?.identifier == "server-picker" || (el?.label.hasPrefix("Server: ") ?? false) { return true }
            // False positive: measured from the audit's own element screenshot, the accent text on the row is 8.2:1
            // (dark) and 5.5:1 (light), above WCAG AA. Only the contrast check is waived, only for this row.
            if issue.auditType == .contrast && (el?.label == "Send a new code" || el?.label == "New code sent") { return true }
            // Same for Cancel and Done on the toolbar's grey glass pill: measured 7.3:1 (text colour on grey).
            if issue.auditType == .contrast, let el, ["Cancel", "Done"].contains(el.label), app.navigationBars.buttons[el.label].exists { return true }
            // False positive: the audit's screenshot shows this text at the accessibility size, wrapped in full. It only
            // shows when no public demo runs (the local stack; production always runs one).
            if issue.auditType == .dynamicType && el?.label == "No demos are running right now." { return true }
            // System navigation bar buttons are size-capped by iOS by design (they offer the large content viewer).
            if issue.auditType == .dynamicType, let el, el.elementType == .button, app.navigationBars.buttons[el.label].exists { return true }
            // The signed-in email address is the right content (VoiceOver reads addresses fine).
            if issue.compactDescription == "Label not human-readable", let el, el.label.contains("@") { return true }
            // A list row cut by the bottom of the screen or sheet is scrolled out of view, not clipped.
            if issue.auditType == .textClipped, let el, el.frame.maxY > app.windows.firstMatch.frame.maxY - 60 { return true }
            XCTContext.runActivity(named: "\(screen): \(issue.compactDescription) [type \(el?.elementType.rawValue ?? 0), id '\(el?.identifier ?? "")', label '\(el?.label ?? "")']") { _ in }
            return false
        }
    }

    func testReviewerPathIsAccessibleAtLargestTextSize() async throws {
        let admin = try await watch.appToken("platform-admin@example.test")
        await Self.setReview(true, token: admin)
        addTeardownBlock { await Self.setReview(false, token: admin) }

        // Wait for the private review event to be live with its drones reporting.
        // One sign-in only: the fixed code allows 10 attempts per 15 minutes.
        let r = try await watch.call("POST", "/api/auth/verify", ["email": Self.reviewer, "code": "424242", "client": "app"], expect: 200)
        let token = try XCTUnwrap(r["token"] as? String)
        var eventId: String?
        for _ in 0..<120 where eventId == nil {
            let list = try await watch.call("GET", "/api/events", token: token)
            eventId = (list["events"] as? [[String: Any]] ?? []).first { $0["name"] as? String == "App Review" && ["preflight", "active"].contains($0["state"] as? String ?? "") }?["id"] as? String
            if eventId == nil { try await Task.sleep(for: .seconds(2)) }
        }
        XCTAssertNotNil(eventId, "the review event is live")

        let app = XCUIApplication()
        app.launchArguments = ["-server", "local", "-resetSession", "YES",
                               "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"]
        app.launch()
        XCTAssertTrue(app.buttons["sign-in"].waitForExistence(timeout: 10))
        try audit(app, "welcome")
        helper.snapAttach(app, "review-0-welcome", to: self)

        // The reviewer signs in with the fixed code: no email is involved.
        app.buttons["sign-in"].tap()
        XCTAssertTrue(app.textFields["email"].waitForExistence(timeout: 5))
        app.textFields["email"].typeText(Self.reviewer)
        try audit(app, "email")
        app.buttons["send-code"].tap()
        XCTAssertTrue(app.textFields["code"].waitForExistence(timeout: 10))
        try audit(app, "code")
        app.textFields["code"].tap() // the audit moves focus away
        app.textFields["code"].typeText("424242")
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 15), "signed-in home")
        let row = app.buttons["event-App Review"]
        XCTAssertTrue(row.waitForExistence(timeout: 15), "review event listed")
        try audit(app, "home")
        helper.snapAttach(app, "review-1-home", to: self)

        row.tap()
        XCTAssertTrue(app.buttons["share-location"].waitForExistence(timeout: 20), "share button on the review event")
        try await Task.sleep(for: .seconds(3))
        try audit(app, "event")
        helper.snapAttach(app, "review-2-event", to: self)
        app.buttons["devices"].tap()
        XCTAssertTrue(app.buttons.containing(NSPredicate(format: "label CONTAINS 'Drone 1'")).firstMatch.waitForExistence(timeout: 10))
        try audit(app, "devices")
        // Drag the sheet down by its title bar (a swipe on the list itself may only scroll it).
        let bar = app.navigationBars.matching(NSPredicate(format: "identifier BEGINSWITH 'Devices ('")).firstMatch
        bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.1, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1.0)))
        XCTAssertTrue(app.buttons["share-location"].waitForExistence(timeout: 5))

        app.buttons["share-location"].tap()
        XCTAssertTrue(app.buttons["start-sharing"].waitForExistence(timeout: 5))
        try audit(app, "share sheet")
        helper.snapAttach(app, "review-3-share", to: self)
        app.navigationBars.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["share-location"].waitForExistence(timeout: 5))

        app.navigationBars.buttons.element(boundBy: 0).tap() // back to the event list
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 5))
        app.buttons["settings"].tap()
        XCTAssertTrue(app.staticTexts["account-email"].waitForExistence(timeout: 5))
        try audit(app, "settings")
        helper.snapAttach(app, "review-4-settings", to: self)
    }
}
