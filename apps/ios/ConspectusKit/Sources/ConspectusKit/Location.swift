import Foundation

/// Whether the signed-in person can share, or is sharing, their phone's location with an event (I3, ADR 0041).
public struct SharingStatus: Codable, Equatable, Sendable {
    public let available: Bool
    /// sharing_off, event_not_live or no_position_fields when not available.
    public let reason: String?
    public let message: String?
    public let sharing: Bool
    public let name: String?
    public let deviceId: String?
    public let intervalSeconds: Int
    public let endsAt: Date

    public init(available: Bool, reason: String?, message: String?, sharing: Bool, name: String?, deviceId: String?, intervalSeconds: Int, endsAt: Date) {
        self.available = available; self.reason = reason; self.message = message; self.sharing = sharing
        self.name = name; self.deviceId = deviceId; self.intervalSeconds = intervalSeconds; self.endsAt = endsAt
    }

    /// Plain-language reason sharing isn't offered.
    public var unavailableText: String? {
        switch reason {
        case nil: nil
        case "sharing_off": "The event's organiser has turned off location sharing."
        case "event_not_live": "You can share your location while the event is live."
        case "no_position_fields": "This event's map isn't set up to show positions yet."
        default: message.map { $0.prefix(1).uppercased() + $0.dropFirst() }
        }
    }
}

/// One position fix, as sent to the server. `id` makes re-sending a backlog safe.
public struct LocationPoint: Codable, Equatable, Sendable {
    public let id: String
    public let t: String
    public let lat: Double
    public let lon: Double
    public let accuracy: Double?

    public init(id: String = UUID().uuidString.lowercased(), at date: Date, lat: Double, lon: Double, accuracy: Double?) {
        self.id = id
        self.t = date.formatted(.iso8601.year().month().day().time(includingFractionalSeconds: true).timeZone(separator: .omitted))
        self.lat = (lat * 1e6).rounded() / 1e6
        self.lon = (lon * 1e6).rounded() / 1e6
        self.accuracy = accuracy.map { ($0 * 10).rounded() / 10 }
    }
}

public struct UploadResult: Decodable, Equatable, Sendable {
    public let accepted: Int
    public let duplicates: Int
    public let rejected: Int
    public let intervalSeconds: Int
}

public enum Liveness: Equatable, Sendable {
    case sharing(intervalSeconds: Int)
    case stopped(APIError)
    case unknown
}

public struct LocationService: Sendable {
    public let api: APIClient
    public init(api: APIClient) { self.api = api }

    private struct Started: Decodable { let sharing: Bool; let name: String; let deviceId: String; let intervalSeconds: Int }
    private struct Stopped: Decodable { let sharing: Bool }

    public func status(_ eventId: String) async throws -> SharingStatus {
        try await api.send("GET", "/api/events/\(eventId)/location-sharing")
    }

    /// Opts in (or renames). Returns the reporting interval in seconds.
    @discardableResult
    public func start(_ eventId: String, name: String) async throws -> Int {
        let r: Started = try await api.send("PUT", "/api/events/\(eventId)/location-sharing", body: ["name": name])
        return r.intervalSeconds
    }

    public func stop(_ eventId: String) async throws {
        let _: Stopped = try await api.send("DELETE", "/api/events/\(eventId)/location-sharing")
    }

    public func upload(_ eventId: String, points: [LocationPoint]) async throws -> UploadResult {
        struct Body: Encodable { let points: [LocationPoint] }
        return try await api.send("POST", "/api/events/\(eventId)/locations", body: Body(points: points))
    }

    /// Errors after which the phone must stop sharing (rather than keep the point and retry later).
    /// Whether sharing is still on, asked without sending any position (#59). Used as the heartbeat: a liveness
    /// check is never recorded as a measurement. `.unknown` (offline, server trouble) keeps sharing locally.
    public func liveness(_ eventId: String) async -> Liveness {
        do {
            let s = try await status(eventId)
            return s.sharing ? .sharing(intervalSeconds: s.intervalSeconds) : .stopped(APIError(status: 409, code: "not_sharing"))
        } catch let e as APIError where Self.isFinal(e) {
            return .stopped(e)
        } catch {
            return .unknown
        }
    }

    public static func isFinal(_ e: APIError) -> Bool {
        e.status == 401 || e.status == 403 || e.status == 404 || e.status == 409
    }
}

/// Keeps one fix per reporting interval: the server refuses readings closer together than that.
public struct SharingThrottle: Sendable {
    public var interval: TimeInterval
    public private(set) var last: Date?

    public init(interval: TimeInterval) { self.interval = interval }

    public mutating func accept(_ date: Date) -> Bool {
        if let last, date.timeIntervalSince(last) < interval { return false }
        last = date
        return true
    }
}

/// Fixes waiting to be sent, kept on disk so a backlog survives no signal, a locked phone or a relaunch.
/// Oldest first; at most `limit` points (the oldest are dropped beyond that).
public actor LocationQueue {
    private let file: URL
    private let limit: Int
    private var points: [LocationPoint]

    public init(file: URL, limit: Int = 2000) {
        self.file = file
        self.limit = limit
        points = (try? JSONDecoder().decode([LocationPoint].self, from: Data(contentsOf: file))) ?? []
    }

    public var count: Int { points.count }

    public func append(_ p: LocationPoint) {
        points.append(p)
        if points.count > limit { points.removeFirst(points.count - limit) }
        save()
    }

    public func peek(_ n: Int) -> [LocationPoint] { Array(points.prefix(n)) }

    /// Removes sent points (by id, so points added meanwhile are kept).
    public func remove(_ sent: [LocationPoint]) {
        let ids = Set(sent.map(\.id))
        points.removeAll { ids.contains($0.id) }
        save()
    }

    public func clear() { points = []; save() }

    private func save() {
        if points.isEmpty { try? FileManager.default.removeItem(at: file); return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(points).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
