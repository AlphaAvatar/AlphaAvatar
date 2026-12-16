import Foundation
import XCTest

@testable import ResponseReading

/// The transport's HTTP/1.1 answer reader alone (KD-64 N1; apple/HTTPResponseReading.swift): an
/// answer read whole, in one piece or a few bytes at a time; its length at the limit taken and
/// past it refused; a length that cannot be read, or one claiming more than any integer, ending
/// the exchange as an answer that cannot be read. Nothing here connects anywhere.
final class HTTPResponseReadingTests: XCTestCase {
  private static let limit = HTTPResponseReading.bodyLimit

  /// `answer` given to a reader in pieces of `size` bytes (the whole at once by default), then
  /// the connection closed if it still wants more: the last step and the reader.
  private func read(_ answer: Data, method: String = "GET", by size: Int? = nil) -> (HTTPResponseReading.Step, HTTPResponseReading) {
    var reader = HTTPResponseReading(method: method)
    let step = max(1, size ?? answer.count)
    var at = answer.startIndex
    var last = HTTPResponseReading.Step.more
    while at < answer.endIndex {
      let end = answer.index(at, offsetBy: step, limitedBy: answer.endIndex) ?? answer.endIndex
      last = reader.take(Data(answer[at..<end]), closed: false)
      if last != .more { return (last, reader) }
      at = end
    }
    return (reader.take(Data(), closed: true), reader)
  }

  private func head(_ fields: String) -> Data {
    Data("HTTP/1.1 200 OK\r\n\(fields)\r\n".utf8)
  }

  private func chunked(_ pieces: [String]) -> Data {
    var answer = head("Transfer-Encoding: chunked\r\n")
    for piece in pieces { answer += Data("\(String(piece.utf8.count, radix: 16))\r\n\(piece)\r\n".utf8) }
    return answer + Data("0\r\n\r\n".utf8)
  }

  /// Whether `step` failed (the exchange ends with an answer that cannot be read).
  private func failed(_ step: HTTPResponseReading.Step) -> Bool {
    if case .failed = step { return true }
    return false
  }

  func testAnAnswerByItsLengthIsReadWholeInOnePieceOrAFewBytesAtATime() {
    let answer = head("Content-Length: 13\r\nContent-Type: application/json\r\n") + Data("{\"ok\": true}\n".utf8)
    for size in [nil, 1, 3, 7] {
      let (step, reader) = read(answer, by: size)
      XCTAssertEqual(step, .done, "in pieces of \(String(describing: size))")
      XCTAssertEqual(reader.status, 200)
      XCTAssertEqual(String(decoding: reader.body, as: UTF8.self), "{\"ok\": true}\n")
      XCTAssertEqual(reader.headers["Content-Type"], "application/json")
    }
  }

  func testAChunkedAnswerAnInterimOneAndOneReadToItsCloseAreReadWhole() {
    for size in [nil, 1, 3, 7] {
      let (step, reader) = read(chunked(["{\"a\":", " 1}"]), by: size)
      XCTAssertEqual(step, .done)
      XCTAssertEqual(String(decoding: reader.body, as: UTF8.self), "{\"a\": 1}")

      let interim = Data("HTTP/1.1 100 Continue\r\n\r\n".utf8) + head("Content-Length: 2\r\n") + Data("ok".utf8)
      XCTAssertEqual(read(interim, by: size).0, .done)

      let (closed, untold) = read(head("") + Data("until the end".utf8), by: size)
      XCTAssertEqual(closed, .done)
      XCTAssertEqual(String(decoding: untold.body, as: UTF8.self), "until the end")
    }
    let (bodiless, reader) = read(head("Content-Length: 99\r\n"), method: "HEAD")
    XCTAssertEqual(bodiless, .done)
    XCTAssertTrue(reader.body.isEmpty)
  }

  func testALengthAtTheLimitIsTakenAndOnePastItRefused() {
    let whole = Data(repeating: 0x61, count: Self.limit)
    let (step, reader) = read(head("Content-Length: \(Self.limit)\r\n") + whole)
    XCTAssertEqual(step, .done)
    XCTAssertEqual(reader.body.count, Self.limit)

    XCTAssertTrue(failed(read(head("Content-Length: \(Self.limit + 1)\r\n")).0))
    // Chunked: chunks adding up to the limit taken, one byte more refused before it is read.
    let half = String(repeating: "b", count: Self.limit / 2)
    XCTAssertEqual(read(chunked([half, half])).0, .done)
    XCTAssertTrue(failed(read(chunked([half, half, "c"])).0))
    // Read to its close: no more than the limit either.
    XCTAssertTrue(failed(read(head("") + Data(repeating: 0x61, count: Self.limit + 1)).0))
  }

  func testALengthNoIntegerHoldsOrThatCannotBeReadEndsTheExchangeNotTheProcess() {
    // A chunk claiming the most an Int holds, or more, after some body was read: refused as too
    // large or malformed, by what is left of the limit, never by adding the two.
    let largest = String(Int.max, radix: 16)
    for size in [largest, "ffffffffffffffff", "1" + String(repeating: "0", count: 40)] {
      let answer = head("Transfer-Encoding: chunked\r\n") + Data("4\r\nabcd\r\n\(size)\r\n".utf8)
      XCTAssertTrue(failed(read(answer).0), "chunk size \(size)")
    }
    for size in ["-1", "+4", " 4x", "", "0x4"] {
      let answer = head("Transfer-Encoding: chunked\r\n") + Data("\(size)\r\nabcd\r\n0\r\n\r\n".utf8)
      XCTAssertTrue(failed(read(answer).0), "chunk size \"\(size)\"")
    }
    for length in [String(Int.max), "99999999999999999999999", "-1", "+1", "1e3", "5, 5"] {
      XCTAssertTrue(failed(read(head("Content-Length: \(length)\r\n") + Data("x".utf8)).0), "length \(length)")
    }
    // A chunk-size line that never ends, a head past its limit, an end before the length.
    XCTAssertTrue(failed(read(head("Transfer-Encoding: chunked\r\n") + Data(repeating: 0x31, count: HTTPResponseReading.chunkLineLimit + 1)).0))
    XCTAssertTrue(failed(read(Data("HTTP/1.1 200 OK\r\nX: ".utf8) + Data(repeating: 0x61, count: HTTPResponseReading.headLimit + 1)).0))
    XCTAssertTrue(failed(read(head("Content-Length: 10\r\n") + Data("short".utf8)).0))
  }
}
