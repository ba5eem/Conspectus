import Foundation
import Testing
@testable import ConspectusKit

@Suite("Server")
struct ServerTests {
    @Test func productionIsHTTPS() {
        #expect(Server.production.baseURL.scheme == "https")
        #expect(Server.production.url("/api/auth/me").absoluteString == "https://conspectus.cyclebyte.dev/api/auth/me")
    }

    @Test func localKeepsPort() {
        #expect(Server.local.url("/healthz").absoluteString == "http://conspectus.localhost:8080/healthz")
    }
}

@Suite("APIError")
struct APIErrorTests {
    @Test func decodesServerBody() {
        let data = Data(#"{"error":"rate_limited","message":"too many code requests; try again later","retryAfterSeconds":60}"#.utf8)
        let e = APIError.decode(status: 429, data: data)
        #expect(e == APIError(status: 429, code: "rate_limited", message: "too many code requests; try again later", retryAfterSeconds: 60))
        #expect(e.userMessage.hasPrefix("Too many attempts"))
    }

    @Test func fallsBackWhenBodyIsNotJSON() {
        #expect(APIError.decode(status: 502, data: Data("<html>".utf8)).code == "unavailable")
        #expect(APIError.decode(status: 401, data: Data()).code == "unauthorized")
        #expect(APIError.decode(status: 418, data: Data()).code == "http_418")
    }

    @Test func usesRetryAfterHeader() {
        #expect(APIError.decode(status: 429, data: Data(), retryAfterHeader: "5").retryAfterSeconds == 5)
    }

    @Test func capitalisesServerMessages() {
        let e = APIError(status: 409, code: "event_destroyed", message: "the event is being or has been destroyed")
        #expect(e.userMessage == "The event is being or has been destroyed")
    }
}
