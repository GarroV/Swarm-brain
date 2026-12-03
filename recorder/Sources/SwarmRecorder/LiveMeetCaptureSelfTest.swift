import AppKit
import Foundation

/// Explicit operator-only live check: real capture and normal claim/upload, without touching notes or queue.
/// Call only after the same admission coordinator used by the app confirmed the requested room.
func runLiveMeetCaptureSelfTest(room: String, resultURL: URL, admittedAt: Date) {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    guard !FileManager.default.fileExists(atPath: support.appendingPathComponent("SwarmRecorder/.recording").path),
          let config = try? SwarmConfig.load() else {
        print("LIVE_MEET_CAPTURE BLOCKED active recording or unavailable config")
        exit(1)
    }
    let directory = resultURL.deletingLastPathComponent().appendingPathComponent("audio-\(UUID().uuidString)")
    let recorder = AudioRecorder()
    var report: [String: Any] = ["stage": "awaiting_capture", "admitted_at": admittedAt.timeIntervalSince1970]
    func save() throws {
        try FileManager.default.createDirectory(at: resultURL.deletingLastPathComponent(),
            withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try JSONSerialization.data(withJSONObject: report).write(to: resultURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: resultURL.path)
    }
    Task {
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            try await recorder.start(systemURL: directory.appendingPathComponent("system.m4a"),
                                     micURL: directory.appendingPathComponent("mic.m4a"))
            let started = Date()
            report["stage"] = "recording"
            report["capture_started_at"] = started.timeIntervalSince1970
            try save()
            print("LIVE_MEET_CAPTURE STARTED after_admission=true")
            fflush(stdout)
            var systemPeak: Float = 0
            var micPeak: Float = 0
            for _ in 0..<40 {
                try await Task.sleep(nanoseconds: 500_000_000)
                systemPeak = max(systemPeak, recorder.currentSystemLevel())
                micPeak = max(micPeak, recorder.currentMicLevel())
            }
            let ended = Date()
            let files = try await recorder.stop()
            func size(_ url: URL) -> Int {
                ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int) ?? 0
            }
            report["stage"] = "captured"
            report["system_bytes"] = size(files.system)
            report["microphone_bytes"] = files.mic.map(size) ?? 0
            report["system_peak"] = systemPeak
            report["microphone_peak"] = micPeak
            report["duration_seconds"] = ended.timeIntervalSince(started)
            try save()
            guard systemPeak > 0.001, size(files.system) > 0 else {
                print("LIVE_MEET_CAPTURE FAIL no observed system audio; not uploaded")
                exit(1)
            }
            let client = SwarmClient(config: config)
            var request = ClaimRequest(identityKind: .room, identityKey: "meet:\(room)",
                title: "Проверка допуска Meet", startedAt: ISO8601DateFormatter().string(from: started),
                endedAt: ISO8601DateFormatter().string(from: ended), agentVersion: "43-live-admission-check")
            request.recordedSeconds = ended.timeIntervalSince(started)
            let claim = try await client.claim(request)
            report["meeting_id"] = claim.meetingId
            report["claim_decision"] = String(describing: claim.decision)
            try save()
            guard claim.shouldTranscribe else { print("LIVE_MEET_CAPTURE FAIL claim refused; audio retained"); exit(1) }
            let system = try await Segmenter.segment(files.system)
            var microphone: [AudioPart] = []
            if let mic = files.mic { microphone = try await Segmenter.segment(mic, allowEmpty: true) }
            let ingested = try await client.uploadAudio(meetingID: claim.meetingId, system: system, mic: microphone)
            report["stage"] = "uploaded"
            report["upload_status"] = ingested.summaryStatus ?? "unknown"
            try save()
            print("LIVE_MEET_CAPTURE UPLOADED real_audio=true")
            exit(0)
        } catch {
            _ = try? await recorder.stop()
            report["stage"] = "failed"
            report["error_type"] = String(describing: type(of: error))
            try? save()
            print("LIVE_MEET_CAPTURE FAIL details retained privately")
            exit(1)
        }
    }
    RunLoop.main.run()
}
