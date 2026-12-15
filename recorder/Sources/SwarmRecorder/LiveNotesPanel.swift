import AppKit
import RecorderKit

/// Единое окно рекордера «Рой · заметки» (Granola-режим, Фаза 3).
/// Один морф-объект: компактная пилюля-шапка (контролы) ⇄ развёрнутый блокнот (шапка + пометки).
/// Шапка: шмель-стоп · REC+таймер · полоски уровня; стрелка сворачивания снизу слева.
/// На старте записи открыт развёрнутым; стрелка возвращает пилюлю. meetingId появляется на
/// стопе (claim) → пометки копятся в буфер, на стопе flush() меняет токен на web-JWT и POST'ит.
@MainActor
final class LiveNotesPanel: NSObject, NSTextFieldDelegate, NSWindowDelegate {
    static let shared = LiveNotesPanel()
    private override init() { super.init() }

    weak var surfaceHost: RecorderSurfaceHost?
    private var surfaceContent: NSView?
    private var recordBee: TaskBadgeMarkView?
    private var headerRow: NSStackView?
    private var panel: NSPanel?
    private var notesSection: NSView?          // сворачиваемая часть (divider+sub+notes+input+footer)
    private var notesStack: NSStackView?
    private let noticeHost = NSStackView()
    let navigation = RecordingNavigation(selected: .notes)
    var onOpenBoard: (() -> Void)?
    var onDidHide: (() -> Void)?
    var onWillShow: (() -> Void)?
    var anchor: (() -> CGRect?)?
    var onMoveAnchor: ((CGSize) -> Void)?
    private var input: NSTextField?
    private var titleField: NSTextField?       // редактируемое название встречи (в шапке, всегда видно)
    private var editedTitle: String?           // переопределение названия пользователем (nil → берём дефолт claim)
    private var fieldBox: NSView?
    private var timerLabel: NSTextField?
    private var micTrack: NSView?, sysTrack: NSView?
    private let micFill = CALayer(), sysFill = CALayer()
    // Блок «С прошлого раза» (issue #226): две НЕЗАВИСИМЫЕ секции — тезисы последней встречи
    // с этой стороной и задачи самой стороны. Живёт ВНУТРИ прокрутки над пометками — тогда
    // раскрытие полного текста получает прокрутку бесплатно, а поле ввода остаётся внизу
    // окна («съезд на поле»).
    private var contextStack: NSStackView?
    /// Запомненный конфиг: из него берётся адрес веба для ссылки на задачу.
    private var cfg: SwarmConfig?
    private var context: MeetingContext?
    private var tezisyExpanded = false
    private var tasksExpanded = false
    private var timer: Timer?, levelTimer: Timer?
    private var micLevel: (() -> Float)?, sysLevel: (() -> Float)?, onStop: (() -> Void)?
    private var onCollapse: (() -> Void)?      // клик по марке в блокноте → свернуть в пилюлю (виджет)

    private struct Buffered { let offset: Int; let text: String }
    private var buffer: [Buffered] = []
    private var startedAt: Date?
    private var persistsNotes = true
    private var presentsWindow = true
    private var expanded = false

    private static let panelWidth: CGFloat = 312
    private static let margin: CGFloat = 16
    private static let amber = RoyArt.amber
    private static let amberHi = NSColor(srgbRed: 0.96, green: 0.77, blue: 0.42, alpha: 1)
    private static let amberSoft = RoyArt.amber.withAlphaComponent(0.16)
    private static let ink = NSColor(srgbRed: 0.93, green: 0.90, blue: 0.83, alpha: 1)
    private static let mute = NSColor(srgbRed: 0.55, green: 0.51, blue: 0.43, alpha: 1)
    private static let line = NSColor(srgbRed: 0.91, green: 0.78, blue: 0.55, alpha: 0.13)
    private static let rec = NSColor(srgbRed: 1, green: 0.42, blue: 0.37, alpha: 1)

