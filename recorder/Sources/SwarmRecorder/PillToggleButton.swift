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
        updateBeacon()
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
        updateBeacon()
    }
    private func updateBeacon() {
        layer?.removeAnimation(forKey: "arrow.pulse")
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let pulse = CABasicAnimation(keyPath: "opacity")
        pulse.fromValue = 1; pulse.toValue = hovered ? 0.85 : 0.58
        pulse.duration = hovered ? 0.8 : 1.5
        pulse.autoreverses = true; pulse.repeatCount = .infinity
        layer?.add(pulse, forKey: "arrow.pulse")
    }
    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        let y = isFlipped ? bounds.height - local.y : local.y
        if cornerControl && local.x + y > bounds.width { return nil }
        return super.hitTest(point)
    }
    override func draw(_ dirtyRect: NSRect) {
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        if isFlipped {
            let transform = AffineTransform(translationByX: 0, byY: bounds.height)
            var flip = transform; flip.scale(x: 1, y: -1)
            (flip as NSAffineTransform).concat()
        }
        PillCornerArt.draw(in: bounds, highlighted: isHighlighted || hovered)
    }
    required init?(coder: NSCoder) { nil }
}

func pillCollapseFooter(_ button: PillToggleButton, board: BoardPanel) -> NSStackView {
    button.onDrag = { [weak board] in board?.onMoveAnchor?($0) }
    return boardStack(.horizontal, insets: NSEdgeInsets(top: 0, left: 8, bottom: 8, right: 8),
                      views: [button, boardSpacer()])
}
