import AppKit
import RecorderKit

enum RecorderExpandedSurface { case compact, board, notes }

final class RecorderPillState {
    enum Mode { case board, recording, processing, prompt }
    var mode: Mode = .board
    var surface: RecorderExpandedSurface = .compact
    var enabled = false
    var recordingActive = false
    var onOpenBoard: (() -> Void)?
    var onMoved: (() -> Void)?
    var admission: (id: String, onCancel: () -> Void)?
    let mark = TaskBadgeMarkView()
    let row = NSStackView()
    var expandButton: PillToggleButton?
    var meterControls: NSView?
    var processingControls: NSView?
    private var marks: [TaskBadgeMarkView] = []
    private(set) var count = 0

    func configure(rec: TaskBadgeMarkView, processing: TaskBadgeMarkView) {
        marks = [mark, rec, processing]
        mark.image = RoyArt.markImage(size: 40)
        mark.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([mark.widthAnchor.constraint(equalToConstant: 48),
                                     mark.heightAnchor.constraint(equalToConstant: 48)])
        mark.setAccessibilityLabel(BoardL10n.text("board.pill.tip", lang: BoardL10n.language()))
        row.orientation = .vertical
        row.setViews([mark], in: .top)
        row.isHidden = true
        setCount(count)
    }
    func setCount(_ n: Int) {
        count = max(0, n)
        for mark in marks { mark.count = count }
    }
    func updateCompactControls() {
        row.isHidden = false
        mark.setRecordingAction(recording: recordingActive)
        expandButton?.isHidden = false
        meterControls?.isHidden = mode != .recording
        processingControls?.isHidden = mode != .processing
    }
}

/// One badge renderer is used by the idle, recording and processing states of the same pill.
final class TaskBadgeMarkView: NSImageView {
    var onClick: (() -> Void)?
    var tutorialAction: (() -> Void)?
    private var hoverTracking: NSTrackingArea?
    private var hovered = false
    private var beaconRecording = false
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        updateGlyph(recording: beaconRecording)
    }
    private func updateGlyph(recording: Bool) {
        let size = image?.size.width ?? max(32, bounds.width)
        effectiveAppearance.performAsCurrentDrawingAppearance {
            image = RoyArt.widgetGlyphImage(size: size, recording: recording)
        }
    }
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
        WidgetHover.apply(to: self, hovered: value, scale: 1.06)
        layer?.shadowOpacity = value ? 1 : (beaconRecording ? 0.8 : 0.45)
        layer?.shadowRadius = value ? 7 : (beaconRecording ? 5 : 3)
    }
    weak var disclosureControl: PillToggleButton?
    override func hitTest(_ point: NSPoint) -> NSView? {
        if let arrow = disclosureControl, let parent = superview, let card = arrow.superview,
           arrow.hitTest(card.convert(point, from: parent)) != nil { return nil }
        return super.hitTest(point)
    }
    var onDrag: ((CGSize) -> Void)?
    static func recordingButton(recording: Bool, onClick: @escaping () -> Void) -> TaskBadgeMarkView {
        let mark = TaskBadgeMarkView()
        mark.image = RoyArt.widgetGlyphImage(size: 40, recording: recording)
        mark.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([mark.widthAnchor.constraint(equalToConstant: 48),
                                     mark.heightAnchor.constraint(equalToConstant: 48)])
        mark.setRecordingAction(recording: recording)
        mark.onClick = onClick
        return mark
    }
    func setRecordingAction(recording: Bool, animate: Bool = true) {
        let label = BoardL10n.language() == "ru" ? (recording ? "Остановить запись" : "Начать запись") : (recording ? "Stop recording" : "Start recording")
        toolTip = label
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(label)
        setAccessibilityIdentifier(recording ? "pill.record.stop" : "pill.record.start")
        if beaconRecording != recording { layer?.removeAnimation(forKey: "bee.pulse") }
        beaconRecording = recording
        updateGlyph(recording: recording)
        if animate { setBeacon(recording: recording) }
    }
    func setBeacon(recording: Bool) {
        beaconRecording = recording
        updateGlyph(recording: recording)
        wantsLayer = true
        guard let layer else { return }
        layer.shadowColor = (recording ? NSColor.systemRed : RoyArt.amber).cgColor
        layer.shadowRadius = hovered ? 7 : (recording ? 5 : 3)
        layer.shadowOffset = .zero
        layer.shadowOpacity = hovered ? 1 : (recording ? 0.8 : 0.45)
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { layer.removeAnimation(forKey: "bee.pulse"); return }
        if let existing = layer.animation(forKey: "bee.pulse") as? CABasicAnimation,
           existing.toValue as? Double == (recording ? 0.74 : 0.62) { return }
        let pulse = CABasicAnimation(keyPath: "opacity")
        pulse.fromValue = 1.0; pulse.toValue = recording ? 0.74 : 0.62
        pulse.duration = 2.1
        pulse.autoreverses = true; pulse.repeatCount = .infinity
        layer.add(pulse, forKey: "bee.pulse")
    }
    override func accessibilityPerformPress() -> Bool {
        activate()
    }
    @discardableResult private func activate() -> Bool {
        if let tutorialAction { tutorialAction(); return true }
        guard onClick != nil else { return false }
        if accessibilityIdentifier() == "pill.record.start" {
            RecordingStartPrompt.shared.request(from: self) { [weak self] in self?.onClick?() }
        } else { onClick?() }
        return true
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        trackPointer(event)
    }
    func trackPointer(_ event: NSEvent, nextEvent: (() -> NSEvent?)? = nil) {
        PillPointer.track(event, in: self, click: { self.activate() }, moved: onDrag, nextEvent: nextEvent)
    }
    var count = 0 { didSet { needsDisplay = true } }
    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        guard count > 0 else { return }
        let label = count > 99 ? "99+" : String(count)
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.monospacedDigitSystemFont(ofSize: 10, weight: .medium),
            .foregroundColor: NSColor(srgbRed: 0.10, green: 0.08, blue: 0.05, alpha: 1)]
        let size = label.size(withAttributes: attrs)
        let width = min(bounds.width, max(16, size.width + 6))
        let badge = NSRect(x: bounds.maxX - width, y: bounds.maxY - 15, width: width, height: 15)
        RoyArt.amber.setFill()
        NSBezierPath(roundedRect: badge, xRadius: 7.5, yRadius: 7.5).fill()
        label.draw(at: NSPoint(x: badge.midX - size.width / 2, y: badge.midY - size.height / 2), withAttributes: attrs)
    }
}

