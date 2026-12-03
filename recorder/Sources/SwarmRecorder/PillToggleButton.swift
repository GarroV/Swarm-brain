import AppKit
import RecorderKit

/// The expanded surface keeps the same bee as its collapse control.
final class PillToggleButton: NSButton {
    var onDrag: ((CGSize) -> Void)?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        trackPointer(event)
    }
    func trackPointer(_ event: NSEvent, nextEvent: (() -> NSEvent?)? = nil) {
        PillPointer.track(event, in: self, click: { if let action = self.action { NSApp.sendAction(action, to: self.target, from: self) } }, moved: onDrag, nextEvent: nextEvent)
    }
    init(target: AnyObject, action: Selector) {
        super.init(frame: .zero)
        image = RoyArt.markImage(size: 40)
        imagePosition = .imageOnly
        imageScaling = .scaleProportionallyDown
        wantsLayer = true
        layer?.backgroundColor = NSColor(srgbRed: 0.10, green: 0.08, blue: 0.05, alpha: 1).cgColor
        layer?.cornerRadius = 10
        isBordered = false
        bezelStyle = .regularSquare
        self.target = target
        self.action = action
        let label = BoardL10n.language() == "ru" ? "Свернуть виджет" : "Collapse widget"
        toolTip = label
        setAccessibilityLabel(label)
        setAccessibilityIdentifier("pill.toggle")
        translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([widthAnchor.constraint(equalToConstant: 40),
                                     heightAnchor.constraint(equalToConstant: 40)])
        setContentHuggingPriority(.required, for: .horizontal)
    }
    required init?(coder: NSCoder) { nil }
}
