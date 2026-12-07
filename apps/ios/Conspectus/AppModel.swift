import Foundation
import Observation
import ConspectusKit

/// App-wide state: which server, and whether someone is signed in.
@MainActor @Observable
final class AppModel {
    /// `reconnecting`: a session is stored but couldn't be verified (offline, server trouble) and no account is
    /// remembered to show meanwhile. Nothing is cleared; the check is retried.
    enum Phase: Equatable { case loading, reconnecting, signedOut, signedIn(User) }

    private(set) var phase: Phase = .loading
    private(set) var server: Server
    private(set) var api: APIClient
    var auth: AuthService { AuthService(api: api) }
    let sharer = LocationSharer()

    init() {
        #if DEBUG
        let saved = UserDefaults.standard.string(forKey: "server").flatMap(Server.init(rawValue:)) ?? .production
        #else
        let saved = Server.production
        #endif
        server = saved
        api = Self.client(for: saved)
        #if DEBUG
        // UI tests start signed out: `-resetSession YES`.
        if UserDefaults.standard.bool(forKey: "resetSession") { api.tokens.save(nil) }
        #endif
        sharer.attach { [unowned self] in self.api }
    }

    private static func client(for server: Server) -> APIClient {
        // One Keychain entry per server, so switching servers in debug builds never mixes sessions.
        APIClient(server: server, tokens: KeychainTokenStore(account: server.rawValue))
    }

    private var recheck: Task<Void, Never>?
    private var userKey: String { "user.\(server.rawValue)" }

    /// Checks the stored session on launch (#76). Only a definitive answer (no token, or 401) signs out and
    /// clears this phone's sharing state and queued locations. Offline or with the server in trouble, the
    /// person stays signed in as last known, sharing carries on locally, and the check is retried.
    func restore() async {
        recheck?.cancel(); recheck = nil
        switch await auth.checkSession() {
        case .signedIn(let user):
            signedIn(user)
            await sharer.resume()
        case .signedOut:
            forgetUser()
            phase = .signedOut
            sharer.signedOut()
        case .unverified:
            phase = cachedUser().map(Phase.signedIn) ?? .reconnecting
            await sharer.resume() // its own offline path keeps the saved share and the queue
            scheduleRecheck()
        }
    }

    /// Retries the session check with backoff until the server answers definitively.
    private func scheduleRecheck() {
        recheck?.cancel()
        recheck = Task { [weak self] in
            var wait = 10.0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(wait))
                guard !Task.isCancelled, let self else { return }
                switch await self.auth.checkSession() {
                case .signedIn(let user):
                    self.signedIn(user)
                    await self.sharer.flush()
                    return
                case .signedOut:
                    self.forgetUser()
                    self.phase = .signedOut
                    self.sharer.signedOut()
                    return
                case .unverified:
                    wait = min(wait * 2, 300)
                }
            }
        }
    }

    func retryNow() { Task { await restore() } }

    func signedIn(_ user: User) {
        phase = .signedIn(user)
        if let data = try? JSONEncoder().encode(user) { UserDefaults.standard.set(data, forKey: userKey) }
    }

    private func cachedUser() -> User? {
        UserDefaults.standard.data(forKey: userKey).flatMap { try? JSONDecoder().decode(User.self, from: $0) }
    }

    private func forgetUser() { UserDefaults.standard.removeObject(forKey: userKey) }

    func signOut() async {
        recheck?.cancel(); recheck = nil
        await sharer.stop()
        await auth.signOut()
        forgetUser()
        phase = .signedOut
    }

    func accountDeleted() { recheck?.cancel(); recheck = nil; forgetUser(); sharer.signedOut(); phase = .signedOut }

    #if DEBUG
    func use(_ server: Server) {
        guard server != self.server else { return }
        UserDefaults.standard.set(server.rawValue, forKey: "server")
        self.server = server
        recheck?.cancel(); recheck = nil
        sharer.signedOut()
        api = Self.client(for: server)
        phase = .loading
        Task { await restore() }
    }
    #endif
}
