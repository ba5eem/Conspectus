import Foundation
import Testing
@testable import ConspectusKit

/// Answers requests from a table instead of the network, and records what was sent.
final class StubProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var routes: [String: (Int, String)] = [:]
    nonisolated(unsafe) static var sent: [URLRequest] = []
    static let lock = NSLock()

    static func reset(_ r: [String: (Int, String)]) { lock.withLock { routes = r; sent = [] } }
    static func last(_ path: String) -> URLRequest? { lock.withLock { sent.last { $0.url?.path == path } } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var req = request
        if let stream = request.httpBodyStream {
            stream.open(); var data = Data(); var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; data.append(buf, count: n) }
            stream.close(); req.httpBody = data
        }
        let key = "\(request.httpMethod ?? "GET") \(request.url!.path)"
        let (status, body) = Self.lock.withLock { Self.sent.append(req); return Self.routes[key] ?? (404, #"{"error":"not_found"}"#) }
        let res = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: res, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Fails every request as if there were no network.
final class OfflineProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)) }
    override func stopLoading() {}
}

func stubbedClient(token: String? = nil) -> APIClient {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [StubProtocol.self]
    return APIClient(server: .production, tokens: MemoryTokenStore(token), session: URLSession(configuration: config))
}

func json(_ r: URLRequest?) -> [String: String] {
    (try? JSONSerialization.jsonObject(with: r?.httpBody ?? Data())) as? [String: String] ?? [:]
}

/// Every suite that uses the shared StubProtocol table runs under this parent, one test at a time
/// (Swift Testing otherwise runs separate suites in parallel).
@Suite(.serialized) struct NetworkTests {}

