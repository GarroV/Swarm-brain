import AppKit
import RecorderKit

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
    private var confirmationSize = NSSize(width: 64, height: 40)
    private var timer: Timer?
    private var completion: (() -> Void)?
    private var generation = 0
    private var positioned = false
    private var movementObserver: NSObjectProtocol?
    private var transitionTarget: NSRect?
    private var deferredPresentation: (() -> Void)?
    private var deferredResize: (() -> Void)?
    private var deferredNotice: (() -> Void)?
    private var deferredCollapse: (() -> Void)?
    private var dragMoved = false
    private(set) var isDragging = false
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
        root.paintTheme()
        root.layer?.cornerRadius = 18; root.layer?.masksToBounds = true
        root.layer?.borderWidth = 1; root.layer?.borderColor = RoyArt.amber.withAlphaComponent(0.3).cgColor
        badge.layer?.backgroundColor = NSColor.clear.cgColor; badge.layer?.borderWidth = 0
        badge.removeFromSuperview(); badge.translatesAutoresizingMaskIntoConstraints = true
        root.addSubview(badge)
        root.onLayout = { [weak self] in self?.layout() }
        window.surfaceHost = self
        window.contentView = root
        window.isMovableByWindowBackground = false
        movementObserver = NotificationCenter.default.addObserver(forName: NSWindow.didMoveNotification, object: window, queue: .main) { [weak self] _ in
            guard let self, !self.isAnimating else { return }
            self.layout()
        }
        window.onEscape = { [weak self] in
            if RecordingStartPrompt.shared.hasPending { RecordingStartPrompt.shared.cancel(); return true }
            if self?.onEscape?() == true { return true }
            self?.onCollapse?(); return true
        }
    }

    deinit { if let movementObserver { NotificationCenter.default.removeObserver(movementObserver) } }

    private var localBadgeFrame: NSRect {
        let bounds = root.bounds
        return NSRect(x: growsLeft ? bounds.maxX - 64 : bounds.minX,
                      y: growsDown ? bounds.maxY - 64 : bounds.minY, width: 64, height: 64)
    }

    func position(_ frame: NSRect) {
        let offset = NSSize(width: frame.minX - compactFrame.minX, height: frame.minY - compactFrame.minY)
        compactFrame = NSRect(origin: frame.origin, size: NSSize(width: 64, height: 64))
        positioned = true
        if page == .compact { window.setFrame(compactFrame, display: false) }
        else { window.setFrameOrigin(NSPoint(x: window.frame.minX + offset.width, y: window.frame.minY + offset.height)) }
        layout()
    }

    func beginDragging() {
        guard !isDragging else { return }
        finishTransition()
        isDragging = true; dragMoved = false
    }

    func move(by offset: CGSize) {
        let moved = window.frame.offsetBy(dx: offset.width, dy: offset.height)
        let center = NSPoint(x: moved.midX, y: moved.midY)
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(center) }) ?? window.screen ?? NSScreen.main else { return }
        let destination = PillDrag.movedAnchor(window.frame, by: offset, in: screen.visibleFrame)
        let dx = destination.minX - window.frame.minX, dy = destination.minY - window.frame.minY
        guard dx != 0 || dy != 0 else { return }
        dragMoved = true
        compactFrame = compactFrame.offsetBy(dx: dx, dy: dy)
        window.setFrameOrigin(destination.origin); layout()
    }

    func endDragging() {
        guard isDragging else { return }
        isDragging = false
        if dragMoved { window.onDragEnd?() }
        let close = deferredCollapse, show = deferredPresentation, resize = deferredResize, notice = deferredNotice
        deferredCollapse = nil; deferredPresentation = nil; deferredResize = nil; deferredNotice = nil
        if let close { close(); finishTransition() }
        show?(); resize?(); notice?()
    }

    private func finishTransition() {
        guard let target = transitionTarget, isAnimating else { return }
        timer?.invalidate(); timer = nil; generation += 1; isAnimating = false
        let finished = completion; completion = nil; transitionTarget = nil
        window.setFrame(target, display: true); layout(); finished?()
    }

    func frame(for size: NSSize) -> NSRect { geometry(for: size).frame }

    private func geometry(for size: NSSize, preserveDirection: Bool = true) -> (frame: NSRect, left: Bool, down: Bool) {
        let screen = NSScreen.screens.first { $0.frame.intersects(compactFrame) }?.visibleFrame
            ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let left = compactFrame.maxX - screen.minX, right = screen.maxX - compactFrame.minX
        let below = compactFrame.maxY - screen.minY, above = screen.maxY - compactFrame.minY
        let preserve = isDragging || (preserveDirection && page != .compact)
        let growsLeft = preserve ? self.growsLeft : left >= min(size.width, right)
        let growsDown = preserve ? self.growsDown : below >= min(size.height, above)
        let width = max(64, min(size.width, growsLeft ? left : right))
        let height = max(64, min(size.height, growsDown ? below : above))
        return (NSRect(x: growsLeft ? compactFrame.maxX - width : compactFrame.minX,
                      y: growsDown ? compactFrame.maxY - height : compactFrame.minY,
                      width: width, height: height), growsLeft, growsDown)
    }

    func target(for size: NSSize, preserveDirection: Bool = true) -> NSRect {
        let result = geometry(for: size, preserveDirection: preserveDirection)
        growsLeft = result.left; growsDown = result.down
        return result.frame
    }

    func show(_ next: Page, content view: NSView, size: NSSize, makeKey: Bool = false,
              delegate: NSWindowDelegate? = nil, focus: NSView? = nil, collapse: (() -> Void)? = nil) {
        if isDragging {
            deferredPresentation = { [weak self] in self?.show(next, content: view, size: size, makeKey: makeKey, delegate: delegate, focus: focus, collapse: collapse) }; return
        }
        let target = target(for: size, preserveDirection: page == next)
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
        _ = target(for: size, preserveDirection: page == .notes)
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
        if isDragging { deferredResize = { [weak self] in self?.resize(size, for: owner) }; return }
        let target = target(for: size); contentSize = target.size
        content?.setFrameSize(target.size)
        if !isAnimating { window.setFrame(target, display: true); layout() }
    }

    func collapse(completion: (() -> Void)? = nil) {
        if isDragging {
            deferredPresentation = nil
            let previous = deferredCollapse
            deferredCollapse = { [weak self] in previous?(); self?.finishTransition(); self?.collapse(completion: completion) }; return
        }
        page = notice == nil ? .compact : .notice; onCollapse = nil; onEscape = nil
        confirmation?.removeFromSuperview(); confirmation = nil
        window.delegate = nil; window.level = .floating
        window.styleMask.remove(.resizable); window.contentMinSize = NSSize(width: 64, height: 64)
        let destination = notice == nil ? compactFrame : target(for: NSSize(width: noticeSize.width + 84, height: max(64, noticeSize.height + 20)), preserveDirection: false)
        transition(to: destination) { [weak self] in
            self?.content?.removeFromSuperview(); self?.content = nil
            completion?()
        }
    }

    func refreshBadge() {
        onPresentationChange?()
        if !positioned { position(window.frame) }
        badge.isHidden = false
        if page == .compact && !isAnimating {
            layout()
            window.setFrame(compactFrame, display: true)
        }
        layout()
    }

    func showOffer(_ view: NSView, size: NSSize) {
        if page == .board || page == .notes { return }
        if isDragging { deferredPresentation = { [weak self] in self?.showOffer(view, size: size) }; return }
        let frame = target(for: size, preserveDirection: page == .offer)
        let fitted = (view as? RecorderOfferCard)?.fittedSize(width: frame.width, beeOnRight: growsLeft, beeAtTop: growsDown) ?? frame.size
        show(.offer, content: view, size: fitted)
    }
    func clearOffer() { if page == .offer { collapse() } }

    func showNotice(_ view: NSView?, size: NSSize = .zero) {
        if isDragging { deferredNotice = { [weak self] in self?.showNotice(view, size: size) }; return }
        if notice !== view { notice?.removeFromSuperview(); notice = view }
        noticeSize = size
        guard let view else { if page == .notice { collapse() }; return }
        view.removeFromSuperview(); view.translatesAutoresizingMaskIntoConstraints = true
        root.addSubview(view, positioned: .below, relativeTo: badge)
        if page == .compact || page == .confirmation || page == .notice {
            let preserve = page == .notice
            page = .notice
            transition(to: target(for: NSSize(width: size.width + 84, height: max(64, size.height + 20)), preserveDirection: preserve))
        }
        layout(); if presentsWindow { window.orderFrontRegardless() }
    }

    func showConfirmation(_ view: NSView) {
        confirmation?.removeFromSuperview(); confirmation = view
        confirmationSize = NSSize(width: max(64, view.fittingSize.width), height: max(32, view.fittingSize.height))
        view.translatesAutoresizingMaskIntoConstraints = true
        root.addSubview(view, positioned: .above, relativeTo: nil)
        if page == .compact { page = .confirmation; transition(to: target(for: NSSize(width: confirmationSize.width + 84, height: max(64, confirmationSize.height + 24)), preserveDirection: false)) }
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
        let bee: NSRect
        if isAnimating {
            bee = NSRect(x: compactFrame.minX - window.frame.minX, y: compactFrame.minY - window.frame.minY, width: 64, height: 64)
        } else {
            bee = localBadgeFrame
            compactFrame = window.convertToScreen(root.convert(bee, to: nil))
        }
        badge.frame = bee
        if let content {
            content.frame = NSRect(x: growsLeft ? bee.maxX - contentSize.width : bee.minX,
                                   y: growsDown ? bee.maxY - contentSize.height : bee.minY,
                                   width: contentSize.width, height: contentSize.height)
        }
        if page == .notice {
            notice?.frame = NSRect(x: growsLeft ? bee.minX - noticeSize.width - 8 : bee.maxX + 8,
                                   y: growsDown ? bee.maxY - noticeSize.height - 10 : bee.minY + 10,
                                   width: noticeSize.width, height: noticeSize.height)
        } else {
            notice?.frame = NSRect(x: growsLeft ? bee.maxX - noticeSize.width - 10 : bee.minX + 10,
                                   y: growsDown ? bee.maxY - noticeSize.height - 66 : bee.minY + 66,
                                   width: noticeSize.width, height: noticeSize.height)
        }
        confirmation?.frame = NSRect(x: growsLeft ? bee.minX - confirmationSize.width - 8 : bee.maxX + 8,
                                     y: bee.midY - confirmationSize.height / 2,
                                     width: confirmationSize.width, height: confirmationSize.height)
        badge.layoutSubtreeIfNeeded()
    }

    private func transition(to target: NSRect, completion: (() -> Void)? = nil) {
        timer?.invalidate(); generation += 1
        let token = generation, start = window.frame, began = Date.timeIntervalSinceReferenceDate
        self.completion = completion; transitionTarget = target
        guard animationsEnabled, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
            isAnimating = false; self.completion = nil; transitionTarget = nil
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
            if t >= 1 { timer.invalidate(); self.timer = nil; self.isAnimating = false; self.transitionTarget = nil; self.completion?(); self.completion = nil }
        }
        timer = tick; RunLoop.main.add(tick, forMode: .common)
    }
}

private final class SurfaceRoot: NSView {
    var onLayout: (() -> Void)?
    override func layout() { super.layout(); onLayout?() }
    func paintTheme() {
        layer?.backgroundColor = LayerPaint.cg(BoardTheme.panelBg, in: self)
        layer?.borderColor = LayerPaint.cg(BoardTheme.amber.withAlphaComponent(0.3), in: self)
    }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        paintTheme()
    }
}
