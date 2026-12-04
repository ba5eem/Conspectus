import XCTest

/// End-to-end sign-in against the local development stack (`docker compose up` on the Mac), reading the
/// emailed code from Mailpit. Run with the Conspectus-E2E scheme; CI has no stack, so it runs unit tests only.
final class SignInE2ETests: XCTestCase {
    let mailpit = URL(string: "http://localhost:8025")!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let up = try? Data(contentsOf: URL(string: "http://conspectus.localhost:8080/healthz")!)
        try XCTSkipIf(up == nil, "local stack not running (docker compose up)")
    }

    func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-server", "local", "-resetSession", "YES"]
        app.launch()
        return app
    }

    /// Waits for the 6-digit code sent to `email` after `since`.
    func code(for email: String, since: Date) throws -> String {
        let q = "to:\"\(email)\"".addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!
        let url = URL(string: "api/v1/search?query=\(q)", relativeTo: mailpit)!
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            if let data = try? Data(contentsOf: url),
               let body = try JSONSerialization.jsonObject(with: data) as? [String: Any],
               let messages = body["messages"] as? [[String: Any]] {
                let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                for m in messages {
                    guard let created = (m["Created"] as? String).flatMap(f.date(from:)), created >= since.addingTimeInterval(-2),
                          let snippet = m["Snippet"] as? String,
                          let r = snippet.range(of: #"\b\d{6}\b"#, options: .regularExpression) else { continue }
                    return String(snippet[r])
                }
            }
            Thread.sleep(forTimeInterval: 0.4)
        }
        XCTFail("no code emailed to \(email)")
        return ""
    }

    /// Keeps a screenshot in the test results for visual review.
    func snap(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    func signIn(_ app: XCUIApplication, email: String, snapshots: Bool = false) throws {
        app.buttons["sign-in"].tap()
        let field = app.textFields["email"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText(email)
        if snapshots { snap(app, "1-email") }
        let sent = Date()
        app.buttons["send-code"].tap()
        let codeField = app.textFields["code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 10))
        if snapshots { snap(app, "2-code") }
        codeField.typeText(try code(for: email, since: sent))
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 10), "signed-in home")
        if snapshots { snap(app, "3-home") }
    }

    func testSignInStaySignedInSignOut() throws {
        let email = "ios-e2e-\(UUID().uuidString.prefix(8).lowercased())@example.test"
        var app = launch()
        snap(app, "0-welcome")
        try signIn(app, email: email, snapshots: true)
        app.buttons["settings"].tap()
        XCTAssertEqual(app.staticTexts["account-email"].label, email)
        snap(app, "4-account")
        app.buttons["Done"].tap()

        // Relaunch without resetting: the Keychain session keeps us signed in.
        app.terminate()
        app = XCUIApplication()
        app.launchArguments = ["-server", "local"]
        app.launch()
        XCTAssertTrue(app.buttons["settings"].waitForExistence(timeout: 10))

        app.buttons["settings"].tap()
        app.buttons["sign-out"].tap()
        XCTAssertTrue(app.buttons["sign-in"].waitForExistence(timeout: 10))
    }

    func testWrongCodeThenDeleteAccount() throws {
        let email = "ios-e2e-del-\(UUID().uuidString.prefix(8).lowercased())@example.test"
        let app = launch()
        app.buttons["sign-in"].tap()
        XCTAssertTrue(app.textFields["email"].waitForExistence(timeout: 5))
        app.textFields["email"].typeText(email)
        app.buttons["send-code"].tap()
        XCTAssertTrue(app.textFields["code"].waitForExistence(timeout: 10))
        app.textFields["code"].typeText("000000")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'wrong or has expired'")).firstMatch.waitForExistence(timeout: 10))
        app.navigationBars.buttons.element(boundBy: 0).tap() // back to the email step
        app.navigationBars.buttons.element(boundBy: 0).tap() // back to welcome
        try signIn(app, email: email)

        app.buttons["settings"].tap()
        app.buttons["delete-account-link"].tap()
        XCTAssertFalse(app.buttons["delete-account"].waitForExistence(timeout: 5) && app.buttons["delete-account"].isEnabled)
        let confirm = app.textFields["delete-confirm"]
        confirm.tap()
        confirm.typeText(email)
        XCTAssertTrue(app.buttons["delete-account"].isEnabled)
        app.buttons["delete-account"].tap()
        app.sheets.buttons["Delete account"].firstMatch.tap()
        XCTAssertTrue(app.buttons["sign-in"].waitForExistence(timeout: 10))
    }

    /// Signs in through the app's screens (for other test classes).
    func signInApp(_ app: XCUIApplication, email: String) throws { try signIn(app, email: email) }

    /// Attaches a screenshot to another test case.
    func snapAttach(_ app: XCUIApplication, _ name: String, to test: XCTestCase) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        test.add(a)
    }
}
