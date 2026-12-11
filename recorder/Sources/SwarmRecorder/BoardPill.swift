import AppKit

/// The board uses the recorder's existing pill; this adapter never creates a window.
final class BoardPill {
    private let widget: RecorderWidget
    init(widget: RecorderWidget) { self.widget = widget }
    var onClick: (() -> Void)? {
        get { widget.sharedPill.onOpenBoard }
        set { widget.sharedPill.onOpenBoard = newValue }
    }
    var onMoved: (() -> Void)? {
        get { widget.sharedPill.onMoved }
        set { widget.sharedPill.onMoved = newValue }
    }
    var isVisible: Bool { widget.panel?.isVisible == true }
    var frame: NSRect? { widget.sharedPill.enabled ? widget.currentFrame : nil }
    func setCount(_ n: Int) { widget.sharedPill.setCount(n) }
    func move(by offset: CGSize) { widget.movePillAnchor(by: offset) }
    func setTooltip(_ s: String) { widget.sharedPill.expandButton?.toolTip = s }
    func show() { widget.setBoardEnabled(true) }
    func hide() { widget.setBoardEnabled(false) }
    func setExpanded(_ expanded: Bool) { widget.setExpandedSurface(expanded ? .board : .compact) }
    var surface: RecorderSurfaceHost? { widget.ensurePanel(); return widget.surfaceHost }
    var guideAnchors: [NSView] { [widget.sharedPill.mark, widget.sharedPill.expandButton].compactMap { $0 } }
    var canShowGuide: Bool { widget.sharedPill.mode == .board }
    func toggleRecording(recording: Bool) { widget.toggleRecordingFromPill(recording: recording) }
}