    /// Старт записи: сбрасываем буфер/таймстампы, показываем блокнот.
    func show(config: SwarmConfig, initialTitle: String?, micLevel: @escaping () -> Float, systemLevel: @escaping () -> Float, onStop: @escaping () -> Void, onCollapse: @escaping () -> Void) {
        cfg = config
        self.micLevel = micLevel; self.sysLevel = systemLevel; self.onStop = onStop; self.onCollapse = onCollapse
        buffer.removeAll()
        // Контекст прошлой встречи обязан уйти вместе с прошлой записью: иначе на следующем
        // созвоне человек увидел бы блок предыдущего (и решил бы, что это про эту встречу).
        setContext(nil)
        // Буфер прошлой записи без встречи (краш до стопа) не стираем молча — откладываем (#613).
        parkOrphanNotes()
        // Не ушедшее в прошлый раз — досылаем в фоне, пока идёт новая запись (#613).
        Task { await drainOutbox(config: config) }
        editedTitle = nil
        startedAt = Date()
        ensurePanel()
        setSystemAudioWarning(false)   // новая запись — сбросить метку «собеседник не пишется»
        // В поле — ТОЛЬКО реальное название (календарь/комната). Пусто — значит пусто: заголовок
        // поставит сервер («участник — дата», #184), у него есть настоящее имя человека из базы.
        // Раньше поле заполнялось «Встреча <NSFullUserName()> · <дата>», и эта строка уходила в
        // claim как titleOverride — то есть серверный дефолт не мог сработать НИКОГДА, а имя
        // бралось из учётки macOS («admin», «MacBook Pro»), см. #189.
        titleField?.stringValue = (initialTitle ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        clearNotes()
        showExpanded()
    }

    /// Развернуть блокнот заново (из пилюли) — БЕЗ сброса буфера/таймстампов.
    func expand() { ensurePanel(); showExpanded() }

    private func showExpanded() {
        navigation.select(.notes)
        onWillShow?()
        RecorderNotices.shared.embed(in: noticeHost, width: Self.panelWidth - 30)
        notesSection?.isHidden = false
        let source = anchor?()
        let screen = source.flatMap { rect in NSScreen.screens.first { $0.frame.contains(CGPoint(x: rect.midX, y: rect.midY)) } } ?? NSScreen.main
        guard let panel, let screen else { return }
        let vf = screen.visibleFrame
        let h = min(vf.height - Self.margin * 2, 440)
        let frame = NSRect(x: (source?.maxX ?? (vf.maxX - Self.margin)) - Self.panelWidth,
                           y: (source?.maxY ?? (vf.maxY - Self.margin)) - h, width: Self.panelWidth, height: h)
        panel.setFrame(PillDrag.movedAnchor(frame, by: .zero, in: vf), display: true)
        startTimers()
        expanded = true
        if let host = surfaceHost, let content = surfaceContent {
            panel.contentView = nil
            host.showRecordingContent(content, bee: recordBee, header: headerRow,
                size: NSSize(width: Self.panelWidth, height: h), makeKey: presentsWindow, delegate: self, focus: input,
                collapse: { [weak self] in self?.collapse() })
            return
        }
        guard presentsWindow else { return }
        // При уходе в другое окно блокнот сворачивается, оставляя видимый индикатор записи.
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(input)
    }

    /// Текущее переопределение названия (читается на стопе при claim). Синхронизируется со
    /// значением поля на момент вызова — даже если пользователь не нажал Enter/не ушёл с поля.
    func currentTitleOverride() -> String? {
        let t = titleField?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !t.isEmpty { editedTitle = t }
        return editedTitle
    }

    /// Название после выбора встречи в карточке (#1278): запись шла без привязки, поле было пустым.
    /// Если человек уже вписал своё — не затираем.
    func setChosenTitle(_ title: String?) {
        guard editedTitle == nil, (titleField?.stringValue ?? "").trimmingCharacters(in: .whitespaces).isEmpty else { return }
        titleField?.stringValue = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func hide() {
        expanded = false
        stopTimers()
        if surfaceHost?.page == .notes { surfaceHost?.collapse() } else { panel?.orderOut(nil) }
        RecorderNotices.shared.embed(in: nil)
        onDidHide?()
    }

    // Свернуть блокнот стрелкой или при уходе в другую программу.
    func collapse() {
        guard expanded else { return }
        expanded = false
        stopTimers()
        if surfaceHost?.page == .notes { surfaceHost?.collapse() } else { panel?.orderOut(nil) }
        onCollapse?()
    }
    @objc private func collapseToPill() { collapse() }

    func windowDidResignKey(_ notification: Notification) { if surfaceHost?.isAnimating != true { collapse() } }

    // MARK: - сборка

    private func ensurePanel() {
        if panel != nil { return }
        let frame = NSRect(x: 0, y: 0, width: Self.panelWidth, height: 540)
        let p = NSPanel(contentRect: frame, styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
                        backing: .buffered, defer: false)
        p.titleVisibility = .hidden
        p.appearance = NSAppearance(named: .darkAqua)
        p.titlebarAppearsTransparent = true
        p.isMovableByWindowBackground = true
        // Обычный уровень (НЕ .floating): блокнот ведёт себя как нормальное окно — кликнул другую
        // программу → ушёл на задний план; кликнул по блокноту → снова вперёд. Маленькая пилюля
        // (RecorderWidget) остаётся .floating как индикатор записи.
        p.level = .normal
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.delegate = self
        p.isOpaque = false
        p.backgroundColor = .clear
        p.minSize = NSSize(width: 80, height: 80)   // titled-окно иначе не даёт ужать до узкой пилюли
        [.closeButton, .miniaturizeButton, .zoomButton].forEach { p.standardWindowButton($0)?.isHidden = true }

        // Сплошной тёмный фон (НЕ вибрэнси): сквозь блюр лез пёстрый созвон/стол. Так — чисто,
        // без просветов и без белых углов (скругление слоя + masksToBounds на непрозрачном фоне).
        let vfx = NSView(frame: frame)
        vfx.wantsLayer = true
        vfx.layer?.backgroundColor = NSColor(srgbRed: 0.075, green: 0.062, blue: 0.04, alpha: 0.98).cgColor
        vfx.layer?.cornerRadius = 16
        vfx.layer?.masksToBounds = true
        vfx.layer?.borderWidth = 1
        vfx.layer?.borderColor = RoyArt.amber.withAlphaComponent(0.20).cgColor

        // ── шапка (всегда видна) ──
        let mark = PillToggleButton(target: self, action: #selector(collapseToPill))
        mark.onDrag = { [weak self] in self?.onMoveAnchor?($0) }

        let dot = NSView(); dot.wantsLayer = true
        dot.layer?.backgroundColor = Self.rec.cgColor; dot.layer?.cornerRadius = 4
        dot.layer?.shadowColor = Self.rec.cgColor; dot.layer?.shadowRadius = 4; dot.layer?.shadowOpacity = 0.8; dot.layer?.shadowOffset = .zero
        dot.translatesAutoresizingMaskIntoConstraints = false
        dot.widthAnchor.constraint(equalToConstant: 8).isActive = true
        dot.heightAnchor.constraint(equalToConstant: 8).isActive = true
        let pulse = CABasicAnimation(keyPath: "opacity"); pulse.fromValue = 1; pulse.toValue = 0.25
        pulse.duration = 0.85; pulse.autoreverses = true; pulse.repeatCount = .infinity
        dot.layer?.add(pulse, forKey: "pulse")
        let timerLbl = NSTextField(labelWithString: "00:00")
        timerLbl.font = .monospacedSystemFont(ofSize: 12, weight: .semibold); timerLbl.textColor = Self.ink
        timerLbl.setContentHuggingPriority(.required, for: .horizontal)
        timerLabel = timerLbl
        let recGroup = NSStackView(views: [dot, timerLbl]); recGroup.spacing = 6; recGroup.alignment = .centerY
        recGroup.setContentHuggingPriority(.required, for: .horizontal)

        micTrack = levelTrack(micFill, color: Self.amber)
        sysTrack = levelTrack(sysFill, color: Self.amberHi)
        let levels = NSStackView(views: [micTrack!, sysTrack!]); levels.orientation = .vertical
        levels.spacing = 3; levels.alignment = .leading; levels.distribution = .fillEqually
        levels.setContentHuggingPriority(.defaultLow, for: .horizontal)

        let bee = TaskBadgeMarkView.recordingButton(recording: true) { [weak self] in self?.stopTapped() }
        bee.onDrag = { [weak self] in self?.onMoveAnchor?($0) }

        recordBee = bee
        let header = NSStackView(views: [recGroup, levels, bee]); headerRow = header
        header.orientation = .horizontal; header.alignment = .centerY; header.spacing = 9
        header.translatesAutoresizingMaskIntoConstraints = false

        // ── строка названия встречи (всегда видна, в т.ч. свёрнутой; правка на ходу → в claim) ──
        let tag = iconView("tag", size: 11, color: Self.amber)
        let titleFld = NSTextField()
        // Плейсхолдер честно говорит, что будет, если не вписать: пустое поле не значит
        // «встреча уйдёт безымянной» — сервер назовёт её по имени и дате.
        titleFld.placeholderString = recorderText("recording.title.placeholder")
        titleFld.font = .systemFont(ofSize: 13, weight: .medium); titleFld.textColor = Self.ink
        titleFld.isBordered = false; titleFld.drawsBackground = false; titleFld.focusRingType = .none
        titleFld.lineBreakMode = .byTruncatingTail; titleFld.cell?.isScrollable = true
        titleFld.usesSingleLineMode = true
        titleFld.delegate = self; titleFld.target = self; titleFld.action = #selector(commitTitle)
        titleFld.setContentHuggingPriority(.defaultLow, for: .horizontal)
        titleFld.toolTip = recorderText("recording.title.tip")
        titleField = titleFld
        let titleRow = NSStackView(views: [tag, titleFld])
        titleRow.orientation = .horizontal; titleRow.alignment = .centerY; titleRow.spacing = 7
        titleRow.translatesAutoresizingMaskIntoConstraints = false

        // ── сворачиваемая часть ──
        let divider = NSBox(); divider.boxType = .separator; divider.translatesAutoresizingMaskIntoConstraints = false
        let sub = NSTextField(wrappingLabelWithString: recorderText("recording.notes.hint"))
        sub.font = .monospacedSystemFont(ofSize: 10.5, weight: .regular); sub.textColor = Self.mute

        let stack = NSStackView(); stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 13
        stack.translatesAutoresizingMaskIntoConstraints = false
        notesStack = stack
        let ctx = NSStackView(); ctx.orientation = .vertical; ctx.alignment = .leading; ctx.spacing = 7
        ctx.translatesAutoresizingMaskIntoConstraints = false
        ctx.isHidden = true            // до ответа сервера блока нет вовсе, а не пустая рамка
        contextStack = ctx
        noticeHost.orientation = .vertical; noticeHost.alignment = .leading; noticeHost.spacing = 8
        noticeHost.translatesAutoresizingMaskIntoConstraints = false
        noticeHost.isHidden = true
        let inner = NSStackView(views: [noticeHost, ctx, stack])
        inner.orientation = .vertical; inner.alignment = .leading; inner.spacing = 13
        inner.translatesAutoresizingMaskIntoConstraints = false

        let doc = FlippedView(); doc.translatesAutoresizingMaskIntoConstraints = false
        doc.addSubview(inner)
        let scroll = NSScrollView(); scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.hasVerticalScroller = true; scroll.drawsBackground = false; scroll.documentView = doc
        NSLayoutConstraint.activate([
            doc.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            doc.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            doc.trailingAnchor.constraint(equalTo: scroll.contentView.trailingAnchor),
            doc.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            inner.topAnchor.constraint(equalTo: doc.topAnchor),
            inner.leadingAnchor.constraint(equalTo: doc.leadingAnchor),
            inner.trailingAnchor.constraint(equalTo: doc.trailingAnchor),
            inner.bottomAnchor.constraint(equalTo: doc.bottomAnchor)
        ])

        let pen = iconView("pencil", size: 15, color: Self.amber)
        let field = NSTextField(); field.placeholderString = recorderText("recording.notes.placeholder")
        field.font = .systemFont(ofSize: 13); field.textColor = Self.ink
        field.isBordered = false; field.drawsBackground = false; field.focusRingType = .none
        field.delegate = self; field.target = self; field.action = #selector(addFromField)
        input = field
        let addBtn = NSButton(title: "+", target: self, action: #selector(addFromField))
        addBtn.bezelStyle = .circular; addBtn.keyEquivalent = "\r"; addBtn.setContentHuggingPriority(.required, for: .horizontal)
        let fieldRow = NSStackView(views: [pen, field, addBtn]); fieldRow.alignment = .centerY; fieldRow.spacing = 9
        fieldRow.translatesAutoresizingMaskIntoConstraints = false
        let box = NSView(); box.wantsLayer = true
        box.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.30).cgColor
        box.layer?.cornerRadius = 11; box.layer?.borderWidth = 1; box.layer?.borderColor = Self.line.cgColor
        box.addSubview(fieldRow)
        NSLayoutConstraint.activate([
            fieldRow.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 12),
            fieldRow.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -10),
            fieldRow.topAnchor.constraint(equalTo: box.topAnchor, constant: 9),
            fieldRow.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -9)
        ])
        fieldBox = box

        let sync = iconView("arrow.triangle.2.circlepath", size: 12, color: Self.mute)
        let footLbl = NSTextField(wrappingLabelWithString: recorderText("recording.notes.footer"))
        footLbl.font = .monospacedSystemFont(ofSize: 10, weight: .regular); footLbl.textColor = Self.mute
        let foot = NSStackView(views: [sync, footLbl]); foot.spacing = 7; foot.alignment = .centerY

        // Название встречи — в раскрываемой части (видно только в блокноте). Свёрнутая пилюля = только контролы.
        let section = NSStackView(views: [titleRow, divider, sub, scroll, box, foot])
        section.orientation = .vertical; section.alignment = .leading; section.spacing = 10
        section.translatesAutoresizingMaskIntoConstraints = false
        section.setHuggingPriority(.defaultLow, for: .vertical)
        notesSection = section

        navigation.onSelect = { [weak self] page in if page == .board { self?.onOpenBoard?() } }
        let outer = NSStackView(views: [header, navigation, section, mark])
        outer.orientation = .vertical; outer.alignment = .leading; outer.spacing = 8
        outer.edgeInsets = NSEdgeInsets(top: 8, left: 0, bottom: 0, right: 0)
        outer.translatesAutoresizingMaskIntoConstraints = false
        vfx.addSubview(outer)
        let fw: [NSView] = [header, titleRow, divider, sub, scroll, box, foot, section]
        NSLayoutConstraint.activate([
            outer.leadingAnchor.constraint(equalTo: vfx.leadingAnchor),
            outer.trailingAnchor.constraint(equalTo: vfx.trailingAnchor),
            outer.topAnchor.constraint(equalTo: vfx.topAnchor),
            outer.bottomAnchor.constraint(equalTo: vfx.bottomAnchor)
        ] + fw.map { $0.widthAnchor.constraint(equalTo: outer.widthAnchor, constant: -16) }
          + [header, navigation, section].map { $0.leadingAnchor.constraint(equalTo: vfx.leadingAnchor, constant: 8) })
        scroll.setContentHuggingPriority(.defaultLow, for: .vertical)

        surfaceContent = vfx
        p.contentView = vfx
        panel = p
    }