extension RecorderWidget {
    func configurePillActions(in card: NSView, processingMark: TaskBadgeMarkView) {
        for (mark, stop) in [(sharedPill.mark, false), (recMark, true), (processingMark, false)] {
            mark.setRecordingAction(recording: stop, animate: mark !== processingMark)
            mark.onClick = { [weak self] in
                if stop { self?.onStop?() } else { self?.onRecord?() }
            }
        }
        sharedPill.mark.onClick = { [weak self] in
            guard let self else { return }
            self.toggleRecordingFromPill(recording: self.sharedPill.recordingActive)
        }
        let arrow = PillToggleButton(target: self, action: #selector(pillExpandTapped), expanded: false)
        card.addSubview(arrow)
        NSLayoutConstraint.activate([arrow.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 0),
                                     arrow.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: 0)])
        sharedPill.expandButton = arrow
        let move: (CGSize) -> Void = { [weak self] in self?.movePillAnchor(by: $0) }
        sharedPill.mark.onDrag = move; arrow.onDrag = move
        for mark in [sharedPill.mark, recMark, processingMark] { mark.disclosureControl = arrow }
    }
    @objc func pillExpandTapped() {
        if sharedPill.recordingActive { onToggleNotes?() } else { openBoardAction() }
    }
    func toggleRecordingFromPill(recording: Bool) {
        if recording { onStop?() } else { onRecord?() }
    }
    func configurePillAccessories(in card: NSView, meter: NSView, processing: [NSView]) {
        let controls = NSStackView(views: processing)
        controls.orientation = .horizontal; controls.spacing = 2; controls.alignment = .centerY
        for view in [meter, controls] {
            view.translatesAutoresizingMaskIntoConstraints = false
            card.addSubview(view)
            NSLayoutConstraint.activate([view.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -8),
                                         view.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -8)])
        }
        sharedPill.meterControls = meter
        sharedPill.processingControls = controls
        if let arrow = sharedPill.expandButton { card.addSubview(arrow, positioned: .above, relativeTo: nil) }
    }
    func movePillAnchor(by offset: CGSize) {
        guard let panel else { return }
        let moved = (surfaceHost?.compactFrame ?? panel.frame).offsetBy(dx: offset.width, dy: offset.height)
        let center = CGPoint(x: moved.midX, y: moved.midY)
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(center) }) ?? panel.screen ?? NSScreen.main else { return }
        let frame = PillDrag.movedAnchor(surfaceHost?.compactFrame ?? panel.frame, by: offset, in: screen.visibleFrame)
        surfaceHost?.position(frame)
        if surfaceHost == nil { panel.setFrameOrigin(frame.origin) }
        rememberPlace(allowHidden: true)
        sharedPill.onMoved?()
    }
    func setBoardEnabled(_ enabled: Bool) {
        sharedPill.enabled = enabled
        if sharedPill.mode == .board { showBoardIfAvailable() }
    }
    func updateExpandedControls() {
        let expanded = surfaceHost?.page == .board || surfaceHost?.page == .notes
        sharedPill.expandButton?.isHidden = expanded
        if expanded { sharedPill.meterControls?.isHidden = true; sharedPill.processingControls?.isHidden = true }
    }
    func setExpandedSurface(_ surface: RecorderExpandedSurface) {
        sharedPill.surface = surface
        if surface == .compact {
            if sharedPill.mode == .board && !sharedPill.enabled { hide() }
            else { present() }
            if surfaceHost?.page == .board || surfaceHost?.page == .notes { surfaceHost?.collapse() }
        }
    }
    @objc func openBoardAction() { sharedPill.onOpenBoard?() }
}
