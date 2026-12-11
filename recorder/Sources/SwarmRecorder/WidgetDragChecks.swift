import AppKit
import RecorderKit

/// Uses the real pointer loop and hidden views. No system input, recording or network.
@MainActor func runWidgetDragChecks() {
    let widget = RecorderWidget()
    widget.ensurePanel()
    let host = widget.surfaceHost!, window = widget.panel as! WidgetPanel
    host.presentsWindow = false; host.animationsEnabled = false
    widget.showPending(notice: MeetingNotice(title: "Проверка переноса", subtitle: "14:00 — 15:00"), canJoin: true, promptKey: "hidden-drag")
    defer { widget.hide() }
    let screen = NSScreen.main!.visibleFrame
    host.position(NSRect(x: screen.maxX - 164, y: screen.maxY - 164, width: 64, height: 64))
    let root = window.contentView!
    root.layoutSubtreeIfNeeded()
    var checks = 0, finished = 0, records = 0
    window.onDragEnd = { finished += 1 }
    widget.onRecord = { records += 1 }
    func check(_ value: @autoclosure () -> Bool, _ name: String) {
        guard value() else { print("DRAG FAIL \(name)"); exit(1) }
        checks += 1; print("DRAG OK \(name)")
    }
    func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
    func frames() -> [NSRect] {
        root.layoutSubtreeIfNeeded()
        return views(root).filter { !$0.isHiddenOrHasHiddenAncestor }.map { root.convert($0.bounds, from: $0) }
    }
    func event(_ type: NSEvent.EventType, global: NSPoint, sequence: Int) -> NSEvent {
        NSEvent.mouseEvent(with: type, location: window.convertPoint(fromScreen: global), modifierFlags: [],
                           timestamp: Double(sequence), windowNumber: window.windowNumber, context: nil,
                           eventNumber: sequence, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)!
    }
    func drag(bee: Bool, offsets: [NSSize], betweenEvents: (() -> Void)? = nil) {
        let local = bee ? widget.sharedPill.mark.convert(NSPoint(x: 24, y: 24), to: nil) : NSPoint(x: 200, y: root.bounds.height - 20)
        let down = window.convertPoint(toScreen: local)
        var index = 0
        let next: () -> NSEvent? = {
            guard index < offsets.count else { return nil }
            if index > 0 { betweenEvents?() }
            let offset = offsets[index]
            let result = event(index == offsets.count - 1 ? .leftMouseUp : .leftMouseDragged,
                               global: NSPoint(x: down.x + offset.width, y: down.y + offset.height), sequence: index + 1)
            index += 1; return result
        }
        let first = event(.leftMouseDown, global: down, sequence: 0)
        if bee { widget.sharedPill.mark.trackPointer(first, nextEvent: next) }
        else { window.trackBackground(first, nextEvent: next) }
    }
    let before = window.frame, anchored = host.compactFrame, original = frames()
    drag(bee: false, offsets: [NSSize(width: -20, height: -10), NSSize(width: -40, height: -20), NSSize(width: -60, height: -30)]) {
        check(frames() == original, "background movement preserves all local view frames")
    }
    check(window.frame == before.offsetBy(dx: -60, dy: -30) && host.compactFrame == anchored.offsetBy(dx: -60, dy: -30),
          "background moves window and bee anchor by the same total delta")
    check(finished == 1 && !host.isDragging, "drag end is reported once")
    let afterBackground = window.frame
    drag(bee: true, offsets: [NSSize(width: 10, height: 5), NSSize(width: 20, height: 10)])
    check(window.frame == afterBackground.offsetBy(dx: 20, dy: 10) && frames() == original,
          "bee uses the same movement path without shifting content")
    check(finished == 2 && records == 0 && !RecordingStartPrompt.shared.hasPending, "drag never clicks recording")
    let descendants = views(root)
    let button = descendants.compactMap { $0 as? NSButton }.first { $0.title == "Записать" }!
    let buttonPoint = button.convert(NSPoint(x: button.bounds.midX, y: button.bounds.midY), to: nil)
    let title = descendants.compactMap { $0 as? NSTextField }.first { $0.stringValue == "Проверка переноса" }!
    check(window.canDragBackground(at: title.convert(NSPoint(x: title.bounds.midX, y: title.bounds.midY), to: nil)),
          "read-only heading can move window")
    check(!window.canDragBackground(at: buttonPoint), "recording button keeps its own mouse events")
    check(!window.canDragBackground(at: widget.sharedPill.mark.convert(NSPoint(x: 24, y: 24), to: nil)),
          "bee keeps its click and confirmation events")
    let editor = NSTextField(frame: NSRect(x: 20, y: 20, width: 100, height: 20))
    root.addSubview(editor)
    check(!window.canDragBackground(at: editor.convert(NSPoint(x: 20, y: 10), to: nil)), "editable notes are not drag handles")
    editor.removeFromSuperview()
    window.styleMask.insert(.resizable)
    check(!window.canDragBackground(at: NSPoint(x: 3, y: 3)), "native resize border is not a background drag")
    window.styleMask.remove(.resizable)
    let corner = (host.growsLeft, host.growsDown)
    drag(bee: true, offsets: [NSSize(width: -screen.width * 2, height: -screen.height * 2)])
    check(screen.contains(window.frame) && frames() == original, "clamping keeps the whole expanded window and layout inside screen")
    let card = descendants.compactMap { $0 as? RecorderOfferCard }.first!
    host.showOffer(card, size: window.frame.size)
    let refreshed = frames()
    let sameLayout = refreshed.count == original.count && zip(refreshed, original).allSatisfy { a, b in
        abs(a.minX - b.minX) <= 1 && abs(a.minY - b.minY) <= 1 && abs(a.width - b.width) <= 1 && abs(a.height - b.height) <= 1
    }
    check(host.growsLeft == corner.0 && host.growsDown == corner.1 && sameLayout,
          "refresh after moving preserves corner and layout within native pixel rounding")
    var closed = 0
    let notice = NSView()
    host.beginDragging()
    host.showNotice(notice, size: NSSize(width: 300, height: 80))
    host.collapse { closed += 1 }
    host.resize(NSSize(width: 360, height: 180), for: .offer)
    host.endDragging()
    check(closed == 1 && notice.window === window && host.page == .notice,
          "notice and close callback survive an independent deferred resize")
    host.showNotice(nil)
    host.beginDragging()
    host.show(.offer, content: NSView(), size: NSSize(width: 360, height: 150))
    host.collapse { closed += 1 }
    host.endDragging()
    check(host.page == .compact && closed == 2, "later collapse cannot replay an earlier expired offer")
    host.beginDragging()
    host.collapse { closed += 1 }
    host.show(.offer, content: NSView(), size: NSSize(width: 360, height: 150))
    host.endDragging()
    check(host.page == .offer && closed == 3, "newer offer survives an earlier deferred collapse")
    host.collapse()
    host.move(by: NSSize(width: -screen.width * 2, height: 0))
    let confirmation = NSView()
    host.showConfirmation(confirmation)
    check(root.bounds.contains(root.convert(confirmation.bounds, from: confirmation)), "confirmation fits after compact widget moves to left edge")
    host.dismissConfirmation()
    host.showNotice(notice, size: NSSize(width: 300, height: 80))
    check(root.bounds.contains(root.convert(notice.bounds, from: notice)), "notice fits after compact widget moves to left edge")
    host.showNotice(nil)
    host.animationsEnabled = true
    host.show(.offer, content: NSView(), size: NSSize(width: 380, height: 160))
    drag(bee: false, offsets: [NSSize(width: 10, height: 10)])
    check(!host.isAnimating && !host.isDragging && window.frame.size == NSSize(width: 380, height: 160),
          "drag settles an unfolding transition before moving")
    check(NSApplication.shared.windows.allSatisfy { !$0.isVisible }, "drag checks never show windows")
    print("DRAG PASS \(checks) checks")
}