    /// UI fixture without recording, configuration, note persistence or network access.
    static func preview(presentsWindow: Bool = true, onStop: @escaping () -> Void = {}, onCollapse: @escaping () -> Void) -> LiveNotesPanel {
        let preview = LiveNotesPanel()
        preview.persistsNotes = false
        preview.presentsWindow = presentsWindow
        preview.startedAt = Date()
        preview.onCollapse = onCollapse
        preview.onStop = onStop
        return preview
    }

    func updateConfiguration(_ config: SwarmConfig) { cfg = config }
    var noticeHostForTests: NSStackView { noticeHost }
    var isExpandedForTests: Bool { expanded }
    func addNoteForTests(_ text: String) { input?.stringValue = text; addFromField() }

    private func levelTrack(_ fill: CALayer, color: NSColor) -> NSView {
        let t = NSView(); t.wantsLayer = true
        t.layer?.backgroundColor = NSColor(white: 1, alpha: 0.08).cgColor
        t.layer?.cornerRadius = 1.5
        t.translatesAutoresizingMaskIntoConstraints = false
        t.heightAnchor.constraint(equalToConstant: 3).isActive = true
        fill.backgroundColor = color.cgColor; fill.cornerRadius = 1.5; fill.frame = .zero
        t.layer?.addSublayer(fill)
        return t
    }

