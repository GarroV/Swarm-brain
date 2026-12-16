import AppKit

/// Hidden notice renderer; no recording, messages or server calls.
@MainActor func runRecorderNoticeLayoutChecks() {
    let widget = RecorderWidget()
    widget.ensurePanel()
    let host = widget.surfaceHost!, window = widget.panel!
    host.presentsWindow = false; host.animationsEnabled = false
    widget.setBoardEnabled(true); widget.sharedPill.setCount(7)
    let notices = RecorderNotices()
    notices.surfaceHost = host
    let screen = NSScreen.main!.visibleFrame
    host.position(NSRect(x: screen.maxX - 84, y: screen.maxY - 84, width: 64, height: 64))
    var checks = 0
    func check(_ value: @autoclosure () -> Bool, _ title: String) {
        guard value() else { print("NOTICE LAYOUT FAIL \(title)"); exit(1) }
        checks += 1; print("NOTICE LAYOUT OK \(title)")
    }
    notices.post(id: "hidden-notice-preview", title: "Recording sent",
                 body: "Your meeting is being processed. The summary will arrive in Telegram.", lifetime: nil)
    let root = window.contentView!
    root.layoutSubtreeIfNeeded()
    let column = root.subviews.compactMap { $0 as? NSStackView }.first!
    let noticeFrame = root.convert(column.bounds, from: column)
    let bee = root.convert(widget.sharedPill.mark.bounds, from: widget.sharedPill.mark)
    check(host.growsLeft && noticeFrame.maxX < bee.minX, "compact notification sits left of bee")
    check(root.bounds.contains(noticeFrame) && root.bounds.contains(bee), "notice and bee fit inside shared frame")
    check(noticeFrame.minY >= 9 && root.bounds.height <= noticeFrame.height + 21,
          "notice height adds only small margins, without an empty header")
    if let index = CommandLine.arguments.firstIndex(of: "--notice-preview"), index + 1 < CommandLine.arguments.count,
       let bitmap = root.bitmapImageRepForCachingDisplay(in: root.bounds) {
        root.cacheDisplay(in: root.bounds, to: bitmap)
        try! bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[index + 1]))
    }
    notices.dismiss(id: "hidden-notice-preview")
    check(host.page == .compact && window.frame.size == NSSize(width: 64, height: 64), "dismissal returns to square bee")
    host.position(NSRect(x: screen.minX + 8, y: screen.maxY - 84, width: 64, height: 64))
    notices.post(id: "hidden-notice-edge", title: "Recording sent", body: "Ready for processing.", lifetime: nil)
    root.layoutSubtreeIfNeeded()
    let edgeFrame = root.convert(column.bounds, from: column)
    check(!host.growsLeft && root.bounds.contains(edgeFrame), "left screen edge uses the available side without clipping")
    notices.dismiss(id: "hidden-notice-edge")
    host.position(NSRect(x: screen.minX + 268, y: screen.maxY - 84, width: 64, height: 64))
    host.show(.notes, content: NSView(), size: NSSize(width: 312, height: 200))
    check(host.growsLeft, "narrow notebook can initially open to the left")
    notices.post(id: "hidden-notice-fold", title: "Recording sent", body: "Ready for processing.", lifetime: nil)
    host.collapse()
    root.layoutSubtreeIfNeeded()
    check(!host.growsLeft && root.bounds.contains(root.convert(column.bounds, from: column)),
          "folding notebook chooses a side wide enough for the notification")
    notices.dismiss(id: "hidden-notice-fold")
    widget.hide()
    check(NSApplication.shared.windows.allSatisfy { !$0.isVisible }, "notice checks show no windows")
    print("NOTICE LAYOUT PASS \(checks) checks")
}
