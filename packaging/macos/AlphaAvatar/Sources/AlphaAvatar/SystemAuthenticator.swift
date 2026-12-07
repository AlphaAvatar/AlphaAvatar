#if canImport(AppKit)
import Foundation
import HostCore
import LocalAuthentication

/// The operating system's authentication of whoever uses this Mac (Touch ID, password): its
/// prompt names what is approved; cancelling it decides nothing.
final class SystemAuthenticator: Authenticator, @unchecked Sendable {
    private let lock = NSLock()
    private var context: LAContext?

    func authenticate(reason: String) async -> AuthResult {
        let context = LAContext()
        lock.withLock { self.context = context }
        defer { lock.withLock { if self.context === context { self.context = nil } } }
        do {
            return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) ? .verified : .failed
        } catch let error as LAError {
            switch error.code {
            case .userCancel, .appCancel, .systemCancel: return .canceled
            default: return .failed
            }
        } catch {
            return .failed
        }
    }

    func cancel() {
        lock.withLock { context }?.invalidate()
    }
}
#endif
