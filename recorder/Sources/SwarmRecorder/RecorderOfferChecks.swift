import AppKit
import RecorderKit

/// Layout and action routing only; hidden windows, no calls, recording or network.
@MainActor func runRecorderOfferChecks() {
    let widget = RecorderWidget()
    widget.ensurePanel()
    let host = widget.surfaceHost!
    host.presentsWindow = false; host.animationsEnabled = false
    defer { widget.hide() }
    var checks = 0
    func check(_ condition: @autoclosure () -> Bool, _ name: String) {
        guard condition() else { print("OFFER FAIL \(name)"); exit(1) }
        checks += 1; print("OFFER OK \(name)")
    }
    func views(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap(views) }
    func snapshot(_ suffix: String) {
        guard let index = CommandLine.arguments.firstIndex(of: "--offer-preview"), index + 1 < CommandLine.arguments.count,
              let root = widget.panel?.contentView,
              let bitmap = root.bitmapImageRepForCachingDisplay(in: root.bounds) else { return }
        root.cacheDisplay(in: root.bounds, to: bitmap)
        let path = CommandLine.arguments[index + 1] + suffix + ".png"
        try! bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
    }
    let longTitle = "December Marketers community Meeting — обсуждение итогов месяца и планов команды"
    let choices = [
        RecorderWidget.Choice(key: "one", notice: MeetingNotice(title: "Bi-weekly Knowledge sync", subtitle: "14:00 — 14:45 · идёт"), missed: nil, canJoin: true),
        RecorderWidget.Choice(key: "two", notice: MeetingNotice(title: longTitle, subtitle: "14:00 — 15:30 · идёт"), missed: MissedCapsule(missId: "hidden", busy: false, buttonTitle: "Позвать бота", failure: nil), canJoin: true)
    ]
    widget.showChoice(choices, reminder: true, promptKey: "hidden-overlap")
    let root = widget.panel!.contentView!
    root.layoutSubtreeIfNeeded()
    let descendants = views(root)
    let title = descendants.compactMap { $0 as? NSTextField }.first { $0.stringValue == "Встречи в одно время" }!
    let titleFrame = root.convert(title.bounds, from: title)
    print("OFFER GEOMETRY root=\(root.bounds) title=\(titleFrame)")
    check(abs(titleFrame.minX - 16) <= 2 && titleFrame.maxY > root.bounds.maxY - 64,
          "heading shares the bee row without an empty header")
    let close = descendants.compactMap { $0 as? NSButton }.first { $0.accessibilityIdentifier() == "banner.close" }!
    let closeFrame = root.convert(close.bounds, from: close)
    let beeFrame = root.convert(widget.sharedPill.mark.bounds, from: widget.sharedPill.mark)
    check(!closeFrame.intersects(beeFrame), "dismiss button does not overlap bee")
    let longLabel = descendants.compactMap { $0 as? NSTextField }.first { $0.stringValue == longTitle }!
    check(longLabel.frame.width >= 300 && longLabel.frame.height > 17, "long meeting title wraps across the full list width")
    for button in descendants.compactMap({ $0 as? NSButton }).filter({ !$0.isHiddenOrHasHiddenAncestor }) {
        let frame = root.convert(button.bounds, from: button)
        check(root.bounds.contains(frame), "visible action fits inside card: \(button.title)")
    }
    check(root.bounds.width == 360 && root.bounds.height < 310, "two-meeting offer stays compact")
    var joined: String?, recorded: String?
    widget.onJoinChoice = { joined = $0 }; widget.onRecordChoice = { recorded = $0 }
    descendants.compactMap { $0 as? NSButton }.first { $0.accessibilityIdentifier() == "choice.join.1" }!.performClick(nil)
    descendants.compactMap { $0 as? NSButton }.first { $0.accessibilityIdentifier() == "choice.record.0" }!.performClick(nil)
    check(joined == "two" && recorded == "one", "reflow preserves the selected meeting actions")
    snapshot("-choice")
    widget.showPending(notice: MeetingNotice(title: "Еженедельная встреча", subtitle: "14:00 — 15:00 · идёт"), canJoin: true, promptKey: "hidden-single")
    root.layoutSubtreeIfNeeded()
    check(root.bounds.height < 150, "single-meeting offer fits its content")
    check(views(root).compactMap { $0 as? NSButton }.contains { $0.title == "Записать" && !$0.isHiddenOrHasHiddenAncestor },
          "single offer uses the same recording caption as meeting choices")
    snapshot("-single")
    widget.showAdmissionWaiting(id: "hidden-wait", title: "Подключение к встрече",
                                body: "Ожидаем подтверждение входа в комнату. Если браузер запросил вход, выберите рабочую учётную запись и вернитесь к встрече.", onCancel: {})
    root.layoutSubtreeIfNeeded()
    let card = views(root).compactMap { $0 as? RecorderOfferCard }.first!
    let fields = views(card).compactMap { $0 as? NSTextField }
    let subtitle = fields.first { $0.stringValue.hasPrefix("Ожидаем") }!
    let body = views(card).compactMap { $0 as? NSStackView }.first { $0.arrangedSubviews.count == 1 && $0.arrangedSubviews.first is NSStackView }!
    let subtitleFrame = card.convert(subtitle.bounds, from: subtitle)
    let bodyFrame = card.convert(body.bounds, from: body)
    check(subtitleFrame.height > 26 && subtitleFrame.minY >= bodyFrame.maxY + 8, "multiline waiting text grows the header without overlapping actions")
    let leftBeeSize = card.fittedSize(width: 360, beeOnRight: false)
    card.setFrameSize(leftBeeSize); card.layoutSubtreeIfNeeded()
    let leftClose = card.convert(close.bounds, from: close)
    let leftText = card.convert(subtitle.bounds, from: subtitle)
    check(leftText.maxX < leftClose.minX, "left-anchored bee still reserves space for dismiss")
    check(NSApplication.shared.windows.allSatisfy { !$0.isVisible }, "offer checks never show windows")
    print("OFFER PASS \(checks) checks")
}
