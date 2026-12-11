import AppKit

/// One visible window and one persistent bee. Other controllers supply content, never windows.
final class RecorderSurfaceHost {
    enum Page { case compact, board, notes, offer, notice, confirmation }
    let window: WidgetPanel
    private let root = SurfaceRoot()
    private let badge: NSView
    private var content: NSView?
    private var contentSize = NSSize.zero
    private var notice: NSView?
    private var noticeSize = NSSize.zero
    private var confirmation: NSView?
    private var timer: Timer?
    private var completion: (() -> Void)?
    private var generation = 0
    private var positioned = false
    var animationsEnabled = true
    var presentsWindow = true
    var onPresentationChange: (() -> Void)?
    private(set) var page: Page = .compact { didSet { onPresentationChange?() } }
    private(set) var compactFrame = NSRect(x: 0, y: 0, width: 64, height: 64)
    private(set) var growsLeft = true
    private(set) var growsDown = true
    private(set) var isAnimating = false
    var onCollapse: (() -> Void)?
    var onEscape: (() -> Bool)?
    var isExpanded: Bool { page != .compact && page != .confirmation }

    init(window: WidgetPanel, badge: NSView) {
        self.window = window; self.badge = badge
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor(srgbRed: 0.09, green: 0.075, blue: 0.05, alpha: 0.99).cgColor
        root.layer?.cornerRadius = 18; root.layer?.masksToBounds = true
        root.layer?.borderWidth = 1; root.layer?.borderColor = RoyArt.amber.withAlphaComponent(0.3).cgColor
        badge.layer?.backgroundColor = NSColor.clear.cgColor; badge.layer?.borderWidth = 0
        badge.removeFromSuperview(); badge.translatesAutoresizingMaskIntoConstraints = true
        root.addSubview(badge)
        root.onLayout = { [weak self] in self?.layout() }
        window.surfaceHost = self
        window.contentView = root
        window.onEscape = { [weak self] in
            if RecordingStartPrompt.shared.hasPending { RecordingStartPrompt.shared.cancel(); return true }
            if self?.onEscape?() == true { return true }
            self?.onCollapse?(); return true
        }
    }

    func position(_ frame: NSRect) {
        let offset = NSSize(width: frame.minX - compactFrame.minX, height: frame.minY - compactFrame.minY)
        compactFrame = NSRect(origin: frame.origin, size: NSSize(width: 64, height: 64))
        positioned = true
        if page == .compact { window.setFrame(compactFrame, display: false) }
        else { window.setFrameOrigin(NSPoint(x: window.frame.minX + offset.width, y: window.frame.minY + offset.height)) }
        layout()
    }

    func adoptDraggedAnchor(_ frame: NSRect) {
        compactFrame = frame; positioned = true; layout()
    }

    func frame(for size: NSSize) -> NSRect { geometry(for: size).frame }

    private func geometry(for size: NSSize) -> (frame: NSRect, left: Bool, down: Bool) {
        let screen = NSScreen.screens.first { $0.frame.intersects(compactFrame) }?.visibleFrame
            ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let left = compactFrame.maxX - screen.minX, right = screen.maxX - compactFrame.minX
        let below = compactFrame.maxY - screen.minY, above = screen.maxY - compactFrame.minY
        let growsLeft = left >= min(size.width, right)
        let growsDown = below >= min(size.height, above)
        let width = max(64, min(size.width, growsLeft ? left : right))
        let height = max(64, min(size.height, growsDown ? below : above))
        return (NSRect(x: growsLeft ? compactFrame.maxX - width : compactFrame.minX,
                      y: growsDown ? compactFrame.maxY - height : compactFrame.minY,
                      width: width, height: height), growsLeft, growsDown)
    }

    func target(for size: NSSize) -> NSRect {
        let result = geometry(for: size)
        growsLeft = result.left; growsDown = result.down
        return result.frame
    }

