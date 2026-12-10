import AppKit
import RecorderKit

/// Separate disclosure control; the bee is reserved for recording.
final class PillToggleButton: NSButton {
    var onDrag: ((CGSize) -> Void)?
    var tutorialAction: (() -> Void)?
    private var cornerControl = false
    private var hoverTracking: NSTrackingArea?
    private(set) var hovered = false
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverTracking { removeTrackingArea(hoverTracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area); hoverTracking = area
    }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }
    override func mouseEntered(with event: NSEvent) { setHovered(true) }
    override func mouseExited(with event: NSEvent) { setHovered(false) }
    func setHovered(_ value: Bool) {
        hovered = value
        WidgetHover.apply(to: self, hovered: value, scale: 1.05, offset: CGSize(width: -0.4, height: isFlipped ? 0.4 : -0.4))
        if !cornerControl { layer?.backgroundColor = value ? LayerPaint.cg(BoardTheme.amberSoft, in: self) : NSColor.clear.cgColor }
        needsDisplay = true
    }
    override var alignmentRectInsets: NSEdgeInsets { NSEdgeInsets() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        trackPointer(event)
    }
    func trackPointer(_ event: NSEvent, nextEvent: (() -> NSEvent?)? = nil) {
        PillPointer.track(event, in: self, click: { self.performClick(nil) }, moved: onDrag, nextEvent: nextEvent)
    }
    override func performClick(_ sender: Any?) {
        if let tutorialAction { tutorialAction() } else { super.performClick(sender) }
    }
    override func accessibilityPerformPress() -> Bool {
        if let tutorialAction { tutorialAction(); return true }
        return super.accessibilityPerformPress()
    }
    init(target: AnyObject, action: Selector, expanded: Bool = true) {
        super.init(frame: .zero)
        cornerControl = !expanded
        image = NSImage(systemSymbolName: "arrow.down.left", accessibilityDescription: nil)
        symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 12, weight: .semibold)
        contentTintColor = RoyArt.amber
        imagePosition = .imageOnly
        imageScaling = .scaleProportionallyDown
        wantsLayer = true
        layer?.backgroundColor = NSColor.clear.cgColor
        isBordered = false
        bezelStyle = .regularSquare
        self.target = target
        self.action = action
        let label = BoardL10n.language() == "ru" ? (expanded ? "Свернуть блокнот" : "Развернуть блокнот") : (expanded ? "Collapse notepad" : "Expand notepad")
        toolTip = label
        setAccessibilityLabel(label)
        setAccessibilityIdentifier(expanded ? "pill.toggle" : "pill.expand")
        translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([widthAnchor.constraint(equalToConstant: expanded ? 22 : 28),
                                     heightAnchor.constraint(equalToConstant: expanded ? 22 : 28)])
        setContentHuggingPriority(.required, for: .horizontal)
    }
    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        let y = isFlipped ? bounds.height - local.y : local.y
        if cornerControl && local.x + y > bounds.width { return nil }
        return super.hitTest(point)
    }
    override func draw(_ dirtyRect: NSRect) {
        guard cornerControl else { super.draw(dirtyRect); return }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        if isFlipped {
            let transform = AffineTransform(translationByX: 0, byY: bounds.height)
            var flip = transform; flip.scale(x: 1, y: -1)
            (flip as NSAffineTransform).concat()
        }
        let corner = NSBezierPath()
        corner.move(to: .zero); corner.line(to: NSPoint(x: bounds.width, y: 0))
        corner.line(to: NSPoint(x: 0, y: bounds.height)); corner.close()
        RoyArt.amber.withAlphaComponent(isHighlighted || hovered ? 0.25 : 0.10).setFill(); corner.fill()
        let edge = NSBezierPath()
        edge.move(to: NSPoint(x: 0, y: bounds.height)); edge.line(to: NSPoint(x: bounds.width, y: 0))
        edge.lineWidth = 0.7; RoyArt.amber.withAlphaComponent(0.35).setStroke(); edge.stroke()
        let arrow = NSBezierPath()
        arrow.move(to: NSPoint(x: 13, y: 13)); arrow.line(to: NSPoint(x: 5, y: 5))
        arrow.move(to: NSPoint(x: 5, y: 12)); arrow.line(to: NSPoint(x: 5, y: 5))
        arrow.line(to: NSPoint(x: 12, y: 5))
        arrow.lineWidth = 1.8; arrow.lineCapStyle = .round; arrow.lineJoinStyle = .round
        RoyArt.amber.setStroke(); arrow.stroke()
    }
    required init?(coder: NSCoder) { nil }
}

func pillCollapseFooter(_ button: PillToggleButton, board: BoardPanel) -> NSStackView {
    button.onDrag = { [weak board] in board?.onMoveAnchor?($0) }
    return boardStack(.horizontal, insets: NSEdgeInsets(top: 0, left: 8, bottom: 8, right: 8),
                      views: [button, boardSpacer()])
}
