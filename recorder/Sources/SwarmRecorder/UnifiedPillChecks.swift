import AppKit
import RecorderKit

/// Native flow fixture: separate application defaults and temporary notepad, no audio or network.
func runUnifiedPillChecks(keep: Bool) {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    Task { @MainActor in
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try! FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let widget = RecorderWidget(promptLifetime: 0.8)
        var joinedURL: URL?
        let board = BoardHub.preview(widget: widget, directory: directory, onJoin: { joinedURL = $0 })
        let notes = LiveNotesPanel.preview(onCollapse: { widget.setExpandedSurface(.compact) })
        bindRecorderSurfaces(widget: widget, board: board, notes: notes, openNotes: { notes.expand() })
        widget.onToggleNotes = { notes.expand() }
        let compact = widget.panel!
        var checks = 0
        @MainActor func check(_ value: @autoclosure @MainActor () -> Bool, _ label: String) {
            guard value() else { print("PILL FAIL \(label)"); fflush(stdout); exit(1) }
            checks += 1; print("PILL OK \(label)"); fflush(stdout)
        }
        @MainActor func oneWindow(_ label: String) {
            check(app.windows.filter(\.isVisible).count == 1, "one visible surface: \(label)")
            check(widget.panel === compact, "same compact window: \(label)")
        }
        @MainActor func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        func settle() async { try? await Task.sleep(for: .milliseconds(350)) }
        @MainActor func capture(_ name: String) {
            guard let view = app.windows.first(where: \.isVisible)?.contentView else { return }
            view.layoutSubtreeIfNeeded()
            guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
            view.cacheDisplay(in: view.bounds, to: rep)
            let destination = FileManager.default.temporaryDirectory.appendingPathComponent("unified-pill-\(name).png")
            try? rep.representation(using: .png, properties: [:])?.write(to: destination)
        }
        oneWindow("idle"); check(widget.sharedPill.count == 20, "task badge in idle")
        capture("idle")
        widget.openBoardAction()
        // A second click while expanding must finish by returning to the compact bee.
        let toggle = descendants(board.panelForTests!.window.contentView!).compactMap { $0 as? NSButton }
            .first { $0.accessibilityIdentifier() == "pill.toggle" }!
        check(toggle.image != nil && toggle.isEnabled, "expanded board retains the bee button")
        toggle.performClick(nil)
        var singleSurfaceThroughout = true
        for _ in 0..<65 {
            singleSurfaceThroughout = singleSurfaceThroughout && app.windows.filter(\.isVisible).count == 1
            try? await Task.sleep(for: .milliseconds(10))
        }
        check(singleSurfaceThroughout, "single surface throughout rapid collapse")
        check(compact.isVisible && board.panelForTests?.isVisible == false, "rapid second bee click collapses")
        widget.openBoardAction(); await settle(); oneWindow("expanded via bee")
        capture("expanded-toggle")
        toggle.performClick(nil); await settle(); oneWindow("collapsed via bee")
        check(compact.isVisible, "expanded bee restores compact bee without using a cross")
        widget.openBoardAction(); await settle()
        check(board.panelForTests?.isVisible == true, "compact bee reopens after collapse")
        toggle.performClick(nil); await settle()
        var cancelledAdmission = 0
        widget.showAdmissionWaiting(id: "synthetic", title: "Waiting for admission", body: "Waiting in browser",
                                    onCancel: { cancelledAdmission += 1 })
        oneWindow("admission waiting")
        check(widget.sharedPill.admission?.id == "synthetic" && !RecorderNotices.shared.hasStandaloneWindowForTests,
              "admission uses the shared pill without a popup")
        widget.showAdmissionWaiting(id: "synthetic", title: "Waiting for admission", body: "Browser observer ready",
                                    onCancel: { cancelledAdmission += 1 })
        oneWindow("admission observer ready")
        check(descendants(compact.contentView!).compactMap { $0 as? NSTextField }
            .contains { $0.stringValue == "Browser observer ready" }, "admission phase refreshes the same banner")
        let close = descendants(compact.contentView!).compactMap { $0 as? NSButton }
            .first { $0.accessibilityIdentifier() == "banner.close" }!
        close.performClick(nil)
        check(cancelledAdmission == 1 && widget.sharedPill.mode == .board, "closing admission cancels once")
        oneWindow("admission cancelled")
        board.setRecordingActive(true)
        widget.levelProvider = { 0.6 }; widget.systemLevelProvider = { 0.4 }
        widget.showRecording(startedAt: Date())
        await settle(); oneWindow("recording"); capture("recording")
        check(widget.sharedPill.count == 20, "task badge survives recording")
        NSApp.sendAction(NSSelectorFromString("toggleNotesAction"), to: widget, from: nil)
        await settle(); oneWindow("notes")
        check(notes.isExpandedForTests && !compact.isVisible, "recording mark opens only notes")
        notes.addNoteForTests("Synthetic meeting note")
        notes.navigation.chooseForTests(.board)
        await settle(); oneWindow("today"); capture("today")
        check(board.panelForTests?.isVisible == true && !notes.isExpandedForTests, "today replaces notes")
        check(board.panelForTests?.recordingNav.isHidden == false, "today keeps access to recording")
        board.panelForTests?.recordingNav.chooseForTests(.notes)
        await settle(); oneWindow("notes again"); capture("notes")
        check(notes.isExpandedForTests && board.panelForTests?.isVisible == false, "notes replace today")
        check(notes.noteBufferCountForTests == 1, "switching preserves meeting notes")
        notes.windowDidResignKey(Notification(name: NSWindow.didResignKeyNotification))
        await settle(); oneWindow("notes lose focus")
        check(compact.isVisible, "leaving notes restores recording pill")
        board.open()
        await settle(); oneWindow("today from menu")
        board.panelForTests?.onJoin?("https://meet.google.com/abc-defg-hij")
        await settle(); oneWindow("join from today")
        check(joinedURL?.absoluteString == "https://meet.google.com/abc-defg-hij" && board.panelForTests?.isVisible == false,
              "today closes before forwarding the selected room")
        board.open()
        await settle(); oneWindow("today reopened")
        board.panelForTests?.windowDidResignKey(Notification(name: NSWindow.didResignKeyNotification))
        await settle(); oneWindow("today loses focus")
        check(compact.isVisible, "leaving today restores recording pill")
        notes.expand(); await settle()
        notes.hide(); board.setRecordingActive(false)
        widget.showProcessing(); await settle(); oneWindow("processing")
        check(!notes.isExpandedForTests && compact.isVisible, "ending recording restores compact surface")
        widget.openBoardAction(); await settle(); oneWindow("today while processing")
        check(board.panelForTests?.recordingNav.isHidden == true, "finished recording has no stale notes tab")
        board.closeForNotes(); widget.showProcessingDone(); await settle(); oneWindow("processed")
        widget.showBoardIfAvailable(); await settle(); oneWindow("idle again")
        check(widget.sharedPill.count == 20, "task count survives all transitions")
        widget.showPending(notice: MeetingNotice(title: "Synthetic meeting", subtitle: ""), canJoin: true)
        await settle(); oneWindow("meeting prompt")
        check(widget.sharedPill.mode == .prompt, "meeting offer is visible before its deadline")
        await settle(); await settle(); oneWindow("prompt expired")
        check(widget.sharedPill.mode == .board, "expired prompt restores task pill")
        widget.setBoardEnabled(false); await settle()
        check(!compact.isVisible, "idle visibility preference is respected")
        widget.showRecording(startedAt: Date()); await settle(); oneWindow("recording with idle pill disabled")
        print("PILL PASS \(checks) checks"); fflush(stdout)
        if keep {
            widget.setBoardEnabled(true); board.setRecordingActive(true)
            while true { try? await Task.sleep(for: .seconds(30)) }
        }
        widget.hide(); notes.hide(); board.closeForNotes()
        exit(0)
    }
    app.run()
}