    private func iconView(_ symbol: String, size: CGFloat, color: NSColor) -> NSImageView {
        let iv = NSImageView()
        iv.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        iv.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: size, weight: .regular)
        iv.contentTintColor = color; iv.setContentHuggingPriority(.required, for: .horizontal)
        return iv
    }

    // MARK: - таймеры

    private func startTimers() {
        stopTimers()
        let t = Timer.scheduledTimer(timeInterval: 1, target: self, selector: #selector(tickTimer), userInfo: nil, repeats: true)
        RunLoop.main.add(t, forMode: .common); timer = t; tickTimer()
        let lt = Timer.scheduledTimer(timeInterval: 0.2, target: self, selector: #selector(tickLevels), userInfo: nil, repeats: true)
        RunLoop.main.add(lt, forMode: .common); levelTimer = lt
    }
    private func stopTimers() { timer?.invalidate(); timer = nil; levelTimer?.invalidate(); levelTimer = nil }
    @objc private func tickTimer() { timerLabel?.stringValue = fmt(Int(max(0, Date().timeIntervalSince(startedAt ?? Date())))) }
    @objc private func tickLevels() {
        applyLevel(CGFloat(micLevel?() ?? 0), track: micTrack, fill: micFill)
        applyLevel(CGFloat(sysLevel?() ?? 0), track: sysTrack, fill: sysFill)
    }
    private func applyLevel(_ lvl: CGFloat, track: NSView?, fill: CALayer) {
        guard let t = track else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        fill.frame = CGRect(x: 0, y: 0, width: max(0, min(1, lvl)) * t.bounds.width, height: 3)
        CATransaction.commit()
    }

    /// Метка «собеседник не пишется»: системная полоса краснеет + подсказка. Снимается при возврате
    /// звука. Ставит AppDelegate по сигналу watchdog нулей (инцидент 2026-07-15).
    func setSystemAudioWarning(_ on: Bool) {
        sysFill.backgroundColor = (on ? Self.rec : Self.amberHi).cgColor
        sysTrack?.toolTip = on ? "Собеседник не пишется — проверь вывод звука (наушники?)" : nil
    }

    // ── Блок «С прошлого раза» ───────────────────────────────────────────────────
    /// Что реально отрисовано в блоке — для режима `--selftest-notes`. Скриншот показывает
    /// пиксели, а проверить нужно СОДЕРЖИМОЕ: собрались ли строки, те ли, и меняются ли они
    /// при раскрытии. Возвращает подписи строк сверху вниз.
    var contextRowsForTests: [String] {
        (contextStack?.views ?? []).map { v in
            if let b = v as? NSButton { return b.title }
            if let t = v as? NSTextField { return t.stringValue }
            return String(describing: type(of: v))
        }
    }
    /// Высота окна панели — ловит «блок разъехался и выдавил поле ввода за край».
    var panelHeightForTests: CGFloat { panel?.frame.height ?? 0 }
    /// Сколько пометок ЧЕЛОВЕКА в буфере. Режим самопроверки печатает это после setContext:
    /// так видно, что показ контекста не подмешал ни одной строки в то, что уйдёт к встрече.
    var noteBufferCountForTests: Int { buffer.count }
    /// Раскрыть секции из режима самопроверки (в жизни это делает клик человека).
    func expandForTests(tezisy: Bool, tasks: Bool) {
        tezisyExpanded = tezisy
        tasksExpanded = tasks
        renderContext()
    }

    /// Показать контекст созвона. Вызывается из AppDelegate после ответа `meeting-context`.
    /// `nil` или пустой контекст — блок просто не появляется: пустая рамка читается как сбой.
    ///
    /// ⚠️ БАРЬЕР, который нельзя ломать (требование владельца 03.09.2026: «убедись, что
    /// отображаемые тезисы и задачи не смешаются в транскрибцию встречи с теми тезисами,
    /// что пользователь сам пишет»): контекст живёт ТОЛЬКО во вью `contextStack` и никогда
    /// не попадает в `buffer` — он пополняется единственным местом, `addFromField()`, то
    /// есть нажатием человека, и ровно `buffer` уходит на сервер в `flush()`. Ни setContext,
    /// ни renderContext к буферу не обращаются; если однажды понадобится «добавить пункт из
    /// контекста в пометки», это должно быть ЯВНЫМ действием человека, а не побочным
    /// эффектом отрисовки.
    func setContext(_ ctx: MeetingContext?) {
        context = ctx
        tezisyExpanded = false
        tasksExpanded = false
        renderContext()
    }

    private func renderContext() {
        guard let box = contextStack else { return }
        box.setViews([], in: .top)
        guard let ctx = context, ctx.meeting != nil || !ctx.tasks.isEmpty else {
            box.isHidden = true
            return
        }
        box.isHidden = false

        var rows: [NSView] = [sectionLabel("С ПРОШЛОГО РАЗА")]

        if let prev = ctx.meeting {
            let date = humanDate(prev.date)
            let count = prev.total_bullets
            rows.append(disclosureRow(
                title: "Тезисы · \(date) · \(count) \(pluralPoints(count))",
                expanded: tezisyExpanded,
                action: #selector(toggleTezisy)))
            if tezisyExpanded {
                // Markdown в панели не рендерится, поэтому раскладываем его сами: «### Тема»
                // становится подзаголовком, «- пункт» — строкой списка. Показывать сырые
                // «###» и «- » человеку нельзя: он читает тезисы, а не разметку.
                rows.append(contentsOf: renderedTezisy(prev.full_text))
                if prev.truncated {
                    rows.append(hintLabel("показано начало — полностью в вебе"))
                }
            } else {
                for b in prev.bullets { rows.append(bulletLabel(b)) }
                if count > prev.bullets.count {
                    rows.append(hintLabel("ещё \(count - prev.bullets.count) — нажми, чтобы раскрыть"))
                }
            }
        }

        // Задачи — своя секция, НЕ связанная с тезисами выше: это задачи стороны созвона,
        // а не той записи, чьи тезисы показаны («задачи и тезисы никак и не должны
        // соприкасаться» — владелец 03.09.2026).
        if !ctx.tasks.isEmpty {
            let n = ctx.tasks.count
            rows.append(disclosureRow(
                title: "Задачи · \(n) \(pluralTasks(n))",
                expanded: tasksExpanded,
                action: #selector(toggleTasks)))
            let shown = tasksExpanded ? ctx.tasks : Array(ctx.tasks.prefix(2))
            for t in shown { rows.append(taskRow(t)) }
            if !tasksExpanded && n > shown.count {
                rows.append(hintLabel("ещё \(n - shown.count) — нажми, чтобы раскрыть"))
            }
        }

        box.setViews(rows, in: .top)
        NSLayoutConstraint.activate(rows.compactMap { r in
            r.widthAnchor.constraint(equalTo: box.widthAnchor)
        })
    }

    @objc private func toggleTezisy() { tezisyExpanded.toggle(); renderContext() }
    @objc private func toggleTasks() { tasksExpanded.toggle(); renderContext() }

    @objc private func openTask(_ sender: NSButton) {
        // Рекордер не редактор задач: клик уводит в веб по существующему deep-link.
        guard let id = sender.identifier?.rawValue, let c = cfg,
              let u = URL(string: "\(c.webBaseURL)/?task=\(id)") else { return }
        NSWorkspace.shared.open(u)
    }

    private func sectionLabel(_ text: String) -> NSTextField {
        let l = NSTextField(labelWithString: text)
        l.font = .monospacedSystemFont(ofSize: 9.5, weight: .semibold)
        l.textColor = Self.mute
        return l
    }

    private func disclosureRow(title: String, expanded: Bool, action: Selector) -> NSView {
        let b = NSButton(title: (expanded ? "▾  " : "▸  ") + title, target: self, action: action)
        b.isBordered = false; b.bezelStyle = .inline
        b.contentTintColor = Self.amber
        b.font = .systemFont(ofSize: 11.5, weight: .semibold)
        b.alignment = .left
        return b
    }

    private func bulletLabel(_ text: String) -> NSTextField {
        let l = NSTextField(wrappingLabelWithString: "· " + text)
        l.font = .systemFont(ofSize: 11.5); l.textColor = Self.ink
        l.isSelectable = false; l.drawsBackground = false
        return l
    }

    // Тезисы построчно: заголовок раздела → подзаголовок, пункт → строка с точкой,
    // остальное → обычный абзац. Пустые строки съедаются (в markdown они разделители).
    private func renderedTezisy(_ md: String) -> [NSView] {
        var out: [NSView] = []
        for raw in md.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { continue }
            if line.hasPrefix("#") {
                let heading = line.drop(while: { $0 == "#" }).trimmingCharacters(in: .whitespaces)
                if !heading.isEmpty { out.append(headingLabel(heading)) }
            } else if line.hasPrefix("- ") || line.hasPrefix("* ") {
                out.append(bulletLabel(String(line.dropFirst(2))))
            } else {
                out.append(bodyLabel(line))
            }
        }
        return out
    }

    private func headingLabel(_ text: String) -> NSTextField {
        let l = NSTextField(labelWithString: text)
        l.font = .systemFont(ofSize: 11.5, weight: .semibold)
        l.textColor = Self.amberHi
        return l
    }

    private func bodyLabel(_ text: String) -> NSTextField {
        let l = NSTextField(wrappingLabelWithString: text)
        l.font = .systemFont(ofSize: 11.5); l.textColor = Self.ink
        l.isSelectable = true; l.drawsBackground = false
        return l
    }

    private func hintLabel(_ text: String) -> NSTextField {
        let l = NSTextField(labelWithString: text)
        l.font = .monospacedSystemFont(ofSize: 9.5, weight: .regular); l.textColor = Self.mute
        return l
    }

    private func taskRow(_ t: MeetingContext.Task) -> NSView {
        // Срок подписан всегда: «без срока» — тоже факт, а пустое место читается как обрезка.
        let suffix = t.due_date.map { "  " + humanDate($0) } ?? "  без срока"
        let b = NSButton(title: "○  " + t.title + suffix, target: self, action: #selector(openTask(_:)))
        b.identifier = NSUserInterfaceItemIdentifier(t.id)
        b.isBordered = false; b.bezelStyle = .inline
        b.contentTintColor = Self.ink
        b.font = .systemFont(ofSize: 11.5)
        b.alignment = .left
        b.toolTip = "Открыть задачу в вебе"
        return b
    }

    private func humanDate(_ iso: String) -> String {
        let inF = DateFormatter(); inF.dateFormat = "yyyy-MM-dd"
        inF.locale = Locale(identifier: "en_US_POSIX")     // разбор ISO не зависит от локали машины
        guard let d = inF.date(from: String(iso.prefix(10))) else { return iso }
        let out = DateFormatter()
        // Локаль ЖЁСТКО русская, а не `.current`: остальной текст блока русский, и на машине
        // с английской системой получалось «Тезисы · 2 Sep · 12 пунктов» — смесь языков в
        // одной строке. Когда у рекордера появится i18n-слой (#205), локаль поедет оттуда.
        out.locale = Locale(identifier: "ru_RU")
        out.setLocalizedDateFormatFromTemplate("d MMM")
        return out.string(from: d)
    }

    private func pluralPoints(_ n: Int) -> String {
        let m10 = n % 10, m100 = n % 100
        if m10 == 1 && m100 != 11 { return "пункт" }
        if (2...4).contains(m10) && !(12...14).contains(m100) { return "пункта" }
        return "пунктов"
    }

    private func pluralTasks(_ n: Int) -> String {
        let m10 = n % 10, m100 = n % 100
        if m10 == 1 && m100 != 11 { return "задача" }
        if (2...4).contains(m10) && !(12...14).contains(m100) { return "задачи" }
        return "задач"
    }

    private func clearNotes() {
        notesStack?.arrangedSubviews.forEach { $0.removeFromSuperview() }
    }
    private func fmt(_ s: Int) -> String { String(format: "%02d:%02d", s / 60, s % 60) }

    private func isTitle(_ obj: Notification) -> Bool { (obj.object as AnyObject) === titleField }
    func controlTextDidBeginEditing(_ obj: Notification) {
        guard !isTitle(obj) else { return }   // подсветка — только у поля пометок
        fieldBox?.layer?.borderColor = Self.amber.withAlphaComponent(0.55).cgColor
    }
    func controlTextDidEndEditing(_ obj: Notification) {
        if isTitle(obj) { captureTitle(); return }
        fieldBox?.layer?.borderColor = Self.line.cgColor
    }

    private func captureTitle() {
        let t = titleField?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        editedTitle = t.isEmpty ? nil : t
    }
    @objc private func commitTitle() { captureTitle(); (surfaceContent?.window ?? panel)?.makeFirstResponder(nil) }

    @objc private func stopTapped() { onStop?() }

    @objc private func addFromField() {
        guard let field = input else { return }
        let t = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        let offset = Int(max(0, Date().timeIntervalSince(startedAt ?? Date())))
        buffer.append(Buffered(offset: offset, text: t))
        persistBuffer()   // на диск сразу — переживёт краш/зависание процесса
        appendNoteRow(offset: offset, text: t)
        field.stringValue = ""; (surfaceContent?.window ?? panel)?.makeFirstResponder(field)
    }

    private func appendNoteRow(offset: Int, text: String) {
        guard let stack = notesStack else { return }
        let rule = NSView(); rule.wantsLayer = true; rule.layer?.backgroundColor = Self.amber.cgColor
        rule.layer?.cornerRadius = 1; rule.translatesAutoresizingMaskIntoConstraints = false
        let chip = NSTextField(labelWithString: " \(fmt(offset)) ")
        chip.font = .monospacedSystemFont(ofSize: 10, weight: .semibold); chip.textColor = Self.amber
        chip.wantsLayer = true; chip.layer?.backgroundColor = Self.amberSoft.cgColor; chip.layer?.cornerRadius = 5
        chip.setContentHuggingPriority(.required, for: .horizontal)
        let label = NSTextField(wrappingLabelWithString: text)
        label.font = .systemFont(ofSize: 13, weight: .semibold); label.textColor = Self.ink
        let inner = NSStackView(views: [chip, label]); inner.orientation = .vertical; inner.alignment = .leading; inner.spacing = 5
        inner.translatesAutoresizingMaskIntoConstraints = false
        let row = NSView(); row.translatesAutoresizingMaskIntoConstraints = false
        row.addSubview(rule); row.addSubview(inner)
        NSLayoutConstraint.activate([
            rule.leadingAnchor.constraint(equalTo: row.leadingAnchor),
            rule.topAnchor.constraint(equalTo: row.topAnchor, constant: 2),
            rule.bottomAnchor.constraint(equalTo: row.bottomAnchor, constant: -2),
            rule.widthAnchor.constraint(equalToConstant: 2),
            inner.leadingAnchor.constraint(equalTo: rule.trailingAnchor, constant: 12),
            inner.trailingAnchor.constraint(equalTo: row.trailingAnchor),
            inner.topAnchor.constraint(equalTo: row.topAnchor),
            inner.bottomAnchor.constraint(equalTo: row.bottomAnchor)
        ])
        stack.addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    }

    // MARK: - flush на стопе

    func flush(meetingId: String, config: SwarmConfig) async {
        stopTimers()
        let pending = buffer.map { PendingNote(meetingId: meetingId, offset: $0.offset, text: $0.text) }
        // Пометки переезжают в очередь ДО отправки: что не уйдёт, то в ней и останется (#613).
        if !pending.isEmpty {
            saveOutbox(LiveNotesOutbox.merge(loadOutbox(), pending))
            buffer.removeAll(); clearPersistedNotes()
        }
        hide()
        await drainOutbox(config: config)
    }

    // MARK: - очередь неотправленных пометок (#613)

    private var draining = false

    /// Отправить всё из очереди. Не ушедшее остаётся; отвергнутое сервером насовсем — в журнал.
    private func drainOutbox(config: SwarmConfig) async {
        guard !draining else { return }
        let queued = loadOutbox()
        guard !queued.isEmpty else { return }
        draining = true
        defer { draining = false }
        guard let jwt = await fetchWebToken(config: config) else {
            NSLog("SwarmRecorder: live-пометки ждут отправки — нет web-JWT (\(queued.count) шт.)"); return
        }
        let base = config.ingestBaseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        var left: [PendingNote] = []
        var sent = 0, dropped = 0
        for n in queued {
            guard let url = URL(string: base + "/swarm-api/agent-meetings/\(n.meetingId)/notes") else { dropped += 1; continue }
            var req = URLRequest(url: url); req.httpMethod = "POST"
            req.setValue("Bearer \(jwt)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: ["offset_sec": n.offset, "text": n.text])
            req.timeoutInterval = 15
            let code = (try? await URLSession.shared.data(for: req)).flatMap { ($0.1 as? HTTPURLResponse)?.statusCode }
            switch LiveNotesOutbox.delivery(forStatus: code) {
            case .sent: sent += 1
            case .retry: left.append(n)
            case .drop:
                dropped += 1
                NSLog("SwarmRecorder: live-пометка отвергнута сервером (\(code.map(String.init) ?? "—")) → встреча \(n.meetingId), сдвиг \(n.offset)с")
            }
        }
        // Пока шла отправка, могла прийти новая пачка со стопа — не затираем её.
        let fresh = loadOutbox().filter { !queued.contains($0) }
        saveOutbox(LiveNotesOutbox.merge(left, fresh))
        NSLog("SwarmRecorder: live-пометки: ушло \(sent), ждут \(left.count), отвергнуто \(dropped)")
    }

    private static var outboxFileURL: URL {
        notesFileURL.deletingLastPathComponent().appendingPathComponent("live-notes-outbox.json")
    }
    private func loadOutbox() -> [PendingNote] {
        guard let data = try? Data(contentsOf: Self.outboxFileURL) else { return [] }
        return LiveNotesOutbox.decode(data)
    }
    private func saveOutbox(_ notes: [PendingNote]) {
        if notes.isEmpty { try? FileManager.default.removeItem(at: Self.outboxFileURL); return }
        guard let data = LiveNotesOutbox.encode(notes) else { return }
        try? data.write(to: Self.outboxFileURL, options: .atomic)
    }

    /// Буфер прошлой записи, не дошедший до стопа (краш, принудительный выход): встречи у него нет,
    /// отправить некуда. Не стираем, а откладываем рядом с датой — человек достанет руками.
    private func parkOrphanNotes() {
        let fm = FileManager.default
        guard let data = try? Data(contentsOf: Self.notesFileURL),
              let arr = try? JSONSerialization.jsonObject(with: data) as? [Any], !arr.isEmpty else {
            clearPersistedNotes(); return
        }
        let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
        let parked = Self.notesFileURL.deletingLastPathComponent().appendingPathComponent("live-notes-orphan-\(stamp).json")
        try? fm.moveItem(at: Self.notesFileURL, to: parked)
        NSLog("SwarmRecorder: \(arr.count) live-пометок прошлой записи без встречи отложены в \(parked.path)")
    }

    private func fetchWebToken(config: SwarmConfig) async -> String? {
        let base = config.ingestBaseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/meeting-webtoken") else { return nil }
        var req = URLRequest(url: url); req.httpMethod = "POST"
        req.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization"); req.timeoutInterval = 15
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard (resp as? HTTPURLResponse)?.statusCode == 200,
                  let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let jwt = obj["jwt"] as? String else { return nil }
            return jwt
        } catch { NSLog("SwarmRecorder: meeting-webtoken не удался: \(error)"); return nil }
    }

    // ── Персист live-пометок на диск ─────────────────────────────────────────────
    // Буфер пометок пишем на диск по ходу, чтобы краш/зависание процесса не съедали их (инцидент
    // 2026-07-15: пометки жили только в памяти и пропали при принудительном перезапуске). Файл
    // чистится на успешном flush и при старте новой записи.
    private static var notesFileURL: URL {
        let dir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/SwarmRecorder", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("live-notes-current.json")
    }
    private func persistBuffer() {
        guard persistsNotes else { return }
        let arr = buffer.map { ["offset": $0.offset, "text": $0.text] as [String: Any] }
        guard let data = try? JSONSerialization.data(withJSONObject: arr, options: [.prettyPrinted]) else { return }
        try? data.write(to: Self.notesFileURL, options: .atomic)
    }
    private func clearPersistedNotes() {
        try? FileManager.default.removeItem(at: Self.notesFileURL)
    }
}

/// Flipped-контейнер: контент NSScrollView начинается СВЕРХУ (иначе пометки уезжают вниз).
private final class FlippedView: NSView { override var isFlipped: Bool { true } }
