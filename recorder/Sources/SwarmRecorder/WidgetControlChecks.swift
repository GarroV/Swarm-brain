import AppKit
import RecorderKit

/// Component checks only: no visible windows, audio capture, account or network.
@MainActor func runWidgetControlChecks() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let confirmation = RecordingStartPrompt.shared
    confirmation.presentsPopover = false
    defer { confirmation.cancel(); confirmation.presentsPopover = true }
    let widget = RecorderWidget()
    widget.ensurePanel()
    widget.surfaceHost?.presentsWindow = false
    widget.surfaceHost?.animationsEnabled = false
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
    check(starts == 0 && confirmation.hasPending, "first bee click only offers recording confirmation")
    confirmation.cancel(); confirmation.confirmStart()
    check(starts == 0, "cancelling confirmation never starts recording")
    pointer(widget.sharedPill.mark); confirmation.confirmStart(); confirmation.confirmStart()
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
    widget.sharedPill.recordingActive = true
    widget.sharedPill.expandButton!.performClick(nil)
    check(notes == 1 && stops == 1, "recording arrow opens notes without stopping")
    check(widget.sharedPill.mark.accessibilityIdentifier() == "pill.record.start" &&
          widget.recMark.accessibilityIdentifier() == "pill.record.stop", "recording actions have distinct accessibility labels")
    widget.sharedPill.mark.setHovered(true)
    widget.recMark.setHovered(true)
    let disclosure = widget.sharedPill.expandButton!
    disclosure.setHovered(true)
    check(widget.sharedPill.mark.layer?.shadowOpacity == 1 && disclosure.hovered,
          "hover highlights both the bee and disclosure")
    check(widget.recMark.layer?.shadowColor == NSColor.systemRed.cgColor && starts == 1 && stops == 1,
          "hover preserves recording red and never starts or stops recording")
    widget.sharedPill.mark.setHovered(false); widget.recMark.setHovered(false); disclosure.setHovered(false)
    check(CATransform3DIsIdentity(widget.sharedPill.mark.layer!.transform) && CATransform3DIsIdentity(disclosure.layer!.transform),
          "leaving the controls restores their original geometry")
    let idlePulse = widget.sharedPill.mark.layer?.animation(forKey: "bee.pulse") as? CABasicAnimation
    let recordingPulse = widget.recMark.layer?.animation(forKey: "bee.pulse") as? CABasicAnimation
    if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
        check(idlePulse == nil && recordingPulse == nil, "reduced motion keeps steady state indicators")
    } else {
        check(idlePulse?.duration == 1.8 && recordingPulse?.duration == 1.8,
              "the bee pulses slowly while idle and recording")
        check((idlePulse?.toValue as? Double) == 0.62,
              "the idle bee has a visible gentle pulse")
    }
    check(widget.recMark.layer?.shadowColor == NSColor.systemRed.cgColor,
          "recording is distinguished by a red glow on the bee")
    func redPixels(_ image: NSImage) -> Int {
        let bitmap = NSBitmapImageRep(data: image.tiffRepresentation!)!
        var count = 0
        for y in 0..<bitmap.pixelsHigh { for x in 0..<bitmap.pixelsWide {
            guard let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { continue }
            if color.redComponent > color.greenComponent * 1.5 && color.redComponent > color.blueComponent * 1.5 { count += 1 }
        } }
        return count
    }
    check(redPixels(widget.recMark.image!) > redPixels(widget.sharedPill.mark.image!) + 20,
          "recording bee glyph itself is visibly red")
    let glyphBitmap = NSBitmapImageRep(data: widget.sharedPill.mark.image!.tiffRepresentation!)!
    var transparent = 0
    for y in 0..<glyphBitmap.pixelsHigh { for x in 0..<glyphBitmap.pixelsWide {
        if (glyphBitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) < 0.1 { transparent += 1 }
    } }
    check(transparent > glyphBitmap.pixelsWide * glyphBitmap.pixelsHigh * 4 / 10,
          "the bee has a transparent canvas instead of a square plate")
    let arrowPulse = disclosure.layer?.animation(forKey: "arrow.pulse") as? CABasicAnimation
    check(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? arrowPulse == nil : arrowPulse?.duration == 1.5,
          "the corner arrow has its own idle beacon")
    widget.surfaceHost?.refreshBadge()
    let content = widget.sharedPill.row.superview!
    content.subviews.forEach { $0.isHidden = true }
    widget.sharedPill.row.isHidden = false
    widget.sharedPill.expandButton!.isHidden = false
    widget.panel!.setContentSize(widget.currentSize())
    content.layoutSubtreeIfNeeded()
    let arrow = widget.sharedPill.expandButton!
    let insets = arrow.alignmentRectInsets
    check(arrow.image != nil && arrow.layer?.backgroundColor == NSColor.clear.cgColor &&
          [insets.top, insets.left, insets.bottom, insets.right].allSatisfy { $0 == 0 },
          "corner disclosure has no square button background")
    print("WIDGET GEOMETRY card=\(content.bounds) arrow=\(arrow.frame) bee=\(widget.sharedPill.row.frame)")
    check(arrow.frame.minX >= 0 && arrow.frame.maxX <= content.bounds.midX + 1 &&
          arrow.frame.minY >= 0 && arrow.frame.minY < 8, "expand arrow is at the bottom left")
    check(arrow.hitTest(NSPoint(x: content.bounds.midX, y: content.bounds.midY)) == nil, "corner arrow does not intercept the bee center")
    check(widget.sharedPill.row.frame.midY == content.bounds.midY, "the bee is centered vertically")
    for point in [NSPoint(x: 5, y: 5), NSPoint(x: 13, y: 13), NSPoint(x: 14, y: 14)] {
        check(content.hitTest(point) === arrow, "visible corner arrow receives its own clicks at \(point)")
    }
    check(content.hitTest(NSPoint(x: 32, y: 32)) === widget.sharedPill.mark,
          "centered bee remains clickable outside the corner")
    widget.sharedPill.mode = .recording; widget.sharedPill.recordingActive = true
    widget.sharedPill.updateCompactControls(); content.layoutSubtreeIfNeeded()
    let meter = widget.sharedPill.meterControls!
    let meterFrame = content.convert(meter.bounds, from: meter)
    check(meterFrame.width == 20 && meterFrame.height == 9 && meterFrame.minX >= 36 && meterFrame.minY >= 8,
          "both level bars fit in a separate inset footer beside the disclosure")
    let roundedCard = NSBezierPath(roundedRect: content.bounds, xRadius: 18, yRadius: 18)
    let corners = [NSPoint(x: meterFrame.minX, y: meterFrame.minY), NSPoint(x: meterFrame.maxX, y: meterFrame.minY),
                   NSPoint(x: meterFrame.minX, y: meterFrame.maxY), NSPoint(x: meterFrame.maxX, y: meterFrame.maxY)]
    check(corners.allSatisfy { roundedCard.contains($0) }, "level bars remain inside the rounded border at full width")
    widget.setAudioSystemUnavailable(true); content.layoutSubtreeIfNeeded()
    let warningFrame = content.convert(meter.bounds, from: meter)
    check(warningFrame.width <= 20 && warningFrame.minY >= 8 && warningFrame.maxX <= content.bounds.maxX - 8,
          "audio warning fits the same footer without pushing past the border")
    widget.setAudioSystemUnavailable(false); content.layoutSubtreeIfNeeded()
    if let index = CommandLine.arguments.firstIndex(of: "--footer-preview"), index + 1 < CommandLine.arguments.count {
        widget.sharedPill.setCount(6)
        let tracks = (meter as? NSStackView)?.arrangedSubviews.last?.subviews ?? []
        for track in tracks { track.layer?.sublayers?.first?.frame = track.bounds }
        let root = widget.panel!.contentView!
        root.layoutSubtreeIfNeeded()
        if let bitmap = root.bitmapImageRepForCachingDisplay(in: root.bounds) {
            root.cacheDisplay(in: root.bounds, to: bitmap)
            try! bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[index + 1]))
        }
    }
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
    let liveNotes = LiveNotesPanel.preview(presentsWindow: false, onStop: { stops += 1 }, onCollapse: { collapsed += 1 })
    liveNotes.expand()
    let noteFold = descendants(liveNotes.noticeHostForTests.window!.contentView!).compactMap { $0 as? NSButton }
        .first { $0.accessibilityIdentifier() == "pill.toggle" }!
    let noteRoot = liveNotes.noticeHostForTests.window!.contentView!
    noteRoot.layoutSubtreeIfNeeded()
    let noteCorner = noteRoot.convert(noteFold.bounds, from: noteFold)
    check(abs(noteCorner.minX) < 0.5 && abs(noteCorner.minY) < 0.5 && noteCorner.size == NSSize(width: 28, height: 28),
          "recording notepad collapse arrow stays at the visible bottom corner")
    noteFold.performClick(nil)
    check(collapsed == 2 && stops == 1, "notepad arrow collapses without stopping recording")
    let boardBee = descendants(board.window.contentView!).compactMap { $0 as? TaskBadgeMarkView }.first!
    check((boardBee.superview as? NSStackView)?.arrangedSubviews.last === boardBee,
          "expanded board keeps the bee at the upper right")
    let adapter = BoardPill(widget: widget)
    board.onToggleRecording = { adapter.toggleRecording(recording: $0) }
    widget.sharedPill.mode = .board
    widget.sharedPill.recordingActive = false
    _ = boardBee.accessibilityPerformPress()
    check(starts == 1 && confirmation.hasPending, "expanded bee also requires confirmation")
    confirmation.confirmStart()
    check(starts == 2, "expanded board retains a bee that starts recording")
    board.setRecordingActive(true); widget.sharedPill.mode = .prompt
    _ = boardBee.accessibilityPerformPress()
    check(stops == 2 && boardBee.accessibilityIdentifier() == "pill.record.stop",
          "expanded board bee stops recording even while the compact widget shows a prompt")
    let notesBee = descendants(liveNotes.noticeHostForTests.window!.contentView!).compactMap { $0 as? TaskBadgeMarkView }.first!
    check((notesBee.superview as? NSStackView)?.arrangedSubviews.last === notesBee,
          "recording notepad keeps the bee at the upper right")
    _ = notesBee.accessibilityPerformPress()
    check(stops == 3 && notesBee.layer?.shadowColor == NSColor.systemRed.cgColor,
          "recording notepad retains its red recording bee")
    for mode in [RecorderPillState.Mode.board, .recording, .processing] {
        widget.sharedPill.mode = mode; widget.sharedPill.updateCompactControls()
        check(widget.currentSize() == CGSize(width: 64, height: 64), "compact widget is square in \(mode)")
        check(widget.sharedPill.meterControls?.isHidden == (mode != .recording), "audio levels appear only during recording")
        check(widget.sharedPill.processingControls?.isHidden == (mode != .processing), "processing controls use their own footer")
    }
    runRecorderNoticeLayoutChecks()
    runRecordingConfirmationChecks()
    runCompactMovementChecks()
    runRecorderSurfaceChecks(widget: widget)
    runRecorderOfferChecks()
    runWidgetDragChecks()
    check(app.windows.allSatisfy { !$0.isVisible }, "checks did not show any windows")
    print("WIDGET PASS \(checks) checks")
}
