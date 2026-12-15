import Foundation

/// A drag remains a drag even when the pointer returns to its starting point.
public struct PillDrag {
    private let pointer: CGPoint
    private let origin: CGPoint
    public private(set) var isDragging = false
    public init(pointer: CGPoint, windowOrigin: CGPoint) {
        self.pointer = pointer
        origin = windowOrigin
    }
    public mutating func windowOrigin(at point: CGPoint) -> CGPoint? {
        let dx = point.x - pointer.x, dy = point.y - pointer.y
        if hypot(dx, dy) >= 4 { isDragging = true }
        guard isDragging else { return nil }
        return CGPoint(x: origin.x + dx, y: origin.y + dy)
    }
    public static func movedAnchor(_ frame: CGRect, by offset: CGSize, in screen: CGRect) -> CGRect {
        let moved = frame.offsetBy(dx: offset.width, dy: offset.height)
        return CGRect(origin: WidgetPlacement.origin(savedInset: WidgetPlacement.inset(of: moved, in: screen),
                                                     size: frame.size, in: screen), size: frame.size)
    }
}
