import Foundation

/// The headers sent to the local player and the portion of the upstream body to forward.
struct MediaTransfer {
  private(set) var status: Int
  private(set) var headers: [String: String]
  private(set) var skip: Int64 = 0
  private(set) var remaining: Int64 = -1

  static func upstreamRequest(_ request: URLRequest, mediaType: String?) -> URLRequest {
    // HLS byte ranges also address the original, uncompressed representation.
    guard mediaType == "video/mp4" || request.value(forHTTPHeaderField: "Range") != nil else { return request }
    var upstream = request
    upstream.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    // Signed MP4 links can be valid for GET only. Read just the headers of a
    // one-byte GET for a metadata probe and cancel the body in the relay.
    if mediaType == "video/mp4" && request.httpMethod == "HEAD" {
      upstream.httpMethod = "GET"
      if request.value(forHTTPHeaderField: "Range") == nil {
        upstream.setValue("bytes=0-0", forHTTPHeaderField: "Range")
      }
    }
    return upstream
  }

  init(request: URLRequest, response: HTTPURLResponse, mediaType: String?) {
    status = response.statusCode
    let type = response.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"
    let mime = type.split(separator: ";", maxSplits: 1).first?.trimmingCharacters(in: .whitespaces).lowercased()
    let generic = mime == "application/octet-stream" || mime == "binary/octet-stream"
    let success = status == 200 || status == 206
    let range = request.value(forHTTPHeaderField: "Range")
    var contentType = type
    if success {
      // Some iKan CDNs serve video as images. Restrict corrections to a declared
      // MP4 or an HLS byte range containing whole 188-byte transport packets.
      let image = mime == "image/jpeg" || mime == "image/png"
      if mediaType == "video/mp4" && (generic || image) {
        contentType = "video/mp4"
      } else if mediaType == nil, image, let range, let part = Self.byteRange(range, total: -1),
                (part.upperBound - part.lowerBound) % 188 == 0 {
        contentType = "video/mp2t"
      }
    }
    headers = ["Content-Type": contentType, "Cache-Control": "no-store"]
    headers["Content-Range"] = response.value(forHTTPHeaderField: "Content-Range")
    headers["Accept-Ranges"] = response.value(forHTTPHeaderField: "Accept-Ranges")
    let encoding = response.value(forHTTPHeaderField: "Content-Encoding")?.lowercased()
    guard encoding == nil || encoding == "identity" else { return }

    let declaredLength = response.value(forHTTPHeaderField: "Content-Length").flatMap(Int64.init)
    let length = declaredLength ?? (request.httpMethod == "HEAD" ? -1 : response.expectedContentLength)
    if length >= 0 {
      headers["Content-Length"] = String(length)
      if mediaType == "video/mp4" && status == 200 { headers["Accept-Ranges"] = "bytes" }
    }
    if status == 206, let contentRange = headers["Content-Range"] {
      headers["Accept-Ranges"] = "bytes"
      if let part = Self.partialContent(contentRange) {
        if mediaType == "video/mp4" && request.httpMethod == "HEAD" && range == nil {
          // The local HEAD describes the file, not the upstream one-byte probe.
          status = 200
          headers["Content-Range"] = nil
          headers["Content-Length"] = part.total.map { String($0) }
        } else if declaredLength == nil {
          headers["Content-Length"] = String(part.count)
        }
      }
      return
    }
    // Some CDNs ignore Range and return the whole object. Only slice a 200
    // body. A 206 already starts at the requested offset.
    guard status == 200, let range,
          let bytes = Self.byteRange(range, total: length) else { return }
    headers["Accept-Ranges"] = "bytes"
    if bytes.isEmpty {
      status = 416
      headers["Content-Range"] = "bytes */\(length)"
      headers["Content-Length"] = "0"
      remaining = 0
      return
    }
    status = 206
    skip = bytes.lowerBound
    remaining = bytes.upperBound - skip
    let total = length >= 0 ? String(length) : "*"
    headers["Content-Range"] = "bytes \(skip)-\(bytes.upperBound - 1)/\(total)"
    headers["Content-Length"] = String(remaining)
  }

  private static func number(_ text: Substring) -> Int64? {
    guard !text.isEmpty, text.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
    return Int64(text)
  }

  /// A single HTTP byte range, with an exclusive upper bound. An empty range
  /// means a valid request outside a file of known size.
  private static func byteRange(_ header: String, total: Int64) -> Range<Int64>? {
    guard header.lowercased().hasPrefix("bytes=") else { return nil }
    let parts = header.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
    guard parts.count == 2 else { return nil }
    if parts[0].isEmpty {
      guard total >= 0, let suffix = number(parts[1]) else { return nil }
      return max(0, total - suffix)..<total
    }
    guard let start = number(parts[0]) else { return nil }
    if parts[1].isEmpty {
      guard total >= 0 else { return nil }
      return min(start, total)..<total
    }
    guard let end = number(parts[1]), end >= start else { return nil }
    if total >= 0 && end >= total { return min(start, total)..<total }
    guard end < Int64.max else { return nil }
    return start..<(end + 1)
  }

  private static func partialContent(_ header: String) -> (count: Int64, total: Int64?)? {
    guard header.lowercased().hasPrefix("bytes ") else { return nil }
    let parts = header.dropFirst(6).split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 2, let bytes = byteRange("bytes=" + parts[0], total: -1) else { return nil }
    let total = number(parts[1])
    guard parts[1] == "*" || (total ?? 0) >= bytes.upperBound else { return nil }
    return (bytes.upperBound - bytes.lowerBound, total)
  }
}
