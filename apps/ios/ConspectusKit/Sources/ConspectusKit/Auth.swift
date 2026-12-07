import Foundation

/// The outcome of checking a stored session on launch (#76).
public enum SessionCheck: Equatable, Sendable {
    case signedIn(User)
    /// No stored token, or the server answered 401: the session is gone.
    case signedOut
    /// The server couldn't be reached or didn't give a definitive answer. Keep the session and local data.
    case unverified
}

public struct User: Codable, Equatable, Sendable {
    public let id: String
    public let email: String
    public init(id: String, email: String) { self.id = id; self.email = email }
}

/// Sign-in with an emailed one-time code (the same flow as the website), sign-out and account deletion.
public struct AuthService: Sendable {
    public let api: APIClient
    public init(api: APIClient) { self.api = api }

    private struct Ok: Decodable {}
    private struct Me: Decodable { let user: User }
    private struct Verified: Decodable { let user: User; let token: String }

    /// Asks the server to email a 6-digit code. The answer is the same whether or not the address has an
    /// account, so this never reveals who uses Conspectus.
    public func requestCode(email: String) async throws {
        let _: Ok = try await api.send("POST", "/api/auth/request-code", body: ["email": Self.normalize(email)])
    }

    /// Exchanges the code for an app session token and stores it.
    @discardableResult
    public func verify(email: String, code: String) async throws -> User {
        let r: Verified = try await api.send("POST", "/api/auth/verify",
                                             body: ["email": Self.normalize(email), "code": code, "client": "app"])
        api.tokens.save(r.token)
        return r.user
    }

    /// The signed-in user, or nil when there is no valid session.
    public func me() async throws -> User? {
        guard api.isSignedIn else { return nil }
        do {
            let r: Me = try await api.send("GET", "/api/auth/me")
            return r.user
        } catch let e as APIError where e.status == 401 {
            return nil
        }
    }

    /// Checks the stored session without ever treating "couldn't ask" as "signed out" (#76): only a missing
    /// token or a definitive 401 is `.signedOut`. Offline, timeouts, server errors and rate limits are
    /// `.unverified`, and the token (and with it the person's queued data) is kept.
    public func checkSession() async -> SessionCheck {
        guard api.isSignedIn else { return .signedOut }
        do {
            return try await me().map(SessionCheck.signedIn) ?? .signedOut
        } catch {
            return .unverified
        }
    }

    /// Ends the session on the server (best effort) and forgets the token.
    public func signOut() async {
        _ = try? await api.send("POST", "/api/auth/logout", as: Ok.self)
        api.tokens.save(nil)
    }

    /// Deletes the account. `email` must be the signed-in address, retyped by the person.
    public func deleteAccount(confirmEmail email: String) async throws {
        let _: Ok = try await api.send("POST", "/api/account/delete", body: ["email": Self.normalize(email)])
        api.tokens.save(nil)
    }

    public static func normalize(_ email: String) -> String {
        email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// A light check before asking the server (which validates properly).
    public static func looksLikeEmail(_ email: String) -> Bool {
        let e = normalize(email)
        guard e.count <= 254, let at = e.firstIndex(of: "@"), at != e.startIndex else { return false }
        let domain = e[e.index(after: at)...]
        return domain.contains(".") && !domain.hasPrefix(".") && !domain.hasSuffix(".") && !e.contains(" ")
    }

    public static func isCode(_ code: String) -> Bool {
        code.count == 6 && code.allSatisfy(\.isASCII) && code.allSatisfy(\.isNumber)
    }
}
