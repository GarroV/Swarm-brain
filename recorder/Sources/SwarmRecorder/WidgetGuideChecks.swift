import AppKit
import RecorderKit

private final class GuideActionProbe: NSObject {
    var calls = 0
    @objc func invoke() { calls += 1 }
}

/// Only guide navigation and its isolated preference domain; no visible popovers or recording.
@MainActor func runWidgetGuideChecks() {
    let confirmation = RecordingStartPrompt.shared
    confirmation.presentsPopover = false
    defer { confirmation.cancel(); confirmation.presentsPopover = true }
    let suite = "widget-guide-checks-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let guide = WidgetGuide(defaults: defaults, presentsPopover: false)
    let anchor = NSView(frame: NSRect(x: 0, y: 0, width: 64, height: 64))
    var visited: [Int] = [], finished = 0, checks = 0
    func check(_ value: @autoclosure () -> Bool, _ title: String) {
        guard value() else { print("GUIDE FAIL \(title)"); exit(1) }
        checks += 1; print("GUIDE OK \(title)")
    }
    func fields(_ view: NSView) -> [String] {
        (view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.flatMap(fields)
    }
    let fallback = BoardL10n.dictionaries[BoardL10n.fallbackLanguage]!
    for (language, dictionary) in BoardL10n.dictionaries {
        check(Set(dictionary.keys) == Set(fallback.keys), "\(language) has every widget translation")
        check(dictionary.values.allSatisfy { !$0.isEmpty }, "\(language) translations are nonempty")
        for (key, value) in fallback {
            for placeholder in ["%d", "%@"] {
                check(value.components(separatedBy: placeholder).count == dictionary[key]!.components(separatedBy: placeholder).count,
                      "\(language) \(key) preserves \(placeholder) placeholders")
            }
        }
    }
    for language in Array(BoardL10n.dictionaries.keys).sorted() + ["unknown-language"] {
        let localized = WidgetGuide(defaults: defaults, presentsPopover: false, lang: language)
        localized.start(anchor: { _ in anchor }, onFinish: {})
        for page in WidgetGuide.pages {
            check(fields(localized.pageViewForTests!).contains(BoardL10n.text("guide.\(page.key).title", lang: language)),
                  "\(language) renders translated \(page.key) page with English fallback")
            localized.next()
        }
    }
    defaults.removeObject(forKey: WidgetGuide.seenKey)
    check(guide.shouldShowAutomatically, "first launch offers the tour")
    guide.start(anchor: { visited.append($0); return anchor }, onFinish: { finished += 1 })
    check(guide.isActive && guide.step == 0, "tour starts on the bee")
    guide.back()
    check(visited == [0], "back stays within the first page")
    guide.next(); guide.back()
    check(visited == [0, 1, 0], "next and back select the actual control anchors")
    for _ in 1..<WidgetGuide.pages.count { guide.next() }
    check(guide.step == 4 && guide.isActive, "all five pages can be reached without recording")
    check(guide.pageSizeForTests.width == 344 && guide.pageSizeForTests.height >= 150,
          "guide text and actions have a fitted readable size")
    guide.next(); guide.finish()
    check(!guide.isActive && finished == 1, "completion runs once")
    check(!WidgetGuide(defaults: defaults, presentsPopover: false).shouldShowAutomatically,
          "completed guide does not reopen on launch")
    guide.start(anchor: { _ in anchor }, onFinish: { finished += 1 })
    check(guide.isActive && guide.step == 0, "manual replay starts from the beginning")
    guide.finish()
    check(finished == 2 && !guide.shouldShowAutomatically, "skip dismisses and remembers the tour")
    guide.start(anchor: { _ in nil }, onFinish: { finished += 1 })
    check(!guide.isActive && finished == 3, "missing anchor cannot leave an invisible active tour")
    let window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 64, height: 64), styleMask: .borderless, backing: .buffered, defer: false)
    let bee = TaskBadgeMarkView(frame: NSRect(x: 12, y: 12, width: 40, height: 40))
    bee.setRecordingAction(recording: false)
    var realStarts = 0
    bee.onClick = { realStarts += 1 }
    window.contentView!.addSubview(bee)
    let probe = GuideActionProbe()
    let realButton = NSButton(title: "Create task", target: probe, action: #selector(GuideActionProbe.invoke))
    let editor = NSTextField(string: "keep this note")
    window.contentView!.addSubview(realButton); window.contentView!.addSubview(editor)
    window.makeFirstResponder(editor)
    guide.start(anchor: { _ in bee }, onFinish: {})
    check(!realButton.isEnabled && !editor.isEnabled, "tutorial disables real task actions and note editing")
    _ = realButton.accessibilityPerformPress()
    check(probe.calls == 0, "accessibility activation cannot create a real task in the guide")
    let shield = window.contentView!.subviews.compactMap { $0 as? WidgetGuideShield }.first!
    check(window.firstResponder === shield, "tutorial takes focus away from the real note editor")
    let key = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                              windowNumber: window.windowNumber, context: nil, characters: "x",
                              charactersIgnoringModifiers: "x", isARepeat: false, keyCode: 7)!
    shield.keyDown(with: key)
    check(editor.stringValue == "keep this note" && probe.calls == 0, "tutorial keyboard input does not edit or submit")
    _ = bee.accessibilityPerformPress()
    check(confirmation.hasPending && realStarts == 0, "tutorial bee offers a simulated confirmation")
    confirmation.confirmStart()
    check(guide.isActive && guide.isDemonstrating && realStarts == 0,
          "confirmed tutorial click simulates recording and keeps the tour open")
    _ = bee.accessibilityPerformPress()
    check(!guide.isDemonstrating && realStarts == 0, "tutorial stop only ends the simulation")
    _ = bee.accessibilityPerformPress(); confirmation.confirmStart()
    guide.finish()
    check(!guide.isActive && !guide.isDemonstrating && !confirmation.hasPending && bee.tutorialAction == nil,
          "skip removes simulation and restores normal controls")
    check(realButton.isEnabled && editor.isEnabled, "skip restores the original enabled controls")
    _ = bee.accessibilityPerformPress()
    check(realStarts == 0 && confirmation.hasPending, "outside the guide a bee click still needs confirmation")
    confirmation.confirmStart()
    check(realStarts == 1, "normal recording action runs only after confirmation")
    check(NSApplication.shared.windows.allSatisfy { !$0.isVisible }, "checks did not show windows")
    print("GUIDE PASS \(checks) checks")
}
