import Foundation
import XCTest
#if os(iOS)
@testable import Panda
#endif

final class MediaTransferTests: XCTestCase {
  private let url = URL(string: "https://media.example.org/clip?version=1")!

  private func transfer(_ range: String?, method: String = "GET", status: Int = 200,
                        headers: [String: String] = ["Content-Length": "100"]) throws -> MediaTransfer {
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.setValue(range, forHTTPHeaderField: "Range")
    let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers))
    return MediaTransfer(request: request, response: response, mediaType: "video/mp4")
  }

  func testHeadDescribesTheFileInsteadOfTheProbe() throws {
    var head = URLRequest(url: url)
    head.httpMethod = "HEAD"
    let probe = MediaTransfer.upstreamRequest(head, mediaType: "video/mp4")
    XCTAssertEqual(probe.url, url)
    XCTAssertEqual(probe.httpMethod, "GET")
    XCTAssertEqual(probe.value(forHTTPHeaderField: "Range"), "bytes=0-0")
    XCTAssertEqual(probe.value(forHTTPHeaderField: "Accept-Encoding"), "identity")
    XCTAssertEqual(MediaTransfer.upstreamRequest(head, mediaType: nil).httpMethod, "HEAD")
    let response = try transfer(nil, method: "HEAD", status: 206, headers: [
      "Content-Range": "bytes 0-0/5043210987", "Content-Type": "application/octet-stream", "Content-Length": "1",
    ])
    XCTAssertEqual(response.status, 200)
    XCTAssertNil(response.headers["Content-Range"])
    XCTAssertEqual(response.headers["Content-Type"], "video/mp4")
    XCTAssertEqual(response.headers["Content-Length"], "5043210987")
    XCTAssertEqual(response.headers["Accept-Ranges"], "bytes")
  }

  func testImageLabelsOnMP4AndByteRangeTransportStreams() throws {
    let jpeg = ["Content-Type": "image/jpeg", "Content-Length": "700871095"]
    for method in ["HEAD", "GET"] {
      let file = try transfer("bytes=0-1", method: method, headers: jpeg)
      XCTAssertEqual(file.headers["Content-Type"], "video/mp4")
      XCTAssertEqual(file.headers["Content-Range"], "bytes 0-1/700871095")
    }
    XCTAssertEqual(try transfer(nil, status: 404, headers: jpeg).headers["Content-Type"], "image/jpeg")
    let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 206, httpVersion: "HTTP/1.1",
      headerFields: ["Content-Type": "image/png; charset=binary", "Content-Range": "bytes 120-190563/190564"]))
    var request = URLRequest(url: url)
    request.setValue("bytes=120-190563", forHTTPHeaderField: "Range")
    let segment = MediaTransfer(request: request, response: response, mediaType: nil)
    XCTAssertEqual(segment.headers["Content-Type"], "video/mp2t")
    XCTAssertEqual(segment.headers["Content-Range"], "bytes 120-190563/190564")
    XCTAssertEqual(segment.headers["Content-Length"], "190444")
    XCTAssertEqual(segment.skip, 0)
    request.setValue("bytes=0-1", forHTTPHeaderField: "Range")
    let other = MediaTransfer(request: request, response: response, mediaType: nil)
    XCTAssertEqual(other.headers["Content-Type"], "image/png; charset=binary")
  }

  func testSegmentRangesUseIdentityWithoutChangingTheRequestMethod() throws {
    var request = URLRequest(url: url)
    request.setValue("gzip", forHTTPHeaderField: "Accept-Encoding")
    request.setValue("bytes=188-375", forHTTPHeaderField: "Range")
    for method in ["HEAD", "GET"] {
      request.httpMethod = method
      let probe = MediaTransfer.upstreamRequest(request, mediaType: nil)
      XCTAssertEqual(probe.httpMethod, method)
      XCTAssertEqual(probe.value(forHTTPHeaderField: "Range"), "bytes=188-375")
      XCTAssertEqual(probe.value(forHTTPHeaderField: "Accept-Encoding"), "identity")
    }
    let invalid = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 206, httpVersion: "HTTP/1.1",
      headerFields: ["Content-Range": "bytes 188-375/100"]))
    XCTAssertNil(MediaTransfer(request: request, response: invalid, mediaType: nil).headers["Content-Length"])
  }

  func testPartialResponseWithoutLengthKeepsItsOwnOffset() throws {
    let result = try transfer("bytes=80-", status: 206, headers: ["Content-Range": "bytes 80-99/100"])
    XCTAssertEqual(result.status, 206)
    XCTAssertEqual(result.headers["Content-Length"], "20")
    XCTAssertEqual(result.headers["Content-Range"], "bytes 80-99/100")
    XCTAssertEqual(result.skip, 0)
  }

  func testHeadWithExplicitRangeKeepsTheRequestedSlice() throws {
    var head = URLRequest(url: url)
    head.httpMethod = "HEAD"
    head.setValue("bytes=80-", forHTTPHeaderField: "Range")
    let probe = MediaTransfer.upstreamRequest(head, mediaType: "video/mp4")
    XCTAssertEqual(probe.value(forHTTPHeaderField: "Range"), "bytes=80-")
    let result = try transfer("bytes=80-", method: "HEAD", status: 206, headers: [
      "Content-Range": "bytes 80-99/100", "Content-Length": "20",
    ])
    XCTAssertEqual(result.status, 206)
    XCTAssertEqual(result.headers["Content-Length"], "20")
    XCTAssertEqual(result.headers["Content-Range"], "bytes 80-99/100")
  }

  func testIgnoredRangeSlicesTheFullResponse() throws {
    for (value, start, count) in [("0-1", 0, 2), ("0-", 0, 100), ("24-", 24, 76), ("-10", 90, 10),
                                  ("-120", 0, 100), ("5-16383", 5, 95), ("5-9223372036854775807", 5, 95)] {
      let result = try transfer("bytes=" + value)
      XCTAssertEqual(result.status, 206, value)
      XCTAssertEqual(result.skip, Int64(start), value)
      XCTAssertEqual(result.remaining, Int64(count), value)
      XCTAssertEqual(result.headers["Content-Length"], String(count), value)
      XCTAssertEqual(result.headers["Content-Range"], "bytes \(start)-\(start + count - 1)/100", value)
    }
    let pastEnd = try transfer("bytes=100-")
    XCTAssertEqual(pastEnd.status, 416)
    XCTAssertEqual(pastEnd.headers["Content-Range"], "bytes */100")
    XCTAssertEqual(pastEnd.remaining, 0)
  }

  func testDoesNotInventRangesOrMaskFailures() throws {
    for value in ["bytes=0-2,5-7", "bytes=-", "bytes=7-3", "bytes=+2-5", "bytes=1-99999999999999999999"] {
      XCTAssertEqual(try transfer(value).status, 200, value)
    }
    let unknown = try transfer("bytes=8-", headers: [:])
    XCTAssertNil(unknown.headers["Content-Range"])
    let compressed = try transfer("bytes=0-1", headers: ["Content-Length": "100", "Content-Encoding": "gzip"])
    XCTAssertNil(compressed.headers["Content-Range"])
    XCTAssertNil(compressed.headers["Content-Length"])
    let denied = try transfer("bytes=0-1", status: 403, headers: ["Content-Type": "text/html"])
    XCTAssertEqual(denied.status, 403)
    XCTAssertEqual(denied.headers["Content-Type"], "text/html")
  }
}
