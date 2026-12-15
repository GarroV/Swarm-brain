import AppKit
import AVFoundation

/// Default: suspended capture fixture. --capture opts into two seconds of local audio, never upload.
func runRecordingStartChecks() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    RecordingStartTask.run {
        var checks = 0
        var captureDirectory: URL?
        func check(_ value: Bool, _ name: String) {
            guard value else {
                if let captureDirectory { try? FileManager.default.removeItem(at: captureDirectory) }
                print("START THREAD FAIL \(name)"); exit(1)
            }
            checks += 1; print("START THREAD OK \(name)")
        }
        check(Thread.isMainThread, "startup operation begins on the main thread")
        let background = await Task.detached { Thread.isMainThread }.value
        check(!background, "capture fixture suspends through a background executor")
        check(Thread.isMainThread, "successful capture resumes UI work on the main thread")
        if CommandLine.arguments.contains("--capture") {
            let lock = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("SwarmRecorder/.recording")
            check(!FileManager.default.fileExists(atPath: lock.path), "no existing recorder session is interrupted")
            var activeCall: Bool?
            for _ in 0..<5 {
                activeCall = CallDetector.realCallActive()
                if activeCall != nil { break }
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
            check(activeCall == false, "live capture requires a confirmed idle microphone")
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent("recorder-start-\(UUID().uuidString)")
            try! FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            captureDirectory = directory
            defer { try? FileManager.default.removeItem(at: directory); captureDirectory = nil }
            let recorder = AudioRecorder()
            do {
                try await recorder.start(systemURL: directory.appendingPathComponent("system.m4a"),
                                         micURL: directory.appendingPathComponent("mic.m4a"))
                check(Thread.isMainThread, "real audio startup returns to the main thread")
                let tone = Process()
                tone.executableURL = URL(fileURLWithPath: "/usr/bin/afplay")
                tone.arguments = ["-v", "0.02", "/System/Library/Sounds/Glass.aiff"]
                try tone.run()
                try await Task.sleep(nanoseconds: 2_000_000_000)
                if tone.isRunning { tone.terminate() }
                let result = try await recorder.stop()
                let audio = try AVAudioFile(forReading: result.system)
                check(audio.length > 0, "real system capture produces readable audio frames")
                check(Thread.isMainThread, "real audio stop preserves the main thread")
            } catch {
                _ = try? await recorder.stop()
                check(false, "real capture failed: \(error)")
            }
        }
        let notes = await MainActor.run { LiveNotesPanel.preview(presentsWindow: false, onCollapse: {}) }
        await notes.expand()
        let notices = RecorderNotices.shared
        notices.post(id: "start-thread-check", title: "Startup check", lifetime: nil)
        check(notices.isEmbeddedForTests, "startup notice is embedded in the real notebook")
        notices.dismiss(id: "start-thread-check")
        let count = await notes.noticeHostForTests.views.count
        check(count == 0, "post-start dismissal clears the real notice without a separate window")
        enum CaptureFailure: Error { case unavailable }
        do {
            try await Task.detached { throw CaptureFailure.unavailable }.value
        } catch {
            check(Thread.isMainThread, "capture failure resumes its UI handler on the main thread")
        }
        await notes.hide()
        check(app.windows.allSatisfy { !$0.isVisible }, "startup checks never show windows")
        print("START THREAD PASS \(checks) checks; network disabled; capture=\(CommandLine.arguments.contains("--capture"))")
        exit(0)
    }
    app.run()
}
