import AppKit
import RecorderKit

/// Render the real board in a private bundle, without displaying any windows.
func runBoardLayoutChecks() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    guard Bundle.main.bundleIdentifier == "io.dodobrands.swarmrecorder.layout-preview47" else {
        print("BOARD FAIL use the isolated layout-preview47 bundle"); exit(1)
    }
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    UserDefaults.standard.set(380, forKey: "BoardPanelWidth")
    let now = ISO8601DateFormatter().date(from: "2026-12-01T10:00:00Z")!
    let titles = ["Проверить систему уведомлений и подготовить предложения по улучшению",
                  "Подготовить материалы для ежемесячного обсуждения результатов",
                  "Согласовать шаблоны писем и сроки отправки уведомлений",
                  "Обновить справочник объектов и проверить привязку к странам",
                  "Проверить рабочие процессы и назначить ответственных за исправления",
                  "Обсудить с проектировщиками изменения производственного процесса",
                  "Подготовить шаблоны документов для проведения мастер-классов",
                  "Согласовать условия аренды и дополнительные расходы",
                  "Проверить расчёты компенсаций и подготовить итоговый документ"]
    let meetings = (0..<8).map { i in
        BoardMeeting(id: "meeting-\(i)", title: ["Планы на декабрь", "Обсуждение результатов",
            "Маркетинг и развитие", "Рабочая встреча команды", "Вопросы качества",
            "Обновление базы знаний", "Задачи на неделю", "Обсуждение новых предложений"][i],
            startsAt: "2026-12-01T\(String(format: "%02d", i + 8)):00:00Z",
            endsAt: "2026-12-01T\(String(format: "%02d", i + 9)):00:00Z")
    }
    var config = BoardConfig.defaults
    config.notesHeight = 180
    let panel = BoardPanel(lang: "ru", config: config, notepadURL: folder.appendingPathComponent("notes.json"))
    var state = BoardViewState(lang: "ru", config: config, loaded: true,
        tasks: titles.enumerated().map { BoardTask(id: "task-\($0.offset)", title: $0.element) },
        tasksTotal: 9, struck: [], meetings: meetings, meetingsReason: nil, showMeetings: true,
        offline: false, message: nil, voice: .idle, toast: nil, form: nil, hotKeyHint: false,
        today: "2026-12-01", now: now)
    var checks = 0
    func check(_ value: @autoclosure () -> Bool, _ label: String) {
        guard value() else { print("BOARD FAIL \(label), frame=\(panel.window.frame)"); exit(1) }
        checks += 1
    }
    func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
    func capture(_ name: String) {
        let view = panel.window.contentView!
        view.layoutSubtreeIfNeeded()
        let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
        view.cacheDisplay(in: view.bounds, to: bitmap)
        let path = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Downloads/bumblebee-47-panel-\(name).png")
        try! bitmap.representation(using: .png, properties: [:])!.write(to: path)
        print("BOARD IMAGE \(path.lastPathComponent)")
    }
    for (theme, name) in [(NSAppearance.Name.darkAqua, "dark"), (.aqua, "light")] {
        panel.window.appearance = NSAppearance(named: theme)
        panel.render(state)
        panel.window.contentView!.layoutSubtreeIfNeeded()
        check(panel.window.frame.width >= 680, "legacy width repaired")
        check(panel.window.frame.height <= 700, "height bounded")
        let rows = views(panel.window.contentView!).filter { $0.accessibilityIdentifier() == "board.task.row" }
        check(rows.count == 9 && rows.allSatisfy { $0.frame.height <= 48.5 }, "long titles stay in bounded rows")
        check(panel.viewport.currentHeight > 100, "body has a usable viewport")
        check(!panel.window.isVisible, "board stayed hidden")
        capture(name)
    }
    state.tasks = (0..<30).map { BoardTask(id: "long-\($0)", title: titles[$0 % titles.count]) }
    state.tasksTotal = 30
    state.config.taskRows = 30
    panel.render(state)
    panel.window.contentView!.layoutSubtreeIfNeeded()
    check(panel.window.frame.height <= 700, "long list cannot grow the window")
    check(panel.viewport.documentView!.frame.height > panel.viewport.contentView.bounds.height, "long list scrolls")
    panel.viewport.contentView.scroll(to: NSPoint(x: 0, y: panel.viewport.documentView!.frame.height - panel.viewport.contentView.bounds.height))
    state.form = FormUI(markets: [], busy: false, error: nil)
    panel.render(state)
    panel.focusFormTitle()
    let editor = panel.window.firstResponder as? NSTextView
    let field = editor?.delegate as? NSTextField ?? panel.window.firstResponder as? NSTextField
    check(field != nil, "manual task field receives local focus")
    if let field {
        check(panel.viewport.documentVisibleRect.contains(field.convert(field.bounds, to: panel.viewport.documentView)), "manual task form scrolls into view")
    }
    state.form = nil
    state.showMeetings = false
    panel.render(state)
    check(panel.window.frame.height <= 700, "tasks-only layout stays bounded")
    check(app.windows.allSatisfy { !$0.isVisible }, "no test windows shown")
    check(NSWorkspace.shared.frontmostApplication?.processIdentifier == foreground, "foreground unchanged")
    UserDefaults.standard.removePersistentDomain(forName: Bundle.main.bundleIdentifier!)
    try? FileManager.default.removeItem(at: folder)
    print("BOARD PASS \(checks) checks; no windows shown")
    exit(0)
}
