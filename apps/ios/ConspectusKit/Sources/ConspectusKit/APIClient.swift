import Foundation

/// Where the app keeps its session token. The app uses the Keychain; tests use memory.
public protocol TokenStore: Sendable {
    func load() -> String?
    func save(_ token: String?)
}

public final class MemoryTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var token: String?
    public init(_ token: String? = nil) { self.token = token }
    public func load() -> String? { lock.withLock { token } }
    public func save(_ token: String?) { lock.withLock { self.token = token } }
}

/// Talks to the Conspectus API with the app's bearer session token (ADR 0040).
public final class APIClient: Sendable {
    public let server: Server
    public let tokens: TokenStore
    private let session: URLSession

    public init(server: Server, tokens: TokenStore, session: URLSession = .shared) {
        self.server = server
        self.tokens = tokens
        self.session = session
    }

    public var isSignedIn: Bool { tokens.load() != nil }

    /// Sends a request and decodes the JSON answer. Throws `APIError` for non-2xx answers; a 401 also
    /// forgets the stored token, because the session is gone (expired, signed out elsewhere, account deleted).
    public func send<T: Decodable>(_ method: String, _ path: String, body: (any Encodable)? = nil, as: T.Type = T.self) async throws -> T {
        var req = URLRequest(url: server.url(path))
        req.httpMethod = method
        req.timeoutInterval = 20
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token = tokens.load() { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        } else if method != "GET" {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = Data("{}".utf8)
        }
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw APIError(status: 0, code: "offline", message: "You appear to be offline. Check your connection and try again.")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let e = APIError.decode(status: status, data: data, retryAfterHeader: (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Retry-After"))
            if status == 401 && path != "/api/auth/verify" { tokens.save(nil) }
            throw e
        }
        do {
            return try JSONDecoder.conspectus.decode(T.self, from: data)
        } catch {
            throw APIError(status: status, code: "bad_response", message: "Conspectus sent an answer this version of the app doesn't understand. Please update the app.")
        }
    }
}

extension JSONDecoder {
    /// ISO 8601 dates with or without fractional seconds, as the API sends them.
    public static var conspectus: JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let s = try decoder.singleValueContainer().decode(String.self)
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = f.date(from: s) { return date }
            f.formatOptions = [.withInternetDateTime]
            if let date = f.date(from: s) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "bad date \(s)"))
        }
        return d
    }
}
