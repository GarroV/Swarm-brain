import Foundation

/// A page observation is useful only for an explicit, still-pending join intent.
public struct MeetAdmission: Sendable {
    public enum Phase: String, Codable, Sendable { case lobby, waiting, joined, left, unknown }

    public struct Pending: Codable, Equatable, Sendable {
        public let nonce: String
        public let room: String
        public let createdAt: Double
        public let expiresAt: Double
        public let browser: String?
        public init(nonce: String = UUID().uuidString, room: String, now: Double, browser: String? = nil) {
            self.nonce = nonce; self.room = room
            createdAt = now.rounded(.down); expiresAt = createdAt + 900_000
            self.browser = browser
        }
    }

    public struct Observation: Codable, Sendable {
        public let nonce: String
        public let room: String
        public let state: Phase
        public let document: String
        public let observedAt: Double
        public let documentStartedAt: Double
        public init(nonce: String, room: String, state: Phase, document: String, observedAt: Double,
                    documentStartedAt: Double) {
            self.nonce = nonce; self.room = room; self.state = state
            self.document = document; self.observedAt = observedAt
            self.documentStartedAt = documentStartedAt
        }
    }

    public private(set) var pending: Pending?
    private var candidate: Observation?
    private var latestAt: Double = 0
    public init() {}

    public mutating func arm(room: String, now: Double, browser: String? = nil) -> Pending {
        let intent = Pending(room: room, now: now, browser: browser)
        pending = intent; candidate = nil; latestAt = 0
        return intent
    }

    public mutating func cancel() { pending = nil; candidate = nil; latestAt = 0 }

    public func isCurrent(_ value: Observation, now: Double) -> Bool {
        guard let intent = pending, now < intent.expiresAt else { return false }
        return value.nonce == intent.nonce && value.room == intent.room
            && UUID(uuidString: value.document) != nil
            && value.documentStartedAt >= intent.createdAt && value.documentStartedAt <= value.observedAt
            && value.observedAt >= intent.createdAt && value.observedAt <= now + 2_000
            && now - value.observedAt <= 5_000
    }

    /// Two fresh observations of the same document prevent a queued, old page event from starting audio.
    public mutating func observe(_ value: Observation, now: Double) -> Bool {
        guard let intent = pending else { return false }
        guard now < intent.expiresAt else { cancel(); return false }
        guard isCurrent(value, now: now), value.observedAt > latestAt else { return false }
        latestAt = value.observedAt
        guard value.state == .joined else { candidate = nil; return false }
        guard let previous = candidate, previous.document == value.document,
              value.observedAt - previous.observedAt <= 5_000 else {
            candidate = value
            return false
        }
        guard value.observedAt - previous.observedAt >= 300 else { return false }
        cancel()
        return true
    }

    /// Accept only exact Meet hosts and room codes, including the existing work-account entry URL.
    public static func room(from url: URL, depth: Int = 0) -> String? {
        guard depth < 4, url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443 else { return nil }
        if url.host?.lowercased() == "accounts.google.com" {
            guard let next = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
                .first(where: { $0.name == "continue" })?.value.flatMap(URL.init(string:)) else { return nil }
            return room(from: next, depth: depth + 1)
        }
        guard url.host?.lowercased() == "meet.google.com",
              url.user == nil, url.password == nil, url.port == nil || url.port == 443 else { return nil }
        let code = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return code.range(of: "^[a-z]{3}-[a-z]{4}-[a-z]{3}$", options: .regularExpression) == nil ? nil : code
    }

    /// Bind the explicitly opened document, even across the existing Google work-account redirect.
    public static func taggedURL(_ url: URL, nonce: String, depth: Int = 0) -> URL? {
        guard depth < 4, UUID(uuidString: nonce) != nil, room(from: url) != nil,
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        if url.host?.lowercased() == "accounts.google.com" {
            guard let query = parts.queryItems,
                  query.filter({ $0.name == "continue" }).count == 1,
                  let index = query.firstIndex(where: { $0.name == "continue" }),
                  let raw = query[index].value, let next = URL(string: raw),
                  let tagged = taggedURL(next, nonce: nonce, depth: depth + 1),
                  var encodedQuery = parts.percentEncodedQueryItems,
                  let encoded = tagged.absoluteString.addingPercentEncoding(
                    withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")) else { return nil }
            encodedQuery[index].value = encoded
            parts.percentEncodedQueryItems = encodedQuery
        } else {
            let retained = (parts.fragment ?? "").split(separator: "&").map(String.init)
                .filter { !$0.hasPrefix("bumblebee-join=") }
            parts.fragment = (retained + ["bumblebee-join=\(nonce)"]).joined(separator: "&")
        }
        return parts.url
    }
}
