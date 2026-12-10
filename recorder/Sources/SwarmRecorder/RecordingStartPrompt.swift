import AppKit

/// Only bee clicks use this confirmation; menu and keyboard recording flows stay unchanged.
final class RecordingStartPrompt: NSObject, NSPopoverDelegate {
    static let shared = RecordingStartPrompt()
    var presentsPopover = true
    private var popover = NSPopover()
    private weak var source: NSView?
    private var pending: (() -> Void)?
    private var generation = 0
    var hasPending: Bool { pending != nil }

    private override init() {
        super.init()
        popover.behavior = .transient
        popover.animates = true
        popover.delegate = self
    }

    func request(from source: NSView, confirm: @escaping () -> Void) {
        cancel()
        popover = NSPopover()
        popover.behavior = .transient; popover.animates = true; popover.delegate = self
        self.source = source; pending = confirm
        generation += 1
        let token = generation
        let button = FlatButton(title: "Начать запись?", fill: BoardTheme.amber,
                                color: BoardTheme.amberInk, size: 14, weight: .semibold,
                                target: self, action: #selector(confirmStart))
        button.image = NSImage(systemSymbolName: "record.circle", accessibilityDescription: nil)
        button.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 22, weight: .medium)
        button.contentTintColor = BoardTheme.amberInk; button.imagePosition = .imageLeft
        button.heightAnchor.constraint(equalToConstant: 44).isActive = true
        button.widthAnchor.constraint(equalToConstant: 198).isActive = true
        button.setAccessibilityIdentifier("recording.confirm.start")
        let cancelButton = FlatButton(title: "Отмена", fill: .clear, target: self, action: #selector(cancel))
        cancelButton.keyEquivalent = "\u{1b}"; cancelButton.setAccessibilityIdentifier("recording.confirm.cancel")
        let stack = boardStack(.vertical, spacing: 6, insets: NSEdgeInsets(top: 10, left: 10, bottom: 8, right: 10),
                               views: [button, cancelButton])
        stack.widthAnchor.constraint(equalToConstant: 218).isActive = true
        let controller = NSViewController()
        stack.frame = NSRect(origin: .zero, size: stack.fittingSize)
        controller.view = stack; controller.preferredContentSize = stack.fittingSize
        popover.contentViewController = controller
        guard presentsPopover else { return }
        guard source.window?.isVisible == true, !source.isHiddenOrHasHiddenAncestor else { cancel(); return }
        popover.show(relativeTo: source.bounds, of: source, preferredEdge: .minX)
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            let pulse = CABasicAnimation(keyPath: "opacity")
            pulse.fromValue = 0.6; pulse.toValue = 1; pulse.duration = 0.2
            button.layer?.add(pulse, forKey: "recording.confirm.appear")
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            if self?.generation == token { self?.cancel() }
        }
    }

    @objc func confirmStart() {
        guard let action = pending else { return }
        if presentsPopover && (source?.window?.isVisible != true || source?.isHiddenOrHasHiddenAncestor != false) {
            cancel(); return
        }
        cancel()
        action()
    }

    @objc func cancel() {
        pending = nil; source = nil; generation += 1
        popover.delegate = nil
        popover.close()
    }
    func popoverDidClose(_ notification: Notification) { pending = nil; source = nil; generation += 1 }
}
