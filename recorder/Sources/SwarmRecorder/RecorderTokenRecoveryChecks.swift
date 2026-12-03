import AppKit

@MainActor private final class TokenRecoveryActions: NSObject {
    var stopped = 0, issued = 0, pasted = 0
    @objc func stop() { stopped += 1 }
    @objc func issue() { issued += 1 }
    @objc func paste() { pasted += 1 }
}

/// No capture or file writes. The final two requests exercise 401/recovery against the real API.
func runRecorderTokenRecoveryChecks() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    Task { @MainActor in
        var checks = 0
        @MainActor func check(_ value: @autoclosure @MainActor () -> Bool, _ label: String) {
            guard value() else { print("AUTH FAIL \(label)"); fflush(stdout); exit(1) }
            checks += 1; print("AUTH OK \(label)"); fflush(stdout)
        }
        for state in [RecorderState.recording, .sending, .noMic, .noScreenRecording,
                      .noSystemAudio, .offline, .error("synthetic failure"), .idle] {
            check(state.afterTokenRefresh == state, "credential update preserves \(state)")
        }
        check(RecorderState.tokenExpired.afterTokenRefresh == .idle, "expired credentials recover to idle")
        check(RecorderState.recording.protectsActiveWork && RecorderState.sending.protectsActiveWork,
              "credential persistence failure cannot replace active work")
        let actions = TokenRecoveryActions(), menu = NSMenu()
        let stop = NSMenuItem(title: "Stop", action: #selector(TokenRecoveryActions.stop), keyEquivalent: "")
        stop.target = actions; menu.addItem(stop)
        func append(_ needed: Bool) {
            RecorderTokenRecovery.append(to: menu, needed: needed, target: actions,
                issue: #selector(TokenRecoveryActions.issue), paste: #selector(TokenRecoveryActions.paste))
        }
        append(false)
        check(menu.items.count == 1, "healthy recording has no recovery actions")
        append(true); append(true)
        check(menu.items.count == 3 && menu.items.first === stop, "recovery keeps stop and does not duplicate")
        menu.performActionForItem(at: 1); menu.performActionForItem(at: 2)
        check(actions.issued == 1 && actions.pasted == 1, "both recovery actions reach their handlers")
        menu.performActionForItem(at: 0)
        check(actions.stopped == 1, "recording stop remains available")
        do {
            let current = try SwarmConfig.load()
            var invalid = current; invalid.token = "smcp_synthetic_invalid_token_for_auth_check"
            var updates = 0
            let watcher = MissedMeetingsWatcher(config: { current }, onChange: { updates += 1 })
            await watcher.poll(invalid)
            check(watcher.requiresTokenRefresh && watcher.pollError != nil, "real 401 exposes token recovery")
            let failedUpdates = updates
            await watcher.poll(current)
            check(!watcher.requiresTokenRefresh && watcher.pollError == nil, "restored token clears auth failure")
            check(updates > failedUpdates, "successful recovery immediately refreshes the menu")
        } catch { print("AUTH FAIL current configuration unavailable"); fflush(stdout); exit(1) }
        check(app.windows.allSatisfy { !$0.isVisible }, "checks never show a window")
        print("AUTH PASS \(checks) checks"); fflush(stdout); exit(0)
    }
    app.run()
}
