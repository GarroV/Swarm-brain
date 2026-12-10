import AppKit
import RecorderKit

/// Separate disclosure control; the bee is reserved for recording.
final class PillToggleButton: NSButton {
    var onDrag: ((CGSize) -> Void)?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        trackPointer(event)
    }
    func trackPointer(_ event: NSEvent, nextEvent: (() -> NSEvent?)? = nil) {
        PillPointer.track(event, in: self, click: { if let action = self.action { NSApp.sendAction(action, to: self.target, from: self) } }, moved: onDrag, nextEvent: nextEvent)
    }
    init(target: AnyObject, action: Selector, expanded: Bool = true) {
        super.init(frame: .zero)
        image = NSImage(systemSymbolName: expanded ? "arrow.down.right" : "arrow.up.left", accessibilityDescription: nil)
        symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 12, weight: .semibold)
        contentTintColor = RoyArt.amber
        imagePosition = .imageOnly
        imageScaling = .scaleProportionallyDown
        wantsLayer = true
        layer?.backgroundColor = NSColor(srgbRed: 0.10, green: 0.08, blue: 0.05, alpha: 1).cgColor
        layer?.cornerRadius = 6
        isBordered = false
        bezelStyle = .regularSquare
        self.target = target
        self.action = action
        let label = BoardL10n.language() == "ru" ? (expanded ? "Свернуть блокнот" : "Развернуть блокнот") : (expanded ? "Collapse notepad" : "Expand notepad")
        toolTip = label
        setAccessibilityLabel(label)
        setAccessibilityIdentifier(expanded ? "pill.toggle" : "pill.expand")
        translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([widthAnchor.constraint(equalToConstant: 24),
                                     heightAnchor.constraint(equalToConstant: 24)])
        setContentHuggingPriority(.required, for: .horizontal)
    }
    required init?(coder: NSCoder) { nil }
}

func pillCollapseFooter(_ button: PillToggleButton) -> NSStackView {
    boardStack(.horizontal, insets: NSEdgeInsets(top: 0, left: 8, bottom: 8, right: 8),
               views: [button, boardSpacer()])
}
