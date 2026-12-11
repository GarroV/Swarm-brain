import AppKit
import RecorderKit

enum PillPointer {
    /// Track only this application's mouse events. A drag never dispatches a click.
    static func track(_ event: NSEvent, in view: NSView, click: () -> Void,
                      moved: ((CGSize) -> Void)? = nil, nextEvent: (() -> NSEvent?)? = nil) {
        guard let window = view.window else { return }
        let pointerDown = window.convertPoint(toScreen: event.locationInWindow)
        let host = (window as? WidgetPanel)?.surfaceHost
        var drag = PillDrag(pointer: pointerDown, windowOrigin: window.frame.origin)
        var beganMoving = false
        let read = nextEvent ?? { window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) }
        while let next = read() {
            let point = window.convertPoint(toScreen: next.locationInWindow)
            if drag.windowOrigin(at: point) != nil {
                if !beganMoving {
                    host?.beginDragging()
                    drag = PillDrag(pointer: pointerDown, windowOrigin: window.frame.origin)
                    beganMoving = true
                }
                if let position = drag.windowOrigin(at: point) {
                    let delta = CGSize(width: position.x - window.frame.minX, height: position.y - window.frame.minY)
                    if let host { host.move(by: delta) }
                    else if let moved { moved(delta) }
                    else { window.setFrameOrigin(position) }
                }
            }
            if next.type == .leftMouseUp { break }
        }
        if beganMoving { host?.endDragging() } else { click() }
    }
}