    func show(_ next: Page, content view: NSView, size: NSSize, makeKey: Bool = false,
              delegate: NSWindowDelegate? = nil, focus: NSView? = nil, collapse: (() -> Void)? = nil) {
        let target = target(for: size)
        page = next; onCollapse = collapse
        if content !== view { content?.removeFromSuperview(); content = view; view.removeFromSuperview(); root.addSubview(view, positioned: .below, relativeTo: badge) }
        contentSize = target.size
        view.translatesAutoresizingMaskIntoConstraints = true
        view.setFrameSize(target.size)
        window.delegate = delegate
        if next != .board { onEscape = nil; window.styleMask.remove(.resizable); window.contentMinSize = NSSize(width: 64, height: 64) }
        window.isMovableByWindowBackground = false
        window.level = next == .board || next == .notes ? .normal : .floating
        transition(to: target) { [weak self] in
            guard let self else { return }
            if makeKey, self.presentsWindow { NSApp.activate(ignoringOtherApps: true); self.window.makeKeyAndOrderFront(nil) }
            if let focus { self.window.makeFirstResponder(focus) }
        }
        if presentsWindow { window.orderFrontRegardless() }
    }

    func reserveBeeSlot(in header: NSStackView, bee: NSView) {
        let slotID = NSUserInterfaceItemIdentifier("recorder.bee.slot")
        let others = header.arrangedSubviews.filter { $0 !== bee && $0.identifier != slotID }
        let slot = NSView(); slot.identifier = slotID; slot.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([slot.widthAnchor.constraint(equalToConstant: 48), slot.heightAnchor.constraint(equalToConstant: 48)])
        header.setViews(growsLeft ? others + [slot] : [slot] + others, in: .leading)
    }

    func showRecordingContent(_ content: NSView, bee: TaskBadgeMarkView?, header: NSStackView?,
                              size: NSSize, makeKey: Bool, delegate: NSWindowDelegate, focus: NSView?, collapse: @escaping () -> Void) {
        _ = target(for: size)
        if let header, let bee { reserveBeeSlot(in: header, bee: bee) }
        show(.notes, content: content, size: size, makeKey: makeKey, delegate: delegate, focus: focus, collapse: collapse)
    }

    func synchronizeLiveResize() {
        contentSize = window.contentLayoutRect.size
        compactFrame.origin = NSPoint(x: growsLeft ? window.frame.maxX - 64 : window.frame.minX,
                                     y: growsDown ? window.frame.maxY - 64 : window.frame.minY)
        content?.setFrameSize(contentSize); layout()
    }

    func resize(_ size: NSSize, for owner: Page) {
        guard page == owner else { return }
        let target = target(for: size); contentSize = target.size
        content?.setFrameSize(target.size)
        if !isAnimating { window.setFrame(target, display: true); layout() }
    }

    func collapse(completion: (() -> Void)? = nil) {
        page = notice == nil ? .compact : .notice; onCollapse = nil; onEscape = nil
        confirmation?.removeFromSuperview(); confirmation = nil
        window.delegate = nil; window.level = .floating
        window.styleMask.remove(.resizable); window.contentMinSize = NSSize(width: 64, height: 64)
        let destination = notice == nil ? compactFrame : target(for: NSSize(width: max(320, noticeSize.width + 20), height: noticeSize.height + 76))
        transition(to: destination) { [weak self] in
            self?.content?.removeFromSuperview(); self?.content = nil
            completion?()
        }
    }

    func refreshBadge() {
        onPresentationChange?()
        if !positioned { position(window.frame) }
        badge.isHidden = false
        if page == .compact && !isAnimating { window.setFrame(compactFrame, display: true) }
        layout()
    }

    func showOffer(_ view: NSView, size: NSSize) {
        if page == .board || page == .notes { return }
        show(.offer, content: view, size: NSSize(width: max(320, size.width), height: size.height + 64))
    }
    func clearOffer() { if page == .offer { collapse() } }

