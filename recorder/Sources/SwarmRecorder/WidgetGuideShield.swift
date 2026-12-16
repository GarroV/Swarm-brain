import AppKit

/// The real layout stays visible, but tutorial gestures cannot edit notes, tasks or start capture.
final class WidgetGuideShield: NSView {
    var onBee: ((TaskBadgeMarkView) -> Void)?
    var onArrow: (() -> Void)?
    var onOther: (() -> Void)?
    var onDismiss: (() -> Void)?
    private let bees: [TaskBadgeMarkView]
    private let arrows: [PillToggleButton]
    private let controls: [(NSControl, Bool)]
    private weak var previousResponder: NSResponder?

    init(root: NSView) {
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        let views = descendants(root)
        bees = views.compactMap { $0 as? TaskBadgeMarkView }
        arrows = views.compactMap { $0 as? PillToggleButton }
        controls = views.compactMap { view in
            guard let control = view as? NSControl, !(control is NSImageView), !(control is PillToggleButton) else { return nil }
            if let field = control as? NSTextField, !field.isEditable { return nil }
            return (control, control.isEnabled)
        }
        super.init(frame: root.bounds)
        previousResponder = root.window?.firstResponder
        for (control, _) in controls { control.isEnabled = false }
        for bee in bees { bee.tutorialAction = { [weak self, weak bee] in
            if let bee { self?.onBee?(bee) }
        } }
        for arrow in arrows { arrow.tutorialAction = { [weak self] in self?.onArrow?() } }
        setAccessibilityElement(false)
    }
    required init?(coder: NSCoder) { nil }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        activate(at: convert(event.locationInWindow, from: nil))
    }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { onDismiss?() } else { onOther?() }
    }
    func activate(at point: NSPoint) {
        if arrows.contains(where: { arrow in
            guard !arrow.isHiddenOrHasHiddenAncestor, let parent = arrow.superview else { return false }
            return arrow.hitTest(parent.convert(point, from: self)) != nil
        }) { onArrow?(); return }
        if let bee = bees.first(where: { !$0.isHiddenOrHasHiddenAncestor && $0.bounds.contains($0.convert(point, from: self)) }) {
            onBee?(bee); return
        }
        onOther?()
    }
    func detach() {
        for bee in bees { bee.tutorialAction = nil }
        for arrow in arrows { arrow.tutorialAction = nil }
        for (control, enabled) in controls { control.isEnabled = enabled }
        if window?.firstResponder === self { window?.makeFirstResponder(previousResponder) }
        removeFromSuperview()
    }
}
