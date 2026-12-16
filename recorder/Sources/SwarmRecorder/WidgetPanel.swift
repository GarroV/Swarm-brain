import AppKit

/// Background and bee drags share one anchor-aware pointer path.
final class WidgetPanel: BoardWindow {
    weak var surfaceHost: RecorderSurfaceHost?
    var onDragEnd: (() -> Void)?

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown, canDragBackground(at: event.locationInWindow) {
            trackBackground(event)
        } else { super.sendEvent(event) }
    }

    func canDragBackground(at point: NSPoint) -> Bool {
        guard let root = contentView else { return false }
        if styleMask.contains(.resizable), (point.x < 8 || point.y < 8 || point.x > root.bounds.width - 8 || point.y > root.bounds.height - 8) { return false }
        guard let hit = root.hitTest(root.convert(point, from: nil)) else { return false }
        var candidate: NSView? = hit
        while let view = candidate {
            if view is TaskBadgeMarkView || view is WidgetGuideShield || view is NSTextView ||
               view is NSScrollView || view is NSScroller { return false }
            if let field = view as? NSTextField {
                if field.isEditable || field.isSelectable { return false }
            } else if view is NSControl { return false }
            if view === root { return true }
            candidate = view.superview
        }
        return false
    }

    func trackBackground(_ event: NSEvent, nextEvent: (() -> NSEvent?)? = nil) {
        guard let contentView else { return }
        PillPointer.track(event, in: contentView, click: {}, nextEvent: nextEvent)
    }
}
