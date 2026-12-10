import CryptoKit
import Foundation

/// Checking what a Host's identity key signed (log §42.2): ECDSA P-256 over SHA-256, the
/// signature as r || s (64 bytes), the key as its SubjectPublicKeyInfo (DER), each base64url
/// without padding as the JavaScript side gives them. Anything that cannot be read is not a
/// valid signature: never thrown, false.
enum IdentitySignature {
  /// Base64url without padding, as the Host writes it; nil for anything else.
  static func decode(_ text: String) -> Data? {
    guard !text.isEmpty, text.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })
    else { return nil }
    var standard = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while standard.count % 4 != 0 { standard += "=" }
    return Data(base64Encoded: standard)
  }

  static func verify(spki: String, signature: String, data: String) -> Bool {
    guard let key = decode(spki), let raw = decode(signature), raw.count == 64, let message = decode(data),
      let publicKey = try? P256.Signing.PublicKey(derRepresentation: key),
      let parsed = try? P256.Signing.ECDSASignature(rawRepresentation: raw)
    else { return false }
    return publicKey.isValidSignature(parsed, for: message)
  }
}
