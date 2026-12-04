import Foundation
import Observation
import ConspectusKit

/// App-wide state: which server, and whether someone is signed in.
@MainActor @Observable
final class AppModel {
    enum Phase: Equatable { case loading, signedOut, signedIn(User) }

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

    /// Checks the stored session on launch. Offline with a stored token: stay signed in and retry later.
    func restore() async {
        guard api.isSignedIn else { phase = .signedOut; return }
        do {
            phase = try await auth.me().map(Phase.signedIn) ?? .signedOut
        } catch {
            phase = .signedOut
        }
        if case .signedIn = phase { await sharer.resume() } else { sharer.signedOut() }
    }

    func signedIn(_ user: User) { phase = .signedIn(user) }

    func signOut() async {
        await sharer.stop()
        await auth.signOut()
        phase = .signedOut
    }

    func accountDeleted() { sharer.signedOut(); phase = .signedOut }

    #if DEBUG
    func use(_ server: Server) {
        guard server != self.server else { return }
        UserDefaults.standard.set(server.rawValue, forKey: "server")
        self.server = server
        sharer.signedOut()
        api = Self.client(for: server)
        phase = .loading
        Task { await restore() }
    }
    #endif
}
