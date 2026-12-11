import AppKit

/// Only bee clicks use this confirmation; menu and keyboard recording flows stay unchanged.
final class RecordingStartPrompt: NSObject, NSPopoverDelegate {
    static let shared = RecordingStartPrompt()
    var presentsPopover = true
    private var popover = NSPopover()
    private weak var source: NSView?
    private var pending: (() -> Void)?
    private var generation = 0
    private weak var surface: RecorderSurfaceHost?
    private var outsideClick: Any?
    private var resigned: NSObjectProtocol?
    private weak var promptView: NSView?
    var hasPending: Bool { pending != nil }

    private override init() {
        super.init()
        popover.behavior = .transient
        popover.animates = true
        popover.delegate = self
    }

    func request(from source: NSView, confirm: @escaping () -> Void) {
        if self.source === source, pending != nil { return }
        cancel()
        popover = NSPopover()
        popover.behavior = .transient; popover.animates = true; popover.delegate = self
        self.source = source; pending = confirm
        generation += 1
        let token = generation
        let button = FlatButton(title: "?", fill: NSColor.systemRed.withAlphaComponent(0.12),
                                color: BoardTheme.ink, size: 18, weight: .semibold,
                                target: self, action: #selector(confirmStart))
        button.image = NSImage(systemSymbolName: "record.circle.fill", accessibilityDescription: nil)
        button.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 24, weight: .medium)
        button.contentTintColor = .systemRed; button.imagePosition = .imageLeft
        button.heightAnchor.constraint(equalToConstant: 40).isActive = true
        button.widthAnchor.constraint(equalToConstant: 64).isActive = true
        button.toolTip = "Начать запись?"; button.setAccessibilityLabel("Начать запись?")
        button.setAccessibilityIdentifier("recording.confirm.start")
        let stack = boardStack(.vertical, views: [button])
        stack.widthAnchor.constraint(equalToConstant: 64).isActive = true
        let controller = NSViewController()
        stack.frame = NSRect(origin: .zero, size: stack.fittingSize)
        controller.view = stack; controller.preferredContentSize = stack.fittingSize
        popover.contentViewController = controller
        guard presentsPopover else { return }
        guard source.window?.isVisible == true, !source.isHiddenOrHasHiddenAncestor else { cancel(); return }
        if let host = (source.window as? WidgetPanel)?.surfaceHost {
            surface = host; promptView = stack; host.showConfirmation(stack)
            outsideClick = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
                guard let self, let view = self.promptView else { return event }
                if event.window !== view.window || !view.bounds.contains(view.convert(event.locationInWindow, from: nil)) {
                    if let source = self.source, event.window === source.window,
                       source.bounds.contains(source.convert(event.locationInWindow, from: nil)) { return event }
                    self.cancel()
                }
                return event
            }
            resigned = NotificationCenter.default.addObserver(forName: NSWindow.didResignKeyNotification, object: host.window, queue: .main) { [weak self] _ in self?.cancel() }
        } else { popover.show(relativeTo: source.bounds, of: source, preferredEdge: .minX) }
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
        finishPrompt(keepFrame: true)
        action()
    }

    @objc func cancel() {
        finishPrompt(keepFrame: false)
    }
    private func finishPrompt(keepFrame: Bool) {
        pending = nil; source = nil; generation += 1
        if let outsideClick { NSEvent.removeMonitor(outsideClick) }; outsideClick = nil
        if let resigned { NotificationCenter.default.removeObserver(resigned) }; resigned = nil
        surface?.dismissConfirmation(keepFrame: keepFrame); surface = nil; promptView = nil
        popover.delegate = nil
        popover.close()
    }
    func popoverDidClose(_ notification: Notification) { pending = nil; source = nil; generation += 1 }
}
