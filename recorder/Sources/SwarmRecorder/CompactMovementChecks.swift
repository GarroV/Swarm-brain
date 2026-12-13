import AppKit

/// Replays native window movement outside the custom pointer loop, then AppKit layout.
/// Hidden component only; no system input, microphone, credentials or network.
@MainActor func runCompactMovementChecks() {
    let widget = RecorderWidget()
    widget.ensurePanel()
    let host = widget.surfaceHost!, window = widget.panel!
    host.presentsWindow = false; host.animationsEnabled = false
    widget.setBoardEnabled(true)
    defer { widget.hide() }
    let screen = NSScreen.main!.visibleFrame
    host.position(NSRect(x: screen.midX, y: screen.midY, width: 64, height: 64))
    let root = window.contentView!, bee = widget.sharedPill.mark
    root.layoutSubtreeIfNeeded()
    let start = window.frame
    // AppKit can move a native window without calling RecorderSurfaceHost.move.
    window.setFrameOrigin(NSPoint(x: start.minX + 40, y: start.minY + 70))
    root.needsLayout = true; root.layoutSubtreeIfNeeded()
    if let index = CommandLine.arguments.firstIndex(of: "--compact-move-preview"), index + 1 < CommandLine.arguments.count,
       let bitmap = root.bitmapImageRepForCachingDisplay(in: root.bounds) {
        root.cacheDisplay(in: root.bounds, to: bitmap)
        try! bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[index + 1]))
    }
    var checks = 0
    func check(_ value: @autoclosure () -> Bool, _ name: String) {
        guard value() else { print("COMPACT MOVE FAIL \(name)"); exit(1) }
        checks += 1; print("COMPACT MOVE OK \(name)")
    }
    let beeFrame = root.convert(bee.bounds, from: bee)
    print("COMPACT MOVE GEOMETRY window=\(window.frame) bee=\(beeFrame) root=\(root.bounds)")
    check(root.bounds.contains(beeFrame) && beeFrame.midX == 32 && beeFrame.midY == 32,
          "native window move keeps the bee visible and centered")
    check(!window.isMovableByWindowBackground, "compact mode does not enable a second native drag handler")
    let moved = window.frame
    host.refreshBadge()
    check(window.frame == moved && host.compactFrame == moved, "refresh preserves the real moved window position")
    for delta in [NSSize(width: -30, height: 20), NSSize(width: 15, height: -45), NSSize(width: 20, height: 10)] {
        window.setFrameOrigin(NSPoint(x: window.frame.minX + delta.width, y: window.frame.minY + delta.height))
        root.needsLayout = true; root.layoutSubtreeIfNeeded()
        check(root.convert(bee.bounds, from: bee) == beeFrame && host.compactFrame == window.frame,
              "repeated native moves leave the local layout and screen anchor consistent")
    }
    check(NSApplication.shared.windows.allSatisfy { !$0.isVisible }, "compact replay never presents windows")
    print("COMPACT MOVE PASS \(checks) checks")
}
