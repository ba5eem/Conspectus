import Foundation
import Security

/// Keeps the session token in the Keychain, readable only on this device after it has been unlocked once.
/// A copy is also held in memory, so a Keychain failure never breaks the running session (it only means
/// signing in again after the next launch).
public final class KeychainTokenStore: TokenStore, @unchecked Sendable {
    private let service: String
    private let account: String
    private let lock = NSLock()
    private var cached: String??
    private var status: OSStatus = errSecSuccess
    /// The last Keychain status from `save`, for diagnostics.
    public var lastStatus: OSStatus { lock.withLock { status } }

    public init(service: String = "dev.cyclebyte.conspectus.session", account: String) {
        self.service = service
        self.account = account
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    public func load() -> String? {
        if let cached = lock.withLock({ cached }) { return cached }
        let value = readKeychain()
        lock.withLock { cached = .some(value) }
        return value
    }

    private func readKeychain() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func save(_ token: String?) {
        lock.withLock { cached = .some(token) }
        SecItemDelete(query as CFDictionary)
        guard let token else { return }
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let result = SecItemAdd(q as CFDictionary, nil)
        lock.withLock { status = result }
    }
}
