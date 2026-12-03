import Foundation

/// An error from the Conspectus API. The server always answers failures with
/// `{"error": "<code>", "message": "<text>", ...extra}` (apps/api/src/app.ts).
public struct APIError: Error, Equatable, Sendable {
    public let status: Int
    public let code: String
    public let message: String?
    /// Seconds the server asked us to wait (rate limits), from the body or the Retry-After header.
    public let retryAfterSeconds: Int?

    public init(status: Int, code: String, message: String? = nil, retryAfterSeconds: Int? = nil) {
        self.status = status
        self.code = code
        self.message = message
        self.retryAfterSeconds = retryAfterSeconds
    }

    private struct Body: Decodable {
        let error: String?
        let message: String?
        let retryAfterSeconds: Int?
    }

    /// Decodes an error response. Bodies that aren't the usual JSON (a proxy page, an empty body) still give
    /// a usable error with a code derived from the status.
    public static func decode(status: Int, data: Data, retryAfterHeader: String? = nil) -> APIError {
        let body = try? JSONDecoder().decode(Body.self, from: data)
        let code = body?.error ?? (status == 401 ? "unauthorized" : status == 404 ? "not_found" : status >= 500 ? "unavailable" : "http_\(status)")
        return APIError(status: status, code: code, message: body?.message,
                        retryAfterSeconds: body?.retryAfterSeconds ?? retryAfterHeader.flatMap { Int($0) })
    }

    /// A sentence for people, not a code.
    public var userMessage: String {
        switch code {
        case "rate_limited", "too_many_attempts": "Too many attempts. Please wait a minute and try again."
        case "invalid_code": "That code is wrong or has expired. Request a new one."
        case "unauthorized": "Your session has ended. Please sign in again."
        case "account_suspended": "This account is suspended."
        case "unavailable": "Conspectus is temporarily unavailable. Please try again shortly."
        default: message.map { $0.prefix(1).uppercased() + $0.dropFirst() } ?? "Something went wrong (\(code))."
        }
    }
}
