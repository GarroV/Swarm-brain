import AppKit
import RecorderKit

/// Component checks only: no visible windows, audio capture, account or network.
@MainActor func runWidgetControlChecks() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let widget = RecorderWidget()
    widget.ensurePanel()
    var starts = 0, stops = 0, boards = 0, notes = 0, checks = 0
    widget.onRecord = { starts += 1 }
    widget.onStop = { stops += 1 }
    widget.sharedPill.onOpenBoard = { boards += 1 }
    widget.onToggleNotes = { notes += 1 }
    func check(_ condition: @autoclosure () -> Bool, _ name: String) {
        guard condition() else { print("WIDGET FAIL \(name)"); exit(1) }
        checks += 1; print("WIDGET OK \(name)")
    }
    func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
    func pointer(_ mark: TaskBadgeMarkView, delta: CGFloat = 0) {
        let down = NSEvent.mouseEvent(with: .leftMouseDown, location: NSPoint(x: 20, y: 35),
            modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
        let up = NSEvent.mouseEvent(with: .leftMouseUp, location: NSPoint(x: 20 + delta, y: 35),
            modifierFlags: [], timestamp: 1, windowNumber: 0, context: nil, eventNumber: 1, clickCount: 1, pressure: 0)!
        var next: NSEvent? = up
        mark.trackPointer(down, nextEvent: { defer { next = nil }; return next })
    }
    pointer(widget.sharedPill.mark)
    check(starts == 1 && stops == 0 && boards == 0, "idle bee starts recording without opening the board")
    pointer(widget.recMark)
    check(stops == 1 && notes == 0, "recording bee stops instead of expanding notes")
    pointer(widget.sharedPill.mark, delta: 20)
    pointer(widget.recMark, delta: 20)
    check(starts == 1 && stops == 1, "dragging the bee never starts or stops recording")
    widget.sharedPill.mode = .board
    widget.sharedPill.expandButton!.performClick(nil)
    check(boards == 1 && starts == 1, "idle arrow opens the board without recording")
    widget.sharedPill.mode = .recording
    widget.sharedPill.expandButton!.performClick(nil)
    check(notes == 1 && stops == 1, "recording arrow opens notes without stopping")
    check(widget.sharedPill.mark.accessibilityIdentifier() == "pill.record.start" &&
          widget.recMark.accessibilityIdentifier() == "pill.record.stop", "recording actions have distinct accessibility labels")
    let content = widget.panel!.contentView!
    content.subviews.forEach { $0.isHidden = true }
    widget.sharedPill.row.isHidden = false
    widget.sharedPill.expandButton!.isHidden = false
    widget.panel!.setContentSize(widget.currentSize())
    content.layoutSubtreeIfNeeded()
    let arrow = widget.sharedPill.expandButton!
    print("WIDGET GEOMETRY card=\(content.bounds) arrow=\(arrow.frame) bee=\(widget.sharedPill.row.frame)")
    check(arrow.frame.minX >= 0 && arrow.frame.maxX <= content.bounds.midX + 1 &&
          arrow.frame.minY >= 0 && arrow.frame.minY < 8, "expand arrow is at the bottom left")
    check(arrow.frame.maxY <= widget.sharedPill.row.frame.minY, "arrow hit area does not overlap the bee")
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("widget-controls-\(UUID().uuidString)")
    try! FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let board = BoardPanel(lang: "ru", config: .defaults, notepadURL: directory.appendingPathComponent("notes.json"))
    let fold = descendants(board.window.contentView!).compactMap { $0 as? NSButton }
        .first { $0.accessibilityIdentifier() == "pill.toggle" }!
    let footer = fold.superview!, root = footer.superview as! NSStackView
    check(root.arrangedSubviews.last === footer, "board collapse arrow belongs to the bottom footer")
    var collapsed = 0
    board.onClose = { collapsed += 1 }
    fold.performClick(nil)
    check(collapsed == 1 && starts == 1 && stops == 1, "collapse arrow changes the surface only")
    let liveNotes = LiveNotesPanel.preview(presentsWindow: false, onCollapse: { collapsed += 1 })
    liveNotes.expand()
    let noteFold = descendants(liveNotes.noticeHostForTests.window!.contentView!).compactMap { $0 as? NSButton }
        .first { $0.accessibilityIdentifier() == "pill.toggle" }!
    check((noteFold.superview as? NSStackView)?.arrangedSubviews.last === noteFold,
          "recording notepad collapse arrow is in its bottom row")
    noteFold.performClick(nil)
    check(collapsed == 2 && stops == 1, "notepad arrow collapses without stopping recording")
    check(app.windows.allSatisfy { !$0.isVisible }, "checks did not show any windows")
    print("WIDGET PASS \(checks) checks")
}
