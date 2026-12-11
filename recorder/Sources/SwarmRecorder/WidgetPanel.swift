import AppKit

// Панель капсулы. Отличает перетаскивание мышкой от любого другого сдвига окна: помнить
// место надо только после первого (решение владельца 12.11.2026). Окно двигает AppKit
// внутри `sendEvent(mouseDown)` (isMovableByWindowBackground) — после возврата из него
// сравниваем положение с тем, что было на mouseDown. Системные сдвиги (смена мониторов),
// показ и переход капсула ↔ баннер через мышь не идут и сюда не попадают.
final class WidgetPanel: BoardWindow {
    weak var surfaceHost: RecorderSurfaceHost?
    var onDragEnd: (() -> Void)?
    private var originAtMouseDown: CGPoint?
    private var anchorAtMouseDown: NSRect?
    private var pointerAtMouseDown: NSPoint?

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown { originAtMouseDown = frame.origin; anchorAtMouseDown = surfaceHost?.compactFrame; pointerAtMouseDown = NSEvent.mouseLocation }
        super.sendEvent(event)
        switch event.type {
        case .leftMouseUp:
            finishDragIfMoved()
        case .leftMouseDown where NSEvent.pressedMouseButtons & 1 == 0:
            finishDragIfMoved()   // цикл перетаскивания уже отработал внутри super и мышь отпущена
        default:
            break
        }
    }

    private func finishDragIfMoved() {
        guard let start = originAtMouseDown else { return }
        originAtMouseDown = nil
        let pointer = NSEvent.mouseLocation
        let dragged = pointerAtMouseDown.map { hypot(pointer.x - $0.x, pointer.y - $0.y) >= 4 } ?? false
        pointerAtMouseDown = nil
        if dragged, frame.origin != start {
            if let anchorAtMouseDown { surfaceHost?.adoptDraggedAnchor(anchorAtMouseDown.offsetBy(dx: frame.minX - start.x, dy: frame.minY - start.y)) }
            onDragEnd?()
        }
        anchorAtMouseDown = nil
    }
}
