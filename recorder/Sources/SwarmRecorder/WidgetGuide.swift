import AppKit
import RecorderKit

/// A one-time tour of real controls. It never invokes recording or note submission.
final class WidgetGuide: NSObject, NSPopoverDelegate {
    static let seenKey = "BumblebeeWidgetGuideVersion"
    static let version = 2
    static let pages: [(key: String, symbol: String)] = [
        ("bee", "record.circle"), ("arrow", "arrow.down.left"),
        ("tasks", "checklist"), ("notes", "note.text"), ("meetings", "calendar")
    ]
    private let defaults: UserDefaults
    private let presentsPopover: Bool
    private let lang: String
    private let popover = NSPopover()
    private var anchor: ((Int) -> NSView?)?
    private var onFinish: (() -> Void)?
    private var switching = false
    private var shield: WidgetGuideShield?
    private weak var demoBee: TaskBadgeMarkView?
    private var demoLabel: NSTextField?
    private(set) var isDemonstrating = false
    private var generation = 0
    private(set) var step = 0
    private(set) var isActive = false
    var shouldShowAutomatically: Bool { defaults.integer(forKey: Self.seenKey) < Self.version }
    var pageSizeForTests: NSSize { popover.contentViewController?.view.fittingSize ?? .zero }
    var pageViewForTests: NSView? { popover.contentViewController?.view }

    init(defaults: UserDefaults = .standard, presentsPopover: Bool = true, lang: String = BoardL10n.language()) {
        self.defaults = defaults
        self.presentsPopover = presentsPopover
        self.lang = lang
        super.init()
        popover.behavior = .applicationDefined
        popover.animates = false
        popover.delegate = self
    }

    func start(anchor: @escaping (Int) -> NSView?, onFinish: @escaping () -> Void) {
        guard !isActive else { return }
        self.anchor = anchor; self.onFinish = onFinish
        step = 0; isActive = true
        showStep()
    }

    @objc func next() {
        guard isActive else { return }
        if step == Self.pages.count - 1 { finish() }
        else { step += 1; showStep() }
    }

    @objc func back() {
        guard isActive, step > 0 else { return }
        step -= 1; showStep()
    }

    @objc func finish() {
        guard isActive else { return }
        isActive = false; generation += 1
        clearShield()
        switching = true; popover.close(); switching = false
        defaults.set(Self.version, forKey: Self.seenKey)
        let completion = onFinish
        anchor = nil; onFinish = nil
        completion?()
    }

    func popoverDidClose(_ notification: Notification) { if !switching { finish() } }

