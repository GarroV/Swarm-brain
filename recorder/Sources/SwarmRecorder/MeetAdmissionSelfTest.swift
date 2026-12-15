import AppKit
import RecorderKit

/// Default: no capture/config/backend/UI. --record-real-audio explicitly enables a separate live capture/upload.
func runMeetAdmissionBridgeSelfTest(listen: Bool) {
    guard !FileManager.default.fileExists(atPath: MeetNativeHost.pendingURL.path) else {
        print("ADMISSION_BRIDGE BLOCKED existing pending intent")
        exit(1)
    }
    NSApplication.shared.setActivationPolicy(.prohibited)
    var starts = 0
    let coordinator = MeetAdmissionCoordinator(showNotices: false) { _ in starts += 1 }
    let room = CommandLine.arguments.firstIndex(of: "--room").flatMap { index in
        index + 1 < CommandLine.arguments.count ? CommandLine.arguments[index + 1] : nil
    } ?? "abc-defg-hij"
    let browser = CommandLine.arguments.firstIndex(of: "--browser-id").flatMap { index in
        index + 1 < CommandLine.arguments.count ? CommandLine.arguments[index + 1] : nil
    }
    var entry = "https://meet.google.com/\(room)"
    if let index = CommandLine.arguments.firstIndex(of: "--entry-url-file"), index + 1 < CommandLine.arguments.count,
       let text = try? String(contentsOfFile: CommandLine.arguments[index + 1], encoding: .utf8) {
        entry = text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    guard let url = URL(string: entry), MeetAdmission.room(from: url) == room,
          coordinator.arm(url: url, identity: nil, browser: browser) else { print("ADMISSION_BRIDGE FAIL arm"); exit(1) }
    if let index = CommandLine.arguments.firstIndex(of: "--prepared-url-file"), index + 1 < CommandLine.arguments.count,
       let prepared = coordinator.preparedURL {
        let output = URL(fileURLWithPath: CommandLine.arguments[index + 1])
        do {
            try Data(prepared.absoluteString.utf8).write(to: output, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: output.path)
        } catch { coordinator.cancel(); print("ADMISSION_BRIDGE FAIL private entry output"); exit(1) }
    }
    defer { coordinator.cancel() }
    if listen {
        print("ADMISSION_BRIDGE ARMED")
        fflush(stdout)
        let end = Date().addingTimeInterval(90)
        while starts == 0, Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
        let live = CommandLine.arguments.contains("--record-real-audio")
        print("ADMISSION_BRIDGE \(starts == 1 ? "PASS" : "FAIL") browser starts=\(starts) capture=\(live ? "requested" : "unused")")
        coordinator.cancel()
        if starts == 1, live {
            guard let index = CommandLine.arguments.firstIndex(of: "--result-file"), index + 1 < CommandLine.arguments.count else {
                print("LIVE_MEET_CAPTURE BLOCKED explicit private result file required"); exit(1)
            }
            runLiveMeetCaptureSelfTest(room: room,
                resultURL: URL(fileURLWithPath: CommandLine.arguments[index + 1]), admittedAt: Date())
        }
        exit(starts == 1 ? 0 : 1)
    }

    do {
        let input = Pipe(), output = Pipe(), child = Process()
        child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
        child.arguments = ["--meet-native-host", "chrome-extension://\(MeetNativeHost.extensionID)/"]
        child.standardInput = input; child.standardOutput = output; child.standardError = FileHandle.nullDevice
        try child.run()
        defer { if child.isRunning { child.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + 10) { if child.isRunning { child.terminate() } }
        func exchange(_ value: [String: Any]) throws -> [String: Any] {
            let data = try JSONSerialization.data(withJSONObject: value)
            var length = UInt32(data.count).littleEndian
            withUnsafeBytes(of: &length) { input.fileHandleForWriting.write(Data($0)) }
            input.fileHandleForWriting.write(data)
            let header = output.fileHandleForReading.readData(ofLength: 4)
            guard header.count == 4 else { throw CocoaError(.fileReadCorruptFile) }
            let count = header.enumerated().reduce(UInt32(0)) { $0 | UInt32($1.element) << UInt32($1.offset * 8) }
            guard count > 0, count <= 4_096 else { throw CocoaError(.fileReadCorruptFile) }
            let body = output.fileHandleForReading.readData(ofLength: Int(count))
            guard let reply = try JSONSerialization.jsonObject(with: body) as? [String: Any] else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return reply
        }
        let pending = try exchange(["type": "pending"])
        guard let nonce = pending["nonce"] as? String, pending["room"] as? String == room else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let document = UUID().uuidString
        let documentStartedAt = Date().timeIntervalSince1970 * 1_000
        func send(_ phase: String, nonce: String) throws -> [String: Any] {
            try exchange(["type": "state", "nonce": nonce, "room": room, "state": phase,
                "document": document, "documentStartedAt": documentStartedAt,
                "observedAt": Date().timeIntervalSince1970 * 1_000])
        }
        _ = try send("lobby", nonce: nonce)
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        guard starts == 0 else { throw CocoaError(.fileReadCorruptFile) }
        _ = try send("joined", nonce: nonce)
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        guard starts == 0 else { throw CocoaError(.fileReadCorruptFile) }
        let foreign = try send("joined", nonce: UUID().uuidString)
        guard foreign["ok"] as? Bool == false else { throw CocoaError(.fileReadCorruptFile) }
        _ = try send("joined", nonce: nonce)
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        guard starts == 1 else { throw CocoaError(.fileReadCorruptFile) }
        _ = try send("joined", nonce: nonce)
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        guard starts == 1 else { throw CocoaError(.fileReadCorruptFile) }
        input.fileHandleForWriting.closeFile()
        child.waitUntilExit()
        guard coordinator.arm(url: url, identity: nil) else { throw CocoaError(.fileReadCorruptFile) }
        let replacement = MeetAdmission.Pending(room: room, now: Date().timeIntervalSince1970 * 1_000)
        try JSONEncoder().encode(replacement).write(to: MeetNativeHost.pendingURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: MeetNativeHost.pendingURL.path)
        coordinator.cancel()
        guard MeetNativeHost.storedPending()?.nonce == replacement.nonce else { throw CocoaError(.fileReadCorruptFile) }
        try FileManager.default.removeItem(at: MeetNativeHost.pendingURL)
        print("ADMISSION_BRIDGE PASS native framing, lobby, nonce, stable admission, replay, replacement ownership; capture=unused")
        coordinator.cancel()
        exit(0)
    } catch {
        coordinator.cancel()
        print("ADMISSION_BRIDGE FAIL transport")
        exit(1)
    }
}
