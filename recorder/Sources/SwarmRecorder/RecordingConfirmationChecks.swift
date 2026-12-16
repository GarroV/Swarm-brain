import AppKit
import RecorderKit

/// Real confirmation controls, hidden native window and stub actions only.
@MainActor func runRecordingConfirmationChecks() {
    let widget = RecorderWidget()
    widget.ensurePanel()
    let host = widget.surfaceHost!, window = widget.panel!
    host.presentsWindow = false; host.animationsEnabled = false
    widget.setBoardEnabled(true)
    widget.sharedPill.setCount(7)
    let prompt = RecordingStartPrompt.shared
    prompt.presentsPopover = false
    defer { prompt.cancel(); prompt.presentsPopover = true; widget.hide() }
    let root = window.contentView!
    var checks = 0, started = 0
    func check(_ condition: @autoclosure () -> Bool, _ name: String) {
        guard condition() else { print("CONFIRM FAIL \(name)"); exit(1) }
        checks += 1; print("CONFIRM OK \(name)")
    }
    for language in BoardL10n.dictionaries.keys.sorted() + ["unknown-language"] {
        let view = prompt.makeConfirmationView(lang: language)
        let buttons = view.arrangedSubviews.compactMap { $0 as? NSButton }
        let start = buttons.first { $0.accessibilityIdentifier() == "recording.confirm.start" }!
        let cancel = buttons.first { $0.accessibilityIdentifier() == "recording.confirm.cancel" }!
        let title = BoardL10n.text("recording.confirm.start", lang: language)
        check(start.title == title && !title.contains("recording.confirm"), "localized action has real text: \(language)")
        check(cancel.accessibilityLabel() == BoardL10n.text("recording.confirm.cancel", lang: language),
              "cancel is localized: \(language)")
        prompt.request(from: widget.sharedPill.mark) { started += 1 }
        host.showConfirmation(view)
        root.layoutSubtreeIfNeeded()
        let bee = root.convert(widget.sharedPill.mark.bounds, from: widget.sharedPill.mark)
        let controls = root.convert(view.bounds, from: view)
        check(root.bounds.contains(controls) && !bee.intersects(controls) && view.bounds.height == 36,
              "slim controls fit beside the bee without overlap: \(language)")
        check(start.keyEquivalent.isEmpty && started == 0, "opening confirmation cannot start recording")
        if let index = CommandLine.arguments.firstIndex(of: "--confirmation-preview"), index + 1 < CommandLine.arguments.count,
           BoardL10n.dictionaries[language] != nil, let bitmap = root.bitmapImageRepForCachingDisplay(in: root.bounds) {
            root.cacheDisplay(in: root.bounds, to: bitmap)
            let path = CommandLine.arguments[index + 1] + "-" + language + ".png"
            try! bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
        }
        cancel.performClick(nil)
        check(!prompt.hasPending && started == 0, "cancel discards the pending action")
        host.dismissConfirmation()
    }
    let view = prompt.makeConfirmationView(lang: BoardL10n.fallbackLanguage)
    let start = view.arrangedSubviews.compactMap { $0 as? NSButton }.first!
    prompt.request(from: widget.sharedPill.mark) { started += 1 }
    host.showConfirmation(view)
    start.performClick(nil); start.performClick(nil)
    check(started == 1 && !prompt.hasPending, "explicit confirmation starts the stub action exactly once")
    host.dismissConfirmation()
    check(NSApplication.shared.windows.allSatisfy { !$0.isVisible }, "confirmation checks show no windows and capture no audio")
    print("CONFIRM PASS \(checks) checks")
}
