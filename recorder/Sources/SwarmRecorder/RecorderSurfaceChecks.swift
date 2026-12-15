import AppKit

/// Hidden native surfaces only. No real session, credentials, upload or audio capture.
@MainActor func runRecorderSurfaceChecks(widget: RecorderWidget) {
    let host = widget.surfaceHost!, window = widget.panel!, bee = widget.sharedPill.mark
    host.presentsWindow = false; host.animationsEnabled = false
    var checks = 0
    func check(_ value: @autoclosure () -> Bool, _ name: String) {
        guard value() else { print("SURFACE FAIL \(name)"); exit(1) }
        checks += 1; print("SURFACE OK \(name)")
    }
    func center() -> NSPoint {
        window.contentView!.layoutSubtreeIfNeeded()
        let point = bee.convert(NSPoint(x: bee.bounds.midX, y: bee.bounds.midY), to: nil)
        return window.convertPoint(toScreen: point)
    }
    func wait(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }
    func finishAnimation() {
        let deadline = Date().addingTimeInterval(2)
        while host.isAnimating && Date() < deadline { wait(0.01) }
        check(!host.isAnimating, "surface transition completes within its bounded wait")
    }
    let screen = NSScreen.main!.visibleFrame
    widget.sharedPill.row.isHidden = false
    for origin in [NSPoint(x: screen.maxX - 84, y: screen.maxY - 84),
                   NSPoint(x: screen.minX + 20, y: screen.minY + 20)] {
        host.collapse(); host.position(NSRect(origin: origin, size: NSSize(width: 64, height: 64)))
        host.refreshBadge()
        let pinned = center(), content = NSView()
        host.show(.board, content: content, size: NSSize(width: 600, height: 500))
        check(content.window === window && center() == pinned, "board shares window and preserves bee center at \(origin)")
        let notes = NSView()
        host.show(.notes, content: notes, size: NSSize(width: 312, height: 440))
        check(notes.window === window && content.window == nil && center() == pinned, "notes replace content without moving bee")
        host.position(host.compactFrame.offsetBy(dx: 5, dy: -5))
        check(center() == NSPoint(x: pinned.x + 5, y: pinned.y - 5), "drag moves the entire expanded surface with bee")
        host.collapse()
        let moved = center(), confirm = NSView()
        host.showConfirmation(confirm)
        check(confirm.window === window && center() == moved, "confirmation unfolds inside same anchored window")
        host.dismissConfirmation()
        check(host.page == .compact && window.frame.size == NSSize(width: 64, height: 64), "cancel returns to compact surface")
        let notice = NSView()
        host.showNotice(notice, size: NSSize(width: 300, height: 84))
        check(notice.window === window && center() == moved, "notice unfolds from persistent bee")
        host.showNotice(nil)
        check(host.page == .compact && notice.window == nil, "notice dismissal restores compact surface")
    }
    host.position(NSRect(x: screen.maxX - 84, y: screen.maxY - 84, width: 64, height: 64))
    let pinned = center()
    host.animationsEnabled = true
    let board = NSView(), notes = NSView()
    host.show(.board, content: board, size: NSSize(width: 600, height: 500))
    wait(0.08)
    check(abs(center().x - pinned.x) < 0.01 && abs(center().y - pinned.y) < 0.01 && window.alphaValue == 1,
          "bee stays fixed during unfolding without opacity fade")
    var staleCompletion = false
    host.collapse { staleCompletion = true }
    // Reduced Motion completes synchronously. Otherwise replace the in-flight
    // collapse without yielding to the run loop, so runner load cannot finish it first.
    let completedSynchronously = staleCompletion
    host.show(.notes, content: notes, size: NSSize(width: 312, height: 440))
    finishAnimation()
    check(host.page == .notes && notes.window === window && staleCompletion == completedSynchronously,
          "replacement preserves recording content (synchronous collapse: \(completedSynchronously))")
    host.animationsEnabled = false; host.collapse()
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("surface-checks-\(UUID().uuidString)")
    try! FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let hub = BoardHub.preview(widget: widget, directory: directory)
    hub.open()
    let panel = hub.panelForTests!
    check(panel.interactionWindow === window && !panel.window.isVisible && panel.isVisible,
          "real board controller presents content through host, keeps layout window hidden")
    func bees(in view: NSView) -> [TaskBadgeMarkView] {
        (view as? TaskBadgeMarkView).map { [$0] } ?? view.subviews.flatMap { bees(in: $0) }
    }
    check(bees(in: window.contentView!).count == 3 && bees(in: panel.surfaceContent).isEmpty,
          "board header reserves space without duplicating the accessible bee")
    check(window.styleMask.contains(.resizable), "visible board retains native resize")
    func foldButton(in view: NSView) -> NSButton? {
        if let button = view as? NSButton, button.accessibilityIdentifier() == "pill.toggle" { return button }
        return view.subviews.compactMap { foldButton(in: $0) }.first
    }
    host.animationsEnabled = true
    foldButton(in: window.contentView!)!.performClick(nil)
    hub.open(); finishAnimation()
    foldButton(in: window.contentView!)!.performClick(nil)
    check(host.page == .compact, "quick reopen does not leave board stuck in closing state")
    finishAnimation(); host.animationsEnabled = false
    hub.closeForNotes()
    let live = LiveNotesPanel.preview(presentsWindow: false, onCollapse: {})
    live.surfaceHost = host
    live.expand()
    check(live.noticeHostForTests.window === window && host.page == .notes,
          "real notes controller uses the same native window")
    check(!window.styleMask.contains(.resizable) && window.firstResponder is NSTextView,
          "recording notes restore keyboard input and compact window sizing")
    let notices = RecorderNotices()
    notices.surfaceHost = host
    notices.post(id: "hidden-surface-check", title: "Hidden component check", lifetime: nil)
    check(!notices.hasStandaloneWindowForTests && host.page == .notes,
          "notice renderer preserves notes and does not create another visible window")
    live.collapse()
    check(host.page == .notice && window.frame.width > 64, "notice remains visible after folding the notebook")
    notices.dismiss(id: "hidden-surface-check")
    check(host.page == .compact, "dismissing last notice folds the same surface")
    check(bee.bounds.size == NSSize(width: 48, height: 48) && bee.image?.size == NSSize(width: 40, height: 40),
          "badge has four points more room above and right of unchanged glyph")
    check(NSApplication.shared.windows.allSatisfy { !$0.isVisible }, "surface checks never present windows")
    print("SURFACE PASS \(checks) checks")
}
