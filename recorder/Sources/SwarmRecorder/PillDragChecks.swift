import AppKit

/// Synthetic events stay in this process; windows are never shown or activated.
func runPillDragChecks() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let active = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: NSRect(x: 200, y: 200, width: 200, height: 100),
                         styleMask: [.borderless], backing: .buffered, defer: false)
    var checks = 0
    func check(_ value: @autoclosure () -> Bool, _ label: String) {
        guard value() else { print("DRAG FAIL \(label)"); exit(1) }
        checks += 1
    }
    func event(_ type: NSEvent.EventType, _ point: NSPoint) -> NSEvent {
        NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
                           windowNumber: window.windowNumber, context: nil,
                           eventNumber: 0, clickCount: 1, pressure: 1)!
    }
    func exercise(_ view: NSView, drag: Bool, returnToStart: Bool = false) {
        window.contentView!.subviews.forEach { $0.removeFromSuperview() }
        window.contentView!.addSubview(view)
        window.setFrameOrigin(NSPoint(x: 200, y: 200))
        var points = drag ? [NSPoint(x: 260, y: 240)] : []
        if returnToStart { points.append(NSPoint(x: 210, y: 210)) }
        points.append(returnToStart || !drag ? NSPoint(x: 210, y: 210) : NSPoint(x: 260, y: 240))
        let read: () -> NSEvent? = {
            guard !points.isEmpty else { return nil }
            let point = points.removeFirst()
            return event(points.isEmpty ? .leftMouseUp : .leftMouseDragged,
                         window.convertPoint(fromScreen: point))
        }
        let down = event(.leftMouseDown, NSPoint(x: 10, y: 10))
        if let button = view as? PillToggleButton { button.trackPointer(down, nextEvent: read) }
        else if let image = view as? TaskBadgeMarkView { image.trackPointer(down, nextEvent: read) }
        check(!window.isVisible, "synthetic window stayed hidden")
    }
    let target = PillDragCheckTarget()
    let button = PillToggleButton(target: target, action: #selector(PillDragCheckTarget.clicked))
    var offsets: [CGSize] = []
    button.onDrag = { offsets.append($0) }
    exercise(button, drag: false)
    check(target.clicks == 1 && offsets.isEmpty, "bee click dispatches collapse once; clicks=\(target.clicks), offsets=\(offsets), origin=\(window.frame.origin)")
    exercise(button, drag: true)
    check(target.clicks == 1 && offsets == [CGSize(width: 50, height: 30)], "button drag moves without collapsing")
    check(window.frame.origin == NSPoint(x: 250, y: 230), "expanded window follows pointer")
    exercise(button, drag: true, returnToStart: true)
    check(target.clicks == 1 && offsets.last == .zero, "return drag does not collapse")
    let image = TaskBadgeMarkView()
    var clicks = 0
    image.onClick = { clicks += 1 }
    exercise(image, drag: false)
    check(clicks == 1, "compact bee click opens once")
    exercise(image, drag: true)
    check(clicks == 1 && window.frame.origin == NSPoint(x: 250, y: 230), "compact bee drags without opening")
    check(app.windows.allSatisfy { !$0.isVisible }, "no visible test windows")
    check(NSWorkspace.shared.frontmostApplication?.processIdentifier == active, "foreground focus unchanged")
    print("DRAG PASS \(checks) checks; no windows shown")
    exit(0)
}

private final class PillDragCheckTarget: NSObject {
    var clicks = 0
    @objc func clicked() { clicks += 1 }
}
