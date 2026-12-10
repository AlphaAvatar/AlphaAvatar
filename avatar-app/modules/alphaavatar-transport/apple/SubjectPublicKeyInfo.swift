import CryptoKit
import Foundation

/// A certificate's SPKI pin: the SHA-256 of its DER SubjectPublicKeyInfo, base64url without
/// padding, as the Host computes it (avatar-host management/security/tls.py `spki_pin`). The same key
/// in a renewed certificate gives the same pin; another key gives another.
enum SubjectPublicKeyInfo {
  /// One DER element: its tag, where it starts, where its contents start, and where it ends.
  private struct Element {
    let tag: UInt8
    let start: Int
    let contents: Int
    let end: Int
  }

  /// The element at `start`, with definite lengths of up to four bytes; nil if it runs past
  /// `limit` or cannot be read.
  private static func element(_ bytes: [UInt8], at start: Int, limit: Int) -> Element? {
    guard start + 2 <= limit else { return nil }
    var length = Int(bytes[start + 1])
    var contents = start + 2
    if length & 0x80 != 0 {
      let count = length & 0x7F
      guard count >= 1, count <= 4, contents + count <= limit else { return nil }
      length = 0
      for byte in bytes[contents..<(contents + count)] {
        length = (length << 8) | Int(byte)
      }
      contents += count
    }
    let end = contents + length
    guard end <= limit else { return nil }
    return Element(tag: bytes[start], start: start, contents: contents, end: end)
  }

  /// The DER SubjectPublicKeyInfo of a DER certificate:
  ///
  ///     Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signature }
  ///     TBSCertificate ::= SEQUENCE { [0] version OPTIONAL, serialNumber, signature, issuer,
  ///                                   validity, subject, subjectPublicKeyInfo, ... }
  static func of(certificate der: Data) -> Data? {
    let bytes = [UInt8](der)
    guard let certificate = element(bytes, at: 0, limit: bytes.count), certificate.tag == 0x30,
      let tbs = element(bytes, at: certificate.contents, limit: certificate.end), tbs.tag == 0x30,
      var field = element(bytes, at: tbs.contents, limit: tbs.end)
    else { return nil }

    if field.tag == 0xA0 {  // [0] version
      guard let next = element(bytes, at: field.end, limit: tbs.end) else { return nil }
      field = next
    }
    // From serialNumber, five fields on: signature, issuer, validity, subject, the key.
    for _ in 0..<5 {
      guard let next = element(bytes, at: field.end, limit: tbs.end) else { return nil }
      field = next
    }
    guard field.tag == 0x30 else { return nil }
    return Data(bytes[field.start..<field.end])
  }

  static func pin(certificate der: Data) -> String? {
    guard let spki = of(certificate: der) else { return nil }
    return Data(SHA256.hash(data: spki)).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
