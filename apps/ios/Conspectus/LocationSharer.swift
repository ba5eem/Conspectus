import CoreLocation
import Foundation
import Observation
import UIKit
import ConspectusKit

/// Shares this phone's location with one event at a time (I3, ADR 0041), only after the person opts in.
///
/// While sharing, the app keeps receiving positions in the background (iOS shows its location indicator) and
/// keeps one fix per reporting interval. Every point is a real fix with its own measurement time (#59): when
/// iOS sends no new fixes (a still phone, no signal), nothing is invented, so the map shows the last position
/// as old. Fixes queue on disk and are sent in batches, so a backlog from no signal is uploaded later. Sharing stops when the person stops it, when the event ends, or when the server
/// says it has stopped (the owner turned it off, the person was removed, signed out or deleted the account).
@MainActor @Observable
final class LocationSharer {
    struct Active: Codable, Equatable {
        let eventId: String
        let eventName: String
        var name: String
        var interval: Int
        let endsAt: Date
    }

    enum Problem: Equatable {
        case permissionDenied
        case stopped(String)
    }

    private(set) var active: Active?
    private(set) var lastSent: Date?
    private(set) var pending = 0
    private(set) var problem: Problem?
    private(set) var authorization: CLAuthorizationStatus

    private let manager = CLLocationManager()
    private var api: (() -> APIClient)?
    private var updates: Task<Void, Never>?
    private var endTimer: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    private var background: CLBackgroundActivitySession?
    private var session: CLServiceSession?
    private var throttle = SharingThrottle(interval: 30)
    private var flushing = false
    private let queue: LocationQueue
    private static let storeKey = "locationShare"

    init() {
        authorization = manager.authorizationStatus
        let dir = URL.applicationSupportDirectory.appending(path: "Sharing", directoryHint: .isDirectory)
        queue = LocationQueue(file: dir.appending(path: "queue.json"))
    }

    func attach(_ api: @escaping () -> APIClient) { self.api = api }

    func isSharing(_ eventId: String) -> Bool { active?.eventId == eventId }

    // MARK: Start and stop

