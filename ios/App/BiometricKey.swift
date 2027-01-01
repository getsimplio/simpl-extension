import Foundation
import LocalAuthentication
import Security

/// A random key in the Keychain that iOS gives out only after Face ID or Touch ID.
/// The page encrypts the wallet password with it, so neither side holds the password.
/// Enrolling a new face or finger makes iOS drop the key.
enum BiometricKey {
    private static let service = "io.getsimpl.wallet.biometric"

    static func kind() -> String {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return "none" }
        return context.biometryType == .faceID ? "face" : "touch"
    }

    static func create(id: String, reason: String) async throws -> String {
        let context = try await authenticate(reason)

        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess,
              let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, nil)
        else { throw NativeError.failed }

        // One wallet per app: an older key has no use left.
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
        let status = SecItemAdd([
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: id,
            kSecAttrAccessControl: access,
            kSecUseAuthenticationContext: context,
            kSecValueData: Data(bytes),
        ] as CFDictionary, nil)
        guard status == errSecSuccess else { throw NativeError.failed }
        return Data(bytes).base64EncodedString()
    }

    static func read(id: String, reason: String) async throws -> String {
        let context = try await authenticate(reason)
        let query = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: id,
            kSecUseAuthenticationContext: context,
            kSecReturnData: true,
        ] as CFDictionary
        return try await Task.detached {
            var item: CFTypeRef?
            guard SecItemCopyMatching(query, &item) == errSecSuccess, let data = item as? Data else {
                throw NativeError.failed
            }
            return data.base64EncodedString()
        }.value
    }

    private static func authenticate(_ reason: String) async throws -> LAContext {
        let context = LAContext()
        context.localizedFallbackTitle = ""
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else {
            throw NativeError.unavailable
        }
        do {
            _ = try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
            return context
        } catch let error as LAError {
            switch error.code {
            case .userCancel, .systemCancel, .appCancel, .userFallback: throw NativeError.cancelled
            case .biometryLockout, .biometryNotEnrolled, .biometryNotAvailable: throw NativeError.unavailable
            default: throw NativeError.failed
            }
        }
    }
}
