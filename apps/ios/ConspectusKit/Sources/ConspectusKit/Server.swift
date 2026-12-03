import Foundation

/// Which Conspectus deployment the app talks to. Release builds use production only; debug builds can
/// switch to the local development stack (`docker compose up` on the Mac) for simulator testing.
public enum Server: String, CaseIterable, Sendable, Codable {
    case production
    case local

    public var baseURL: URL {
        switch self {
        case .production: URL(string: "https://conspectus.cyclebyte.dev")!
        case .local: URL(string: "http://conspectus.localhost:8080")!
        }
    }

    public var label: String {
        switch self {
        case .production: "Conspectus"
        case .local: "Local development"
        }
    }

    /// Builds an API URL under this server, e.g. `url("/api/auth/me")`.
    public func url(_ path: String) -> URL {
        precondition(path.hasPrefix("/"), "API paths start with /")
        return URL(string: path, relativeTo: baseURL)!.absoluteURL
    }
}
