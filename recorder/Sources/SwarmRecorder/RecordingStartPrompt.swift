import AppKit
import RecorderKit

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
        let stack = makeConfirmationView(lang: BoardL10n.language())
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
            stack.layer?.add(pulse, forKey: "recording.confirm.appear")
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            if self?.generation == token { self?.cancel() }
        }
    }

    func makeConfirmationView(lang: String) -> NSStackView {
        let title = BoardL10n.text("recording.confirm.start", lang: lang)
        let cancelTitle = BoardL10n.text("recording.confirm.cancel", lang: lang)
        let button = FlatButton(title: title, fill: NSColor.white.withAlphaComponent(0.055),
                                hover: NSColor.systemRed.withAlphaComponent(0.10),
                                color: BoardTheme.ink, size: 12.5, weight: .semibold, radius: 11,
                                target: self, action: #selector(confirmStart))
        button.image = NSImage(systemSymbolName: "record.circle.fill", accessibilityDescription: nil)
        button.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 14, weight: .medium)
        button.contentTintColor = .systemRed; button.imagePosition = .imageLeft; button.imageHugsTitle = true
        button.layer?.borderWidth = 1
        button.layer?.borderColor = NSColor.white.withAlphaComponent(0.09).cgColor
        let textWidth = (title as NSString).size(withAttributes: [.font: BoardTheme.font(12.5, .semibold)]).width
        NSLayoutConstraint.activate([button.widthAnchor.constraint(equalToConstant: max(136, ceil(textWidth) + 44)),
                                     button.heightAnchor.constraint(equalToConstant: 36)])
        button.toolTip = title; button.setAccessibilityLabel(title)
        button.setAccessibilityIdentifier("recording.confirm.start")
        let close = FlatButton(title: "", fill: .clear, hover: NSColor.white.withAlphaComponent(0.065),
                               radius: 14, target: self, action: #selector(cancel))
        close.setSymbol("xmark", color: BoardTheme.ink2, pointSize: 10, side: 28)
        close.toolTip = cancelTitle; close.setAccessibilityLabel(cancelTitle)
        close.setAccessibilityIdentifier("recording.confirm.cancel")
        let row = boardStack(.horizontal, spacing: 8, views: [button, close])
        row.alignment = .centerY; row.wantsLayer = true
        return row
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