    /// Opts in on the server, then starts location updates. Asks for permission first if needed.
    func start(event: EventSummary, name: String) async throws {
        guard let api else { return }
        problem = nil
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
            // Wait for the person's answer to the system prompt.
            for _ in 0..<600 where manager.authorizationStatus == .notDetermined { try? await Task.sleep(for: .milliseconds(250)) }
        }
        authorization = manager.authorizationStatus
        guard authorization == .authorizedWhenInUse || authorization == .authorizedAlways else {
            problem = .permissionDenied
            throw SharingError.permissionDenied
        }
        if let current = active, current.eventId != event.id { await stop() }
        let interval = try await LocationService(api: api()).start(event.id, name: name)
        let a = Active(eventId: event.id, eventName: event.name, name: name, interval: interval, endsAt: event.endsAt)
        active = a
        save()
        begin(a)
    }

    /// The person stops sharing. Sends what is queued first, then tells the server.
    func stop() async {
        guard let a = active else { return }
        await flush()
        end(clearQueue: true)
        if let api { try? await LocationService(api: api()).stop(a.eventId) }
    }

    /// After launch: carries on sharing if the server still has this phone sharing.
    func resume() async {
        guard let api, let saved = load() else { return }
        do {
            let s = try await LocationService(api: api()).status(saved.eventId)
            guard s.sharing, Date() < saved.endsAt else { end(clearQueue: false); await flush(eventId: saved.eventId); await queue.clear(); return }
            var a = saved
            a.interval = s.intervalSeconds
            active = a
            authorization = manager.authorizationStatus
            begin(a)
        } catch let e as APIError where LocationService.isFinal(e) {
            end(clearQueue: true)
        } catch {
            // Offline: keep sharing locally; the queue uploads once the server is reachable.
            active = saved
            begin(saved)
        }
    }

    /// Signing out or deleting the account stops sharing on this phone (the server stops it too).
    func signedOut() {
        end(clearQueue: true)
    }

    private func begin(_ a: Active) {
        throttle = SharingThrottle(interval: TimeInterval(a.interval))
        updates?.cancel()
        if session == nil { session = CLServiceSession(authorization: .whenInUse) }
        background = CLBackgroundActivitySession()
        updates = Task { [weak self] in
            do {
                for try await update in CLLocationUpdate.liveUpdates(.fitness) {
                    guard let self, !Task.isCancelled else { return }
                    if update.authorizationDenied || update.authorizationDeniedGlobally {
                        // Permission revoked: stop for real and say so, rather than looking like a quiet phone (#59).
                        await self.halt(.stopped("Location access for Conspectus was turned off, so sharing stopped. Turn it back on in Settings to share again."))
                        return
                    }
                    if let loc = update.location { await self.received(loc) }
                }
            } catch {}
            // The stream ended or failed without being cancelled: no more measurements will arrive.
            guard let self, !Task.isCancelled, self.active != nil else { return }
            await self.halt(.stopped("Location updates stopped on this phone, so sharing stopped. Start sharing again to continue."))
        }
        // Heartbeat (#59): a liveness check, never a measurement. Positions are only ever real fixes with their own
        // measurement time, so a phone that stops getting fixes shows its last position as old, not as current.
        // Each interval it retries the queued backlog and asks the server whether sharing is still on, so the app
        // notices promptly when sharing was stopped there (organiser, removal, sign-out elsewhere).
        heartbeat?.cancel()
        heartbeat = Task { [weak self] in
            while !Task.isCancelled {
                guard let interval = self?.active?.interval else { return }
                try? await Task.sleep(for: .seconds(interval))
                guard !Task.isCancelled, let self, let a = self.active else { return }
                if self.pending > 0 { await self.flush() }
                guard self.active != nil else { return }
                if Date().timeIntervalSince(self.lastSent ?? .distantPast) < TimeInterval(a.interval) { continue }
                guard let api = self.api else { continue }
                switch await LocationService(api: api()).liveness(a.eventId) {
                case .stopped(let e):
                    self.problem = .stopped(Self.stoppedText(e))
                    self.end(clearQueue: true)
                    return
                case .sharing(let seconds) where seconds != a.interval:
                    var next = a
                    next.interval = seconds
                    self.active = next
                    self.throttle.interval = TimeInterval(seconds)
                    self.save()
                case .sharing, .unknown:
                    break // unknown: offline or server trouble, keep sharing locally
                }
            }
        }
        endTimer?.cancel()
        let ends = a.endsAt
        endTimer = Task { [weak self] in
            let wait = ends.timeIntervalSinceNow
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            guard !Task.isCancelled, let self else { return }
            await self.flush()
            self.problem = .stopped("The event has ended, so sharing stopped.")
            self.end(clearQueue: true)
        }
        Task { await flush() }
    }

    /// Stops sharing because this phone can no longer measure (permission revoked, location stream ended):
    /// sends what is queued, tells the server, and shows why.
    private func halt(_ reason: Problem) async {
        guard active != nil else { return }
        await stop()
        problem = reason
    }

    private func end(clearQueue: Bool) {
        updates?.cancel(); updates = nil
        heartbeat?.cancel(); heartbeat = nil
        endTimer?.cancel(); endTimer = nil
        background?.invalidate(); background = nil
        session?.invalidate(); session = nil
        active = nil
        lastSent = nil
        UserDefaults.standard.removeObject(forKey: Self.storeKey)
        if clearQueue { Task { await queue.clear(); pending = 0 } }
    }

    // MARK: Positions

    private func received(_ loc: CLLocation) async {
        guard active != nil, loc.horizontalAccuracy >= 0, loc.horizontalAccuracy < 1000 else { return }
        await keep(lat: loc.coordinate.latitude, lon: loc.coordinate.longitude, accuracy: loc.horizontalAccuracy, at: loc.timestamp)
    }

    private func keep(lat: Double, lon: Double, accuracy: Double, at date: Date) async {
        guard active != nil, throttle.accept(date) else { return }
        await queue.append(LocationPoint(at: date, lat: lat, lon: lon, accuracy: accuracy))
        pending = await queue.count
        await flush()
    }

    /// Sends queued fixes, oldest first, in batches of 100.
    func flush(eventId: String? = nil) async {
        guard !flushing, let api, let id = eventId ?? active?.eventId else { return }
        flushing = true
        defer { flushing = false }
        while true {
            let batch = await queue.peek(100)
            if batch.isEmpty { break }
            do {
                let r = try await LocationService(api: api()).upload(id, points: batch)
                await queue.remove(batch) // rejected points (too close together, outside the event) are not retried
                lastSent = Date()
                if var a = active, a.interval != r.intervalSeconds {
                    a.interval = r.intervalSeconds
                    active = a
                    throttle.interval = TimeInterval(r.intervalSeconds)
                    save()
                }
            } catch let e as APIError where LocationService.isFinal(e) {
                problem = .stopped(Self.stoppedText(e))
                end(clearQueue: true)
                break
            } catch {
                break // offline or server trouble: keep the queue and try with the next fix
            }
        }
        pending = await queue.count
    }

    static func stoppedText(_ e: APIError) -> String {
        switch e.code {
        case "sharing_off": "The event's organiser turned off location sharing, so sharing stopped."
        case "event_not_live": "The event is no longer live, so sharing stopped."
        case "not_sharing": "Sharing was stopped for this event."
        case "not_found": "You no longer have access to this event, so sharing stopped."
        case "unauthenticated": "You were signed out, so sharing stopped."
        default: "Sharing stopped: \(e.userMessage)"
        }
    }

    func clearProblem() { problem = nil }

    // MARK: Persistence

    private func save() {
        if let active, let data = try? JSONEncoder().encode(active) { UserDefaults.standard.set(data, forKey: Self.storeKey) }
    }

    private func load() -> Active? {
        UserDefaults.standard.data(forKey: Self.storeKey).flatMap { try? JSONDecoder().decode(Active.self, from: $0) }
    }
}

enum SharingError: Error { case permissionDenied }
