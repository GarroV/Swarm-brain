import AppKit
import RecorderKit

/// Navigation inside the single expanded surface, never another floating controller.
final class RecordingNavigation: NSStackView {
    enum Page { case board, notes }
    var onSelect: ((Page) -> Void)?
    private let control: NSSegmentedControl
    init(selected: Page) {
        let lang = BoardL10n.language()
        control = NSSegmentedControl(labels: [BoardL10n.text("board.title", lang: lang),
            BoardL10n.text("surface.recording", lang: lang)], trackingMode: .selectOne, target: nil, action: nil)
        super.init(frame: .zero)
        control.segmentStyle = .rounded
        control.font = .systemFont(ofSize: 12, weight: .medium)
        control.target = self; control.action = #selector(changed)
        select(selected)
        control.setAccessibilityIdentifier("recording.navigation")
        orientation = .horizontal; alignment = .centerY
        addArrangedSubview(control)
    }
    func select(_ page: Page) { control.selectedSegment = page == .board ? 0 : 1 }
    func chooseForTests(_ page: Page) { select(page); changed() }
    required init?(coder: NSCoder) { nil }
    @objc private func changed() { onSelect?(control.selectedSegment == 0 ? .board : .notes) }
}

@MainActor
func bindRecorderSurfaces(widget: RecorderWidget, board: BoardHub, notes: LiveNotesPanel, openNotes: @escaping () -> Void) {
    widget.ensurePanel()
    notes.surfaceHost = widget.surfaceHost
    RecorderNotices.shared.surfaceHost = widget.surfaceHost
    notes.anchor = { [weak widget] in widget?.currentFrame }
    notes.onMoveAnchor = { [weak widget] in widget?.movePillAnchor(by: $0) }
    board.onOpenNotes = openNotes
    notes.onPresentEmbedded = { content in board.presentRecordingNotes(content) }
    notes.onHideEmbedded = { board.removeRecordingNotes() }
    notes.onOpenBoard = { board.open() }
    notes.onDidHide = { widget.setExpandedSurface(.compact) }
    notes.onWillShow = {
        board.closeForNotes()
        widget.setExpandedSurface(.notes)
    }
}
