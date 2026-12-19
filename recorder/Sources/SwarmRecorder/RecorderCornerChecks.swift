import AppKit
import RecorderKit

/// Real notebook layouts in hidden windows; no recording, credentials or server requests.
@MainActor func runRecorderCornerChecks() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let widget = RecorderWidget()
    widget.ensurePanel()
    let host = widget.surfaceHost!, window = widget.panel!
    host.presentsWindow = false; host.animationsEnabled = false
    let screen = NSScreen.main!.visibleFrame
    host.position(NSRect(x: screen.maxX - 84, y: screen.maxY - 84, width: 64, height: 64))
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("corner-checks-\(UUID().uuidString)")
    try! FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    var count = 0, failures = 0
    func check(_ value: Bool, _ name: String) {
        count += 1
        if !value { failures += 1 }
        print("CORNER \(value ? "OK" : "FAIL") \(name)")
    }
    func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
    func snapshot(_ name: String) {
        let root = window.contentView!
        root.layoutSubtreeIfNeeded()
        guard let bitmap = root.bitmapImageRepForCachingDisplay(in: root.bounds) else { return }
        root.cacheDisplay(in: root.bounds, to: bitmap)
        guard let index = CommandLine.arguments.firstIndex(of: "--corner-preview"), index + 1 < CommandLine.arguments.count else { return }
        try! bitmap.representation(using: .png, properties: [:])!.write(to:
            URL(fileURLWithPath: CommandLine.arguments[index + 1] + "-" + name + ".png"))
    }
    func inspect(_ name: String) -> PillToggleButton {
        let root = window.contentView!
        root.layoutSubtreeIfNeeded()
        let arrow = descendants(root).compactMap { $0 as? PillToggleButton }
            .first { $0.accessibilityIdentifier() == "pill.toggle" }!
        snapshot(name)
        let frame = root.convert(arrow.bounds, from: arrow)
        print("CORNER FRAME \(name) \(frame) surface=\(root.bounds)")
        check(abs(frame.minX) < 0.5 && abs(frame.minY) < 0.5 && frame.size == NSSize(width: 28, height: 28),
              "\(name) fitting follows the window corner at the same scale as the compact widget")
        if name == "notes", let footer = descendants(root).compactMap({ $0 as? NSTextField })
            .first(where: { $0.stringValue == recorderText("recording.notes.footer") }) {
            check(root.bounds.contains(root.convert(footer.bounds, from: footer)),
                  "recording footer remains inside the bounded notebook")
        }
        arrow.setHovered(true)
        snapshot(name + "-hover")
        check(arrow.layer?.backgroundColor == NSColor.clear.cgColor, "\(name) hover has no rectangular plate")
        check(CATransform3DIsIdentity(arrow.layer!.transform), "\(name) hover preserves border alignment")
        arrow.setHovered(false)
        return arrow
    }
    let hub = BoardHub.preview(widget: widget, directory: directory)
    hub.open()
    inspect("board").performClick(nil)
    check(host.page == .compact, "board corner collapses without recording")
    hub.closeForNotes()
    widget.sharedPill.updateCompactControls()
    snapshot("compact")
    host.showConfirmation(RecordingStartPrompt.shared.makeConfirmationView(lang: BoardL10n.language()))
    snapshot("confirmation")
    host.dismissConfirmation()
    widget.sharedPill.recordingActive = true
    widget.sharedPill.mode = .recording
    widget.sharedPill.updateCompactControls()
    let notes = LiveNotesPanel.preview(presentsWindow: false, onCollapse: {})
    notes.surfaceHost = host
    notes.expand()
    inspect("notes").performClick(nil)
    check(host.page == .compact, "recording notebook corner collapses without capture")
    snapshot("recording")
    widget.sharedPill.recordingActive = false
    widget.sharedPill.mode = .board
    widget.sharedPill.updateCompactControls()
    let notices = RecorderNotices()
    notices.surfaceHost = host
    notices.post(id: "preview", title: "Recording sent", body: "Meeting processing has started.", lifetime: nil)
    snapshot("notice")
    notices.dismiss(id: "preview")
    check(app.windows.allSatisfy { !$0.isVisible }, "checks never show windows")
    print("CORNER \(failures == 0 ? "PASS" : "FAIL") \(count) checks, \(failures) failures")
    if failures > 0 { exit(1) }
}
