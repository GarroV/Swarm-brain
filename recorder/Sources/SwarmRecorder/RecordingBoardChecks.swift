import AppKit
import RecorderKit

/// Real AppKit views with fixture data only; never starts capture or contacts a server.
@MainActor func runRecordingBoardChecks() {
    guard Bundle.main.bundleIdentifier == "io.dodobrands.bumblebee.notebook-preview" else {
        print("NOTEBOOK FAIL requires the isolated notebook-preview bundle"); exit(1)
    }
    UserDefaults.standard.set(["ru"], forKey: "AppleLanguages")
    NSApplication.shared.setActivationPolicy(.prohibited)
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("notebook-preview-\(UUID().uuidString)")
    try! FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let notebookURL = directory.appendingPathComponent("notepad.json")
    let seed = [NoteBlock.thesis("Подготовить вопросы к следующей встрече", done: false)]
    try! NoteBlocks.encode(seed).write(to: notebookURL)
    UserDefaults.standard.set(800, forKey: BoardPanel.widthKey)
    let widget = RecorderWidget()
    widget.ensurePanel()
    let host = widget.surfaceHost!
    host.presentsWindow = false; host.animationsEnabled = false
    let hub = BoardHub.preview(widget: widget, directory: directory)
    let notes = LiveNotesPanel.preview(presentsWindow: false, onCollapse: {})
    bindRecorderSurfaces(widget: widget, board: hub, notes: notes, openNotes: { notes.expand() })
    hub.open()
    let panel = hub.panelForTests!
    let window = panel.interactionWindow
    let now = ISO8601DateFormatter().date(from: "2026-12-19T10:00:00Z")!
    var state = BoardViewState(lang: "ru", config: .defaults, loaded: true,
        tasks: [BoardTask(id: "fixture-1", title: "Согласовать план работы на январь"),
                BoardTask(id: "fixture-2", title: "Проверить итоги встречи с командой")],
        tasksTotal: 2, struck: [], meetings: [BoardMeeting(id: "fixture-meeting", title: "Планы команды",
            startsAt: "2026-12-19T10:00:00Z", endsAt: "2026-12-19T11:00:00Z")],
        meetingsReason: nil, showMeetings: true, offline: false, message: nil,
        voice: .idle, toast: nil, form: nil, hotKeyHint: false, today: "2026-12-19", now: now)
    var checks = 0
    func check(_ value: @autoclosure () -> Bool, _ label: String) {
        guard value() else { print("NOTEBOOK FAIL \(label)"); exit(1) }
        checks += 1
        print("NOTEBOOK OK \(label)")
    }
    func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
    func recordingColumn() -> NSView? {
        descendants(panel.surfaceContent).first { $0.accessibilityIdentifier() == "recording.notes.column" }
    }
    func capture(_ name: String) {
        panel.surfaceContent.layoutSubtreeIfNeeded()
        let view = window.contentView!
        view.layoutSubtreeIfNeeded()
        check(view.bounds.width >= 680 && view.bounds.height <= NSScreen.main!.visibleFrame.height,
              "bounded window for \(name)")
        let image = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
        view.cacheDisplay(in: view.bounds, to: image)
        let path = directory.appendingPathComponent("\(name).png")
        try! image.representation(using: .png, properties: [:])!.write(to: path)
        if let index = CommandLine.arguments.firstIndex(of: "--images"), index + 1 < CommandLine.arguments.count {
            let output = URL(fileURLWithPath: CommandLine.arguments[index + 1], isDirectory: true)
            try! FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            let destination = output.appendingPathComponent(path.lastPathComponent)
            try? FileManager.default.removeItem(at: destination)
            try! FileManager.default.copyItem(at: path, to: destination)
            print("NOTEBOOK IMAGE \(destination.path)")
        }
    }
    for (appearance, name) in [(NSAppearance.Name.aqua, "light"), (.darkAqua, "dark")] {
        window.appearance = NSAppearance(named: appearance)
        panel.render(state)
        check(recordingColumn() == nil, "meetings shown before recording, \(name)")
        capture("idle-\(name)")
        hub.setRecordingActive(true)
        widget.showRecording(startedAt: Date())
        notes.expand()
        panel.render(state)
        notes.addNoteForTests("Обсудили сроки запуска. Подготовить обновлённый план к пятнице.")
        check(host.page == .board && notes.noticeHostForTests.window === window,
              "recording and notebook share the board, \(name)")
        check(panel.notepad.view.window === window && recordingColumn() != nil,
              "notebook stays beside meeting notes, \(name)")
        let column = recordingColumn()!
        check(!column.hasAmbiguousLayout, "recording column has unambiguous layout, \(name)")
        let fields = descendants(column).compactMap { $0 as? NSTextField }.filter { $0.isEditable }
        check(fields.count >= 2, "meeting title and note input remain editable, \(name)")
        check(window.firstResponder is NSTextView, "recording editor receives keyboard focus, \(name)")
        check(fields.allSatisfy { column.bounds.contains(column.convert($0.bounds, from: $0)) },
              "both input fields fit the recording column, \(name)")
        capture("recording-\(name)")
        RecorderNotices.shared.post(id: "notebook-fixture", title: "Проверка звука",
            body: "Выберите нужный источник звука перед продолжением встречи.", lifetime: nil)
        check(RecorderNotices.shared.shownTitles.contains("Проверка звука") && host.page == .board,
              "notices remain inside the expanded board, \(name)")
        capture("notice-\(name)")
        RecorderNotices.shared.dismiss(id: "notebook-fixture")
        UserDefaults.standard.set(680, forKey: BoardPanel.widthKey)
        panel.render(state)
        capture("narrow-recording-\(name)")
        check(fields.allSatisfy { column.bounds.contains(column.convert($0.bounds, from: $0)) },
              "inputs fit the minimum board width, \(name)")
        UserDefaults.standard.set(800, forKey: BoardPanel.widthKey)
        // The saved preference hides meetings, never the active recording editor.
        state.showMeetings = false; panel.render(state)
        check(recordingColumn()?.window === window, "notes survive hidden meetings preference, \(name)")
        hub.closeForNotes(); notes.expand(); panel.render(state)
        check(panel.notepad.view.window === window && recordingColumn()?.window === window,
              "fold and reopen preserve both editors, \(name)")
        notes.hide(); hub.setRecordingActive(false)
        state.showMeetings = true; panel.render(state)
        check(recordingColumn() == nil && panel.notepad.view.window === window,
              "stop restores meetings and retains notebook, \(name)")
        panel.notepad.flush()
        let saved = try! NoteBlocks.decode(Data(contentsOf: notebookURL))
        check(saved == seed, "recording notes never change the ordinary notebook file, \(name)")
    }
    check(notes.noteBufferCountForTests == 2, "fold, theme and stop presentation preserve note buffer")
    check(NSApplication.shared.windows.allSatisfy { !$0.isVisible }, "no visible windows or recorder interruption")
    print("NOTEBOOK PASS \(checks) checks")
    exit(0)
}
