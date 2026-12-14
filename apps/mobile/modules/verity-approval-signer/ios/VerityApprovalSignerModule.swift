import CryptoKit
import ExpoModulesCore
import Foundation
import LocalAuthentication
import Security

public final class VerityApprovalSignerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("VerityApprovalSigner")

    AsyncFunction("availability") { () -> String in
      self.availability()
    }

    AsyncFunction("createKey") { () -> [String: String] in
      guard self.availability() == "available" else {
        throw SignerError.unavailable
      }
      let handle = UUID().uuidString.lowercased()
      var error: Unmanaged<CFError>?
      guard let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
        [.privateKeyUsage, .biometryCurrentSet], &error
      ) else { throw Self.failure(error) }
      let attributes: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
        kSecPrivateKeyAttrs as String: [
          kSecAttrIsPermanent as String: true,
          kSecAttrApplicationTag as String: Self.tag(handle),
          kSecAttrAccessControl as String: access,
        ],
      ]
      guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
        throw Self.failure(error)
      }
      guard let publicKey = SecKeyCopyPublicKey(key),
            let bytes = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
        SecItemDelete(Self.query(handle) as CFDictionary)
        throw Self.failure(error)
      }
      return ["handle": handle, "publicKey": bytes.base64EncodedString()]
    }

    AsyncFunction("deleteKey") { (handle: String) in
      guard UUID(uuidString: handle)?.uuidString.lowercased() == handle else {
        throw SignerError.invalidHandle
      }
      let status = SecItemDelete(Self.query(handle) as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else {
        throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
      }
    }

    AsyncFunction("sign") { (handle: String, text: String) -> String in
      guard UUID(uuidString: handle)?.uuidString.lowercased() == handle else {
        throw SignerError.invalidHandle
      }
      let context = LAContext()
      context.localizedReason = "Approve this Secret Safe operation"
      context.localizedFallbackTitle = ""
      context.touchIDAuthenticationAllowableReuseDuration = 0
      defer { context.invalidate() }
      var query = Self.query(handle)
      query[kSecReturnRef as String] = true
      query[kSecUseAuthenticationContext as String] = context
      var item: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &item)
      guard status == errSecSuccess, let item, CFGetTypeID(item) == SecKeyGetTypeID() else {
        throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
      }
      // kSecClassKey with kSecReturnRef returns a SecKey.
      let key = item as! SecKey
      var error: Unmanaged<CFError>?
      guard let signature = SecKeyCreateSignature(
        key, .ecdsaSignatureMessageX962SHA256, Data(text.utf8) as CFData, &error
      ) as Data? else { throw Self.failure(error) }
      return signature.base64EncodedString()
    }
  }

  private func availability() -> String {
    guard SecureEnclave.isAvailable else { return "hardware_unavailable" }
    var error: NSError?
    guard LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
      switch error?.code {
      case LAError.biometryNotEnrolled.rawValue: return "biometrics_not_enrolled"
      case LAError.biometryLockout.rawValue: return "biometrics_locked"
      case LAError.passcodeNotSet.rawValue: return "passcode_required"
      default: return "hardware_unavailable"
      }
    }
    return "available"
  }

  private static func tag(_ handle: String) -> Data {
    Data("global.heey.verity.safe-approval.\(handle)".utf8)
  }

  private static func query(_ handle: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassKey,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
      kSecAttrApplicationTag as String: tag(handle),
    ]
  }

  private static func failure(_ error: Unmanaged<CFError>?) -> Error {
    if let error { return error.takeRetainedValue() as Error }
    return SignerError.unavailable
  }

  private enum SignerError: Error {
    case unavailable
    case invalidHandle
  }
}
