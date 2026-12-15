import Foundation
import AppKit
import RecorderKit

enum MeetNativeHost {
    static let name = "io.dodobrands.bumblebee.meet"
    static let extensionID = "eaohhojdekbggkleamadijfdjngaojnh"
    static let notification = Notification.Name("io.dodobrands.bumblebee.meet.state")
    static let pendingURL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("SwarmRecorder/MeetAdmission/pending.json")

    static func storedPending(at url: URL = pendingURL) -> MeetAdmission.Pending? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              let owner = attrs[.ownerAccountID] as? NSNumber, owner.uint32Value == geteuid(),
              let mode = attrs[.posixPermissions] as? NSNumber, mode.intValue & 0o077 == 0,
              let data = try? Data(contentsOf: url), data.count < 4_096,
              let value = try? JSONDecoder().decode(MeetAdmission.Pending.self, from: data),
              UUID(uuidString: value.nonce) != nil,
              let roomURL = URL(string: "https://meet.google.com/\(value.room)"),
              MeetAdmission.room(from: roomURL) == value.room else { return nil }
        return value
    }

    static func readPending(at url: URL = pendingURL, now: Double) -> MeetAdmission.Pending? {
        guard let value = storedPending(at: url), now >= value.createdAt, now < value.expiresAt else { return nil }
        return value
    }

    /// Chrome's native messaging uses little-endian, length-prefixed JSON. No logs on stdout.
    static func run() -> Never {
        guard CommandLine.arguments.contains("chrome-extension://\(extensionID)/") else { exit(1) }
        while let header = readExactly(4) {
            let count = header.enumerated().reduce(UInt32(0)) { $0 | UInt32($1.element) << UInt32($1.offset * 8) }
            guard count > 0, count <= 4_096, let body = readExactly(Int(count)),
                  let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { exit(1) }
            let now = Date().timeIntervalSince1970 * 1_000
            var response: [String: Any] = ["pending": false]
            let browser = NSRunningApplication(processIdentifier: getppid())?.bundleIdentifier
            if let browser { response["browser"] = browser }
            if let pending = readPending(now: now), pending.browser == nil || pending.browser == browser {
                if json["type"] as? String == "pending" {
                    response = ["nonce": pending.nonce, "room": pending.room,
                                "createdAt": pending.createdAt, "expiresAt": pending.expiresAt]
                    if let browser { response["browser"] = browser }
                } else if json["type"] as? String == "state",
                          let value = try? JSONDecoder().decode(MeetAdmission.Observation.self, from: body),
                          value.nonce == pending.nonce, value.room == pending.room,
                          UUID(uuidString: value.document) != nil,
                          value.documentStartedAt >= pending.createdAt, value.documentStartedAt <= value.observedAt,
                          value.observedAt >= pending.createdAt, value.observedAt <= now + 2_000,
                          now - value.observedAt <= 5_000 {
                    let trusted: [String: Any] = ["type": "state", "nonce": value.nonce, "room": value.room,
                        "state": value.state.rawValue, "document": value.document,
                        "documentStartedAt": value.documentStartedAt, "observedAt": value.observedAt,
                        "browser": browser ?? ""]
                    post(trusted)
                    response = ["ok": true]
                } else { response = ["ok": false] }
            }
            guard let output = try? JSONSerialization.data(withJSONObject: response) else { exit(1) }
            var length = UInt32(output.count).littleEndian
            withUnsafeBytes(of: &length) { FileHandle.standardOutput.write(Data($0)) }
            FileHandle.standardOutput.write(output)
        }
        exit(0)
    }

    private static func post(_ value: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: value),
              let text = String(data: data, encoding: .utf8) else { return }
        DistributedNotificationCenter.default().postNotificationName(notification, object: nil,
            userInfo: ["json": text], deliverImmediately: true)
    }

    private static func readExactly(_ count: Int) -> Data? {
        var result = Data()
        while result.count < count {
            let part = FileHandle.standardInput.readData(ofLength: count - result.count)
            guard !part.isEmpty else { return nil }
            result.append(part)
        }
        return result
    }
}