    private func showStep() {
        generation += 1
        let token = generation
        clearShield()
        switching = true; popover.close()
        guard let view = anchor?(step) else { switching = false; finish(); return }
        installShield(over: view.window?.contentView)
        popover.contentViewController = makePage()
        switching = false
        guard presentsPopover else { return }
        // Allow the existing expansion animation to finish before attaching the callout.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self, weak view] in
            guard let self, self.isActive, self.generation == token else { return }
            guard let view, view.window?.isVisible == true, !view.isHiddenOrHasHiddenAncestor else {
                self.finish(); return
            }
            var rect = view.bounds
            rect.size.height = min(24, rect.height)
            if !view.isFlipped { rect.origin.y = view.bounds.maxY - rect.height }
            self.popover.show(relativeTo: rect, of: view, preferredEdge: .minX)
        }
    }

    private func makePage() -> NSViewController {
        let page = Self.pages[step]
        let icon = NSImageView(image: NSImage(systemSymbolName: page.symbol, accessibilityDescription: nil)!)
        icon.contentTintColor = BoardTheme.amber
        icon.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([icon.widthAnchor.constraint(equalToConstant: 24), icon.heightAnchor.constraint(equalToConstant: 24)])
        let progress = boardLabel(BoardL10n.format("guide.progress", lang: lang, step + 1, Self.pages.count), size: 12, color: BoardTheme.ink2)
        let header = boardStack(.horizontal, spacing: 8, views: [icon, boardLabel(text("guide.mode"), size: 12, color: BoardTheme.amber), boardSpacer(), progress])
        let title = wrapping(text("guide.\(page.key).title"), size: 17, weight: .semibold)
        let body = wrapping(text("guide.\(page.key).body"), size: 13.5)
        let status = wrapping(text("guide.safe"), size: 12)
        status.textColor = BoardTheme.ink2; demoLabel = status
        let skip = FlatButton(title: text("guide.skip"), fill: .clear, target: self, action: #selector(finish))
        skip.keyEquivalent = "\u{1b}"; skip.setAccessibilityIdentifier("widget.guide.skip")
        let back = FlatButton(title: text("guide.back"), target: self, action: #selector(back))
        back.isHidden = step == 0; back.setAccessibilityIdentifier("widget.guide.back")
        let next = FlatButton(title: text(step == Self.pages.count - 1 ? "guide.finish" : "guide.next"), fill: BoardTheme.amber,
                              color: BoardTheme.amberInk, weight: .semibold, target: self, action: #selector(next))
        next.keyEquivalent = "\r"; next.setAccessibilityIdentifier("widget.guide.next")
        let actions = boardStack(.horizontal, spacing: 8, views: [skip, boardSpacer(), back, next])
        let stack = boardStack(.vertical, spacing: 12, insets: NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16),
                               views: [header, title, body, status, actions])
        stack.widthAnchor.constraint(equalToConstant: 344).isActive = true
        let controller = NSViewController()
        stack.frame = NSRect(origin: .zero, size: stack.fittingSize)
        controller.view = stack
        controller.preferredContentSize = stack.fittingSize
        return controller
    }

    private func text(_ key: String) -> String { BoardL10n.text(key, lang: lang) }

    private func wrapping(_ text: String, size: CGFloat, weight: NSFont.Weight = .regular) -> NSTextField {
        let field = NSTextField(wrappingLabelWithString: text)
        field.font = BoardTheme.font(size, weight); field.textColor = BoardTheme.ink
        field.preferredMaxLayoutWidth = 312
        field.translatesAutoresizingMaskIntoConstraints = false
        field.widthAnchor.constraint(equalToConstant: 312).isActive = true
        return field
    }

    private func installShield(over root: NSView?) {
        guard let root else { return }
        let shield = WidgetGuideShield(root: root)
        shield.onBee = { [weak self] bee in self?.simulateBee(bee) }
        shield.onArrow = { [weak self] in
            guard let self else { return }
            self.step = self.step < 2 ? 2 : 1; self.showStep()
        }
        shield.onOther = { [weak self] in
            guard let self else { return }
            self.demoLabel?.stringValue = self.text("guide.other")
        }
        shield.onDismiss = { [weak self] in self?.finish() }
        shield.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(shield, positioned: .above, relativeTo: nil)
        NSLayoutConstraint.activate([shield.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            shield.trailingAnchor.constraint(equalTo: root.trailingAnchor), shield.topAnchor.constraint(equalTo: root.topAnchor),
            shield.bottomAnchor.constraint(equalTo: root.bottomAnchor)])
        self.shield = shield
        root.window?.makeFirstResponder(shield)
    }

    private func simulateBee(_ bee: TaskBadgeMarkView) {
        if isDemonstrating {
            isDemonstrating = false; demoBee?.setRecordingAction(recording: false)
            demoLabel?.stringValue = text("guide.demo.stopped")
            return
        }
        RecordingStartPrompt.shared.request(from: bee) { [weak self, weak bee] in
            guard let self, self.isActive, let bee else { return }
            self.demoBee = bee; self.isDemonstrating = true
            bee.setRecordingAction(recording: true)
            self.demoLabel?.stringValue = self.text("guide.demo.recording")
        }
    }

    private func clearShield() {
        RecordingStartPrompt.shared.cancel()
        demoBee?.setRecordingAction(recording: false); demoBee = nil; isDemonstrating = false
        shield?.detach(); shield = nil
    }
}

/// Keep the small settings menu separate from the board's layout.
final class BoardSettingsMenu: NSObject {
    private var onMeetings: (() -> Void)?
    private var onGuide: (() -> Void)?
    static func show(in view: NSView, lang: String, meetings: Bool,
                     onMeetings: @escaping () -> Void, onGuide: @escaping () -> Void) {
        let target = BoardSettingsMenu()
        target.onMeetings = onMeetings; target.onGuide = onGuide
        let menu = NSMenu()
        let meetingsItem = NSMenuItem(title: BoardL10n.text("settings.meetings", lang: lang), action: #selector(toggleMeetings), keyEquivalent: "")
        meetingsItem.target = target; meetingsItem.state = meetings ? .on : .off
        let guide = NSMenuItem(title: BoardL10n.text("guide.menu", lang: lang), action: #selector(openGuide), keyEquivalent: "")
        guide.target = target
        menu.items = [meetingsItem, .separator(), guide]
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: view.bounds.height + 2), in: view)
        withExtendedLifetime(target) {}
    }
    @objc private func toggleMeetings() { onMeetings?() }
    @objc private func openGuide() { onGuide?() }
}
