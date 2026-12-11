import AppKit
import RecorderKit

enum PillPointer {
    /// Track only this application's mouse events. A drag never dispatches a click.
    static func track(_ event: NSEvent, in view: NSView, click: () -> Void,
                      moved: ((CGSize) -> Void)? = nil, nextEvent: (() -> NSEvent?)? = nil) {
        guard let window = view.window else { return }
        let origin = window.frame.origin
        var drag = PillDrag(pointer: window.convertPoint(toScreen: event.locationInWindow), windowOrigin: origin)
        let read = nextEvent ?? { window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) }
        while let next = read() {
            let point = window.convertPoint(toScreen: next.locationInWindow)
            if let position = drag.windowOrigin(at: point) {
                if let moved { moved(CGSize(width: position.x - window.frame.minX, height: position.y - window.frame.minY)) }
                else { window.setFrameOrigin(position) }
            }
            if next.type == .leftMouseUp { break }
        }
        if !drag.isDragging { click() }
    }
}
