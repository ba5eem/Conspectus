import Foundation

/// A JSON value of unknown type (device readings).
public enum JSONValue: Codable, Equatable, Sendable {
    case number(Double), string(String), bool(Bool), null, other

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else { self = .other }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .bool(let b): try c.encode(b)
        case .null, .other: try c.encodeNil()
        }
    }
}

public struct MapCenter: Codable, Hashable, Sendable {
    public let lat: Double?
    public let lon: Double?
    public let zoom: Double?
}

/// Lifecycle states (packages/shared/src/lifecycle.ts).
public enum EventPhase: Sendable, Equatable {
    case upcoming, live, ended, failed

    public init(state: String) {
        switch state {
        case "preflight", "active", "post_event": self = .live
        case "destroying", "destroyed": self = .ended
        case "failed": self = .failed
        default: self = .upcoming // draft, scheduled, provisioning
        }
    }
}

/// An event the signed-in person can see (as owner, or invited as observer, analyst or operator).
public struct EventSummary: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let description: String?
    public let state: String
    public let role: String
    public let timezone: String?
    public let startsAt: Date
    public let endsAt: Date
    public let expectedIntervalSeconds: Int?
    public let mapCenter: MapCenter?

    public var phase: EventPhase { EventPhase(state: state) }

    // Identity is the id (a refreshed copy of the same event is the same navigation destination).
    public func hash(into h: inout Hasher) { h.combine(id) }

    /// "Data being collected" vs. the post-event period where devices may still upload but the event is over.
    public var isCollecting: Bool { state == "preflight" || state == "active" }
}

public struct Position: Codable, Equatable, Sendable {
    public let lat: Double
    public let lon: Double
    public let source: String?
}

public struct Device: Codable, Identifiable, Equatable, Sendable {
    public let deviceId: String
    public let name: String?
    public let revoked: Bool
    public let position: Position?
    public let lastMeasuredAt: Date?
    public let lastReceivedAt: Date?
    public let values: [String: JSONValue]
    public let online: Bool
    public let color: String?
    public let simulated: Bool?
    public let groupIds: [String]?

    public var id: String { deviceId }
    public var displayName: String { (name?.isEmpty == false ? name : nil) ?? deviceId }
    /// When the device was last heard from (received time, or measured time where only that is known).
    public var lastSeen: Date? { lastReceivedAt ?? lastMeasuredAt }

    private enum CodingKeys: String, CodingKey {
        case deviceId, name, revoked, position, lastMeasuredAt, lastReceivedAt, values, online, color, simulated, groupIds
    }

    // The public demo sends a reduced device (no revoked, received time or colour), so those are optional.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        deviceId = try c.decode(String.self, forKey: .deviceId)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        revoked = try c.decodeIfPresent(Bool.self, forKey: .revoked) ?? false
        position = try c.decodeIfPresent(Position.self, forKey: .position)
        lastMeasuredAt = try c.decodeIfPresent(Date.self, forKey: .lastMeasuredAt)
        lastReceivedAt = try c.decodeIfPresent(Date.self, forKey: .lastReceivedAt)
        values = try c.decodeIfPresent([String: JSONValue].self, forKey: .values) ?? [:]
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? false
        color = try c.decodeIfPresent(String.self, forKey: .color)
        simulated = try c.decodeIfPresent(Bool.self, forKey: .simulated)
        groupIds = try c.decodeIfPresent([String].self, forKey: .groupIds)
    }
}

public struct LiveCounts: Codable, Equatable, Sendable {
    public let accepted: Int
    public let alerts: Int
}

/// Map state for a live event (same shape as `GET /api/events/:id/state` and the live push snapshot).
public struct LiveState: Codable, Equatable, Sendable {
    public let devices: [Device]
    public let counts: LiveCounts?
}

