import Foundation

/// How fresh the map is.
public enum FeedStatus: Equatable, Sendable {
    case connecting
    /// Pushed over the live WebSocket.
    case live
    /// The socket is down; the app polls every few seconds.
    case polling
    /// Neither works (no connection). The last data is kept and shown as stale.
    case offline(since: Date)
    /// The event's environment is no longer live (ended, or not started yet).
    case notLive
    /// The invitation was removed, or the event no longer exists.
    case noAccess
    /// The session ended (signed out elsewhere, account deleted).
    case signedOut
}

/// One snapshot pushed by `GET /api/events/:id/live` (ADR 0010).
struct LiveSnapshot: Decodable {
    let type: String
    let state: LiveState?
    let alerts: [EventAlert]?
}

/// One delivery from a feed: new map state and/or alerts, and how fresh they are.
public struct FeedUpdate: Sendable {
    public let state: LiveState?
    public let alerts: [EventAlert]?
    public let status: FeedStatus
    public let at: Date
}

/// Something that keeps a map current: an invited event (`LiveFeed`) or a public demo (`DemoFeed`).
@MainActor
public protocol MapFeed: AnyObject {
    func start()
    func stop()
    func refresh() async
}

/// Keeps an event's map state current: WebSocket push like the website, with polling as the fallback,
/// reconnecting with backoff (1 s → 15 s). Close codes 4401 (session ended) and 4409 (event not live)
/// stop reconnecting. Deliveries go to `onUpdate` on the main actor.
@MainActor
public final class LiveFeed: MapFeed {
    public typealias Update = FeedUpdate

    private let api: APIClient
    private let eventId: String
    private let pollEvery: Duration
    private let onUpdate: @MainActor (Update) -> Void
    private var socket: URLSessionWebSocketTask?
    private var tasks: [Task<Void, Never>] = []
    private var status: FeedStatus = .connecting
    private var lastSuccess: Date?
    private var stopped = false

    public init(api: APIClient, eventId: String, pollEvery: Duration = .seconds(5), onUpdate: @escaping @MainActor (Update) -> Void) {
        self.api = api
        self.eventId = eventId
        self.pollEvery = pollEvery
        self.onUpdate = onUpdate
    }

    public func start() {
        stopped = false
        tasks.append(Task { [weak self] in await self?.pollLoop() })
        tasks.append(Task { [weak self] in await self?.socketLoop() })
    }

    public func stop() {
        stopped = true
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        tasks.forEach { $0.cancel() }
        tasks = []
    }

    /// Fetches once now (pull to refresh, returning to the foreground).
    public func refresh() async { await pollOnce() }

    private func publish(state: LiveState?, alerts: [EventAlert]?, status: FeedStatus) {
        self.status = status
        if state != nil { lastSuccess = Date() }
        onUpdate(Update(state: state, alerts: alerts, status: status, at: Date()))
    }

    private var isTerminal: Bool { [.notLive, .noAccess, .signedOut].contains(status) }

    // MARK: Polling (first paint, and whenever the socket is down)

    private func pollLoop() async {
        await pollOnce()
        while !Task.isCancelled && !stopped {
            try? await Task.sleep(for: pollEvery)
            if Task.isCancelled || stopped || isTerminal { return }
            if status != .live { await pollOnce() }
        }
    }

    private func pollOnce() async {
        do {
            async let s = EventsService(api: api).state(eventId)
            async let a = EventsService(api: api).alerts(eventId)
            let (state, alerts) = try await (s, a)
            publish(state: state, alerts: alerts, status: status == .live ? .live : .polling)
        } catch let e as APIError {
            switch (e.status, e.code) {
            case (401, _): publish(state: nil, alerts: nil, status: .signedOut)
            case (404, _), (403, _): publish(state: nil, alerts: nil, status: .noAccess)
            case (409, _): publish(state: nil, alerts: nil, status: .notLive)
            default: publish(state: nil, alerts: nil, status: .offline(since: offlineSince()))
            }
        } catch {
            publish(state: nil, alerts: nil, status: .offline(since: offlineSince()))
        }
    }

    private func offlineSince() -> Date {
        if case .offline(let since) = status { return since }
        return lastSuccess ?? Date()
    }

    // MARK: WebSocket push

    private func socketLoop() async {
        var retry: Duration = .seconds(1)
        while !Task.isCancelled && !stopped && !isTerminal {
            let closeCode = await runSocket()
            if Task.isCancelled || stopped { return }
            // 4401 means "this session may no longer watch this event": the session ended, or the invitation
            // was removed. One poll tells them apart (401 → signed out, 404 → no access).
            if closeCode == 4401 { status = .polling; await pollOnce(); if isTerminal { return }; continue }
            if closeCode == 4409 { publish(state: nil, alerts: nil, status: .notLive); return }
            if status == .live { status = .polling }
            try? await Task.sleep(for: retry)
            retry = min(retry * 2, .seconds(15))
        }
    }

    /// Runs one socket connection until it closes; returns the close code.
    private func runSocket() async -> Int {
        guard let token = api.tokens.load() else { return 4401 }
        var url = URLComponents(url: api.server.url("/api/events/\(eventId)/live"), resolvingAgainstBaseURL: false)!
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        var req = URLRequest(url: url.url!)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.webSocketTask(with: req)
        socket = task
        task.resume()
        defer { if socket === task { socket = nil } }
        while !Task.isCancelled && !stopped {
            do {
                let message = try await task.receive()
                guard case .string(let text) = message,
                      let snap = try? JSONDecoder.conspectus.decode(LiveSnapshot.self, from: Data(text.utf8)),
                      snap.type == "snapshot" else { continue }
                publish(state: snap.state, alerts: snap.alerts, status: .live)
            } catch {
                return task.closeCode.rawValue
            }
        }
        return task.closeCode.rawValue
    }
}

/// "Updated 12 s ago"-style freshness for a device or the whole map.
public enum Freshness {
    public static func ago(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "No data yet" }
        let s = max(0, Int(now.timeIntervalSince(date)))
        if s < 5 { return "Just now" }
        if s < 60 { return "\(s) s ago" }
        if s < 3600 { return "\(s / 60) min ago" }
        if s < 86400 { return "\(s / 3600) h ago" }
        return "\(s / 86400) d ago"
    }
}