extension NetworkTests {
@Suite("Auth")
struct AuthTests {
    @Test func signInStoresTheAppToken() async throws {
        StubProtocol.reset([
            "POST /api/auth/request-code": (202, #"{"ok":true,"expiresInMinutes":10}"#),
            "POST /api/auth/verify": (200, #"{"user":{"id":"u1","email":"guest@example.org"},"token":"tok_abcdefghijklmnopqrstuvwxyz","expiresInDays":30}"#),
        ])
        let api = stubbedClient()
        let auth = AuthService(api: api)
        try await auth.requestCode(email: "  Guest@Example.org ")
        #expect(json(StubProtocol.last("/api/auth/request-code")) == ["email": "guest@example.org"])
        let user = try await auth.verify(email: "Guest@Example.org", code: "123456")
        #expect(user == User(id: "u1", email: "guest@example.org"))
        #expect(json(StubProtocol.last("/api/auth/verify")) == ["email": "guest@example.org", "code": "123456", "client": "app"])
        #expect(api.tokens.load() == "tok_abcdefghijklmnopqrstuvwxyz")
    }

    @Test func sendsTheBearerTokenAndForgetsItOn401() async throws {
        StubProtocol.reset(["GET /api/auth/me": (200, #"{"user":{"id":"u1","email":"a@b.co","platformAdmin":false}}"#)])
        let api = stubbedClient(token: "tok_1")
        #expect(try await AuthService(api: api).me()?.email == "a@b.co")
        #expect(StubProtocol.last("/api/auth/me")?.value(forHTTPHeaderField: "Authorization") == "Bearer tok_1")

        StubProtocol.reset(["GET /api/auth/me": (401, #"{"error":"unauthenticated","message":"sign in required"}"#)])
        #expect(try await AuthService(api: api).me() == nil)
        #expect(api.tokens.load() == nil)
    }

    /// #76: only a definitive 401 (or no token) signs out; offline and server trouble keep the session.
    @Test func sessionCheckKeepsTheTokenUnlessDefinitive() async {
        let api = stubbedClient(token: "tok_1")
        let auth = AuthService(api: api)
        StubProtocol.reset(["GET /api/auth/me": (200, #"{"user":{"id":"u1","email":"a@b.co"}}"#)])
        #expect(await auth.checkSession() == .signedIn(User(id: "u1", email: "a@b.co")))
        for (status, body) in [(503, #"{"error":"unavailable"}"#), (502, "<html>bad gateway</html>"), (429, #"{"error":"rate_limited"}"#), (500, "")] {
            StubProtocol.reset(["GET /api/auth/me": (status, body)])
            #expect(await auth.checkSession() == .unverified, "HTTP \(status)")
            #expect(api.tokens.load() == "tok_1")
        }
        StubProtocol.reset(["GET /api/auth/me": (401, #"{"error":"unauthenticated"}"#)])
        #expect(await auth.checkSession() == .signedOut)
        #expect(api.tokens.load() == nil)
        #expect(await auth.checkSession() == .signedOut) // no token: no request needed
    }

    @Test func sessionCheckOfflineIsUnverified() async {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [OfflineProtocol.self]
        let api = APIClient(server: .production, tokens: MemoryTokenStore("tok_1"), session: URLSession(configuration: config))
        #expect(await AuthService(api: api).checkSession() == .unverified)
        #expect(api.tokens.load() == "tok_1")
    }

    @Test func wrongCodeKeepsNoToken() async {
        StubProtocol.reset(["POST /api/auth/verify": (401, #"{"error":"invalid_code","message":"code is invalid or expired"}"#)])
        let api = stubbedClient()
        await #expect(throws: APIError(status: 401, code: "invalid_code", message: "code is invalid or expired")) {
            try await AuthService(api: api).verify(email: "a@b.co", code: "000000")
        }
        #expect(api.tokens.load() == nil)
    }

    @Test func signOutAndDeleteForgetTheToken() async throws {
        StubProtocol.reset(["POST /api/auth/logout": (200, #"{"ok":true}"#), "POST /api/account/delete": (200, #"{"ok":true,"mode":"deleted"}"#)])
        let api = stubbedClient(token: "tok_1")
        await AuthService(api: api).signOut()
        #expect(api.tokens.load() == nil)
        #expect(StubProtocol.last("/api/auth/logout")?.value(forHTTPHeaderField: "Authorization") == "Bearer tok_1")

        api.tokens.save("tok_2")
        try await AuthService(api: api).deleteAccount(confirmEmail: " A@B.co")
        #expect(json(StubProtocol.last("/api/account/delete")) == ["email": "a@b.co"])
        #expect(api.tokens.load() == nil)
    }

    @Test func deleteRefusedWhileOwningEvents() async {
        StubProtocol.reset(["POST /api/account/delete": (409, #"{"error":"owns_open_events","message":"cancel or delete your scheduled and running events first","events":[]}"#)])
        let api = stubbedClient(token: "tok_1")
        do {
            try await AuthService(api: api).deleteAccount(confirmEmail: "a@b.co")
            Issue.record("expected an error")
        } catch let e as APIError {
            #expect(e.code == "owns_open_events")
            #expect(e.userMessage == "Cancel or delete your scheduled and running events first")
        } catch { Issue.record("unexpected \(error)") }
        #expect(api.tokens.load() == "tok_1")
    }

    @Test func inputChecks() {
        #expect(AuthService.looksLikeEmail("guest@example.org"))
        #expect(!AuthService.looksLikeEmail("guest@example"))
        #expect(!AuthService.looksLikeEmail("@example.org"))
        #expect(!AuthService.looksLikeEmail("a b@example.org"))
        #expect(AuthService.isCode("012345"))
        #expect(!AuthService.isCode("12345"))
        #expect(!AuthService.isCode("12345a"))
        #expect(!AuthService.isCode("١٢٣٤٥٦"))
    }

    @Test func memoryTokenStore() {
        let s = MemoryTokenStore()
        s.save("x"); #expect(s.load() == "x")
        s.save(nil); #expect(s.load() == nil)
    }
}
}