public struct EventAlert: Codable, Identifiable, Equatable, Sendable {
    public let id: Int
    public let kind: String
    public let deviceId: String
    public let message: String?
    public let severity: String
    public let status: String
    public let historical: Bool
    public let createdAt: Date
    public let measuredAt: Date?

    public var isCurrent: Bool { status != "resolved" && !historical }

    public init(id: Int, kind: String, deviceId: String, message: String?, severity: String, status: String,
                historical: Bool, createdAt: Date, measuredAt: Date?) {
        self.id = id; self.kind = kind; self.deviceId = deviceId; self.message = message; self.severity = severity
        self.status = status; self.historical = historical; self.createdAt = createdAt; self.measuredAt = measuredAt
    }
}

public struct FieldDef: Codable, Equatable, Sendable {
    public let name: String
    public let label: String?
    public let type: String
    public let unit: String?
    public init(name: String, label: String?, type: String, unit: String?) {
        self.name = name; self.label = label; self.type = type; self.unit = unit
    }
}

public struct Geofence: Codable, Identifiable, Equatable, Sendable {
    public struct Geometry: Codable, Equatable, Sendable {
        public let type: String
        public let coordinates: [[[Double]]]
    }
    public let id: String
    public let name: String
    public let active: Bool
    public let geometry: Geometry

    public init(id: String, name: String, active: Bool, geometry: Geometry) {
        self.id = id; self.name = name; self.active = active; self.geometry = geometry
    }

    /// The outer ring as (lat, lon) pairs; GeoJSON stores (lon, lat).
    public var ring: [(lat: Double, lon: Double)] {
        (geometry.coordinates.first ?? []).compactMap { $0.count >= 2 ? (lat: $0[1], lon: $0[0]) : nil }
    }
}

/// An event's telemetry schema, reduced to what the app shows: field labels and units, display order, and
/// which keys are not readings (the message envelope, and the fields mapped to the map position).
public struct EventSchema: Equatable, Sendable {
    public static let envelopeKeys: Set<String> = ["message_id", "device_id", "timestamp"]
    public let byName: [String: FieldDef]
    public let order: [String]
    public let hidden: Set<String>

    public init(fields: [FieldDef] = [], mapping: [String: String] = [:]) {
        byName = Dictionary(fields.map { ($0.name, $0) }, uniquingKeysWith: { a, _ in a })
        order = fields.map(\.name)
        let position = [mapping["latitude"], mapping["longitude"]].compactMap { $0 }
        // Without a schema mapping, the usual coordinate names are the position.
        hidden = Self.envelopeKeys.union(position.isEmpty ? ["lat", "lon", "lng", "latitude", "longitude"] : Set(position))
    }

    /// Readings to show for a device: schema fields first (in schema order), then any extra keys A-Z.
    public func readings(_ values: [String: JSONValue]) -> [(key: String, value: JSONValue)] {
        let shown = values.filter { !hidden.contains($0.key) && $0.value != .other }
        let known = order.compactMap { k in shown[k].map { (key: k, value: $0) } }
        let extra = shown.filter { byName[$0.key] == nil }.sorted { $0.key < $1.key }.map { (key: $0.key, value: $0.value) }
        return known + extra
    }
}

/// Formats a reading with its unit and the field's label.
public enum Reading {
    public static func label(_ name: String, fields: [String: FieldDef]) -> String {
        fields[name]?.label ?? name.replacingOccurrences(of: "_", with: " ").capitalized
    }

    public static func value(_ v: JSONValue, unit: String?) -> String {
        let text: String
        switch v {
        case .number(let n):
            text = n == n.rounded() && abs(n) < 1e12 ? String(Int(n)) : n.formatted(.number.precision(.fractionLength(0...3)))
        case .string(let s): text = s
        case .bool(let b): text = b ? "Yes" : "No"
        case .null, .other: text = "–"
        }
        guard let unit, !unit.isEmpty, case .number = v else { return text }
        return "\(text) \(unit)"
    }
}