    func showNotice(_ view: NSView?, size: NSSize = .zero) {
        if notice !== view { notice?.removeFromSuperview(); notice = view }
        noticeSize = size
        guard let view else { if page == .notice { collapse() }; return }
        view.removeFromSuperview(); view.translatesAutoresizingMaskIntoConstraints = true
        root.addSubview(view, positioned: .below, relativeTo: badge)
        if page == .compact || page == .confirmation || page == .notice {
            page = .notice
            transition(to: target(for: NSSize(width: max(320, size.width + 20), height: size.height + 76)))
        }
        layout(); if presentsWindow { window.orderFrontRegardless() }
    }

    func showConfirmation(_ view: NSView) {
        confirmation?.removeFromSuperview(); confirmation = view
        view.translatesAutoresizingMaskIntoConstraints = true
        root.addSubview(view, positioned: .above, relativeTo: nil)
        if page == .compact { page = .confirmation; transition(to: target(for: NSSize(width: 148, height: 64))) }
        layout(); if presentsWindow { window.makeKeyAndOrderFront(nil) }
    }
    func dismissConfirmation(keepFrame: Bool = false) {
        confirmation?.removeFromSuperview(); confirmation = nil
        if page == .confirmation && !keepFrame { collapse() }
        else if page == .confirmation {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                if self?.page == .confirmation && self?.confirmation == nil { self?.collapse() }
            }
        }
    }

    private func layout() {
        let bee = NSRect(x: compactFrame.minX - window.frame.minX, y: compactFrame.minY - window.frame.minY, width: 64, height: 64)
        badge.frame = bee
        if let content {
            let inset: CGFloat = page == .offer ? 10 : 0
            let size = page == .offer ? NSSize(width: contentSize.width - 20, height: contentSize.height - 74) : contentSize
            content.frame = NSRect(x: growsLeft ? bee.maxX - size.width + inset : bee.minX + inset,
                                   y: growsDown ? bee.maxY - size.height - (page == .offer ? 64 : 0) : bee.minY + (page == .offer ? 64 : 0),
                                   width: size.width, height: size.height)
        }
        notice?.frame = NSRect(x: growsLeft ? bee.maxX - noticeSize.width - 10 : bee.minX + 10,
                               y: growsDown ? bee.maxY - noticeSize.height - 66 : bee.minY + 66,
                               width: noticeSize.width, height: noticeSize.height)
        confirmation?.frame = NSRect(x: growsLeft ? bee.maxX - 140 : bee.minX + 72,
                                     y: bee.minY + 12, width: 64, height: 40)
        badge.layoutSubtreeIfNeeded()
    }

    private func transition(to target: NSRect, completion: (() -> Void)? = nil) {
        timer?.invalidate(); generation += 1
        let token = generation, start = window.frame, began = Date.timeIntervalSinceReferenceDate
        self.completion = completion
        guard animationsEnabled, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
            isAnimating = false; self.completion = nil
            window.setFrame(target, display: true); layout(); completion?(); return
        }
        isAnimating = true
        let tick = Timer(timeInterval: 1 / 60, repeats: true) { [weak self] timer in
            guard let self, self.generation == token else { timer.invalidate(); return }
            let t = min(1, (Date.timeIntervalSinceReferenceDate - began) / 0.32)
            let p = t * t * (3 - 2 * t)
            let rect = NSRect(x: start.minX + (target.minX - start.minX) * p,
                              y: start.minY + (target.minY - start.minY) * p,
                              width: start.width + (target.width - start.width) * p,
                              height: start.height + (target.height - start.height) * p)
            self.window.setFrame(rect, display: true); self.layout()
            if t >= 1 { timer.invalidate(); self.timer = nil; self.isAnimating = false; self.completion?(); self.completion = nil }
        }
        timer = tick; RunLoop.main.add(tick, forMode: .common)
    }
}

private final class SurfaceRoot: NSView {
    var onLayout: (() -> Void)?
    override func layout() { super.layout(); onLayout?() }
}
