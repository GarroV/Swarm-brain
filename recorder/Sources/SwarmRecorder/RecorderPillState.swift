import AppKit
import RecorderKit

enum RecorderExpandedSurface { case compact, board, notes }

final class RecorderPillState {
    enum Mode { case board, recording, processing, prompt }
    var mode: Mode = .board
    var surface: RecorderExpandedSurface = .compact
    var enabled = false
    var onOpenBoard: (() -> Void)?
    var onMoved: (() -> Void)?
    var admission: (id: String, onCancel: () -> Void)?
    let mark = TaskBadgeMarkView()
    let row = NSStackView()
    var expandButton: PillToggleButton?
    private var marks: [TaskBadgeMarkView] = []
    private(set) var count = 0

    func configure(rec: TaskBadgeMarkView, processing: TaskBadgeMarkView) {
        marks = [mark, rec, processing]
        mark.image = RoyArt.markImage(size: 40)
        mark.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([mark.widthAnchor.constraint(equalToConstant: 40),
                                     mark.heightAnchor.constraint(equalToConstant: 40)])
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
}

/// One badge renderer is used by the idle, recording and processing states of the same pill.
final class TaskBadgeMarkView: NSImageView {
    var onClick: (() -> Void)?
    override func accessibilityPerformPress() -> Bool {
        guard let onClick else { return false }
        onClick(); return true
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        trackPointer(event)
    }
    func trackPointer(_ event: NSEvent, nextEvent: (() -> NSEvent?)? = nil) {
        PillPointer.track(event, in: self, click: { self.onClick?() }, nextEvent: nextEvent)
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
        let ru = BoardL10n.language() == "ru"
        for (mark, stop) in [(sharedPill.mark, false), (recMark, true), (processingMark, false)] {
            let label = ru ? (stop ? "Остановить запись" : "Начать запись") : (stop ? "Stop recording" : "Start recording")
            mark.toolTip = label
            mark.setAccessibilityElement(true)
            mark.setAccessibilityRole(.button)
            mark.setAccessibilityLabel(label)
            mark.setAccessibilityIdentifier(stop ? "pill.record.stop" : "pill.record.start")
            mark.onClick = { [weak self] in
                if stop { self?.onStop?() } else { self?.onRecord?() }
            }
        }
        let arrow = PillToggleButton(target: self, action: #selector(pillExpandTapped), expanded: false)
        card.addSubview(arrow)
        NSLayoutConstraint.activate([arrow.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 4),
                                     arrow.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -4)])
        sharedPill.expandButton = arrow
    }
    @objc func pillExpandTapped() {
        if sharedPill.mode == .recording { onToggleNotes?() } else { openBoardAction() }
    }
    func movePillAnchor(by offset: CGSize) {
        guard let panel else { return }
        let moved = panel.frame.offsetBy(dx: offset.width, dy: offset.height)
        let center = CGPoint(x: moved.midX, y: moved.midY)
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(center) }) ?? panel.screen ?? NSScreen.main else { return }
        panel.setFrameOrigin(PillDrag.movedAnchor(panel.frame, by: offset, in: screen.visibleFrame).origin)
        rememberPlace(allowHidden: true)
        sharedPill.onMoved?()
    }
    func setBoardEnabled(_ enabled: Bool) {
        sharedPill.enabled = enabled
        if sharedPill.mode == .board { showBoardIfAvailable() }
    }
    func setExpandedSurface(_ surface: RecorderExpandedSurface) {
        sharedPill.surface = surface
        if surface == .compact {
            if sharedPill.mode == .board && !sharedPill.enabled { hide() }
            else { present() }
        } else { panel?.orderOut(nil) }
    }
    @objc func openBoardAction() { sharedPill.onOpenBoard?() }
}
