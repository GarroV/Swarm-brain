import AppKit
import RecorderKit

// Панель доски «Сегодня»: плавающее окно, которое не забирает фокус у приложения под ним.
// Только вид: что показывать приходит снимком (`BoardViewState`), что нажали — уходит замыканием в
// `BoardHub`. Состояния (галочки, голос, карточка) держит хаб, панель их не придумывает.
// Макет-эталон: тёплый графит, янтарь, две колонки сверху (задачи | встречи), блокнот снизу.

enum VoiceUI: Equatable {
    case idle
    case recording(seconds: Int)
    case sending
}

struct ToastUI: Equatable {
    enum Kind: Equatable {
        case created(task: CreatedTask, undoLeft: Int?)   // undoLeft nil — время отмены вышло
        case message(String)
    }
    var kind: Kind
}

struct FormUI: Equatable {
    var markets: [String]
    var busy = false
    var error: String?
}

struct BoardViewState {
    var lang: String
    var config: BoardConfig
    var loaded: Bool
    var tasks: [BoardTask]          // уже без строк, у которых PATCH в пути
    var tasksTotal: Int
    var struck: Set<String>
    var meetings: [BoardMeeting]
    var meetingsReason: String?
    var showMeetings: Bool
    var offline: Bool
    var message: String?            // короткая строка об ошибке (голос, галочка, нет токена)
    var voice: VoiceUI
    var toast: ToastUI?
    var form: FormUI?
    var hotKeyHint: Bool
    var today: String
    var now: Date
    /// Экран страны созвона (issue #1072); `.none` — обычная доска.
    var call: CallCountryView = .none
}

/// Окно панели: может стать ключевым (поля ввода), но не делает приложение активным; Esc и
/// стандартные ⌘-правки обрабатывает само — у агентского приложения нет меню «Правка».
final class BoardWindow: NSPanel {
    var onEscape: (() -> Bool)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, event.keyCode == 53, onEscape?() == true { return }
        super.sendEvent(event)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        guard flags.contains(.command), !flags.contains(.option), !flags.contains(.control) else {
            return super.performKeyEquivalent(with: event)
        }
        let shift = flags.contains(.shift)
        let selector: Selector?
        switch event.charactersIgnoringModifiers?.lowercased() {
        case "c": selector = #selector(NSText.copy(_:))
        case "v": selector = #selector(NSText.paste(_:))
        case "x": selector = #selector(NSText.cut(_:))
        case "a": selector = #selector(NSText.selectAll(_:))
        case "z": selector = Selector(shift ? "redo:" : "undo:")
        default: selector = nil
        }
        if let selector, NSApp.sendAction(selector, to: nil, from: self) { return true }
        return super.performKeyEquivalent(with: event)
    }
}

final class BoardPanel: NSObject, NSWindowDelegate {
    // — что нажали —
    var onVoiceToggle: (() -> Void)?
    var onVoiceCancel: (() -> Void)?
    var onManualOpen: (() -> Void)?
    var onFormSubmit: ((_ title: String, _ description: String, _ country: String?, _ due: String) -> Void)?
    var onFormCancel: (() -> Void)?
    var onToggleTask: ((String) -> Void)?
    var onOpenMore: (() -> Void)?
    var onJoin: ((String) -> Void)?
    var onOpenNotes: (() -> Void)?
    let recordingNav = RecordingNavigation(selected: .board)
    private var recordingActive = false
    private var expandsLeft = true
    var onMeetingsToggle: ((Bool) -> Void)?
    var onUndo: (() -> Void)?
    var onClose: (() -> Void)?
    var onToggleRecording: ((Bool) -> Void)?
    var onEscape: (() -> Bool)?
    // — страна созвона —
    var onCallYes: (() -> Void)?
    var onCallOther: (() -> Void)?
    var onCallNo: (() -> Void)?
    var onCallChange: (() -> Void)?
    var onCallPick: ((String) -> Void)?
    var onCallPickCancel: (() -> Void)?

    let notepad: BoardNotepad
    private(set) var window: BoardWindow!

    static let minWidth: CGFloat = 680
    static let maxWidth: CGFloat = 1060
    private static let rowHeight: CGFloat = 30
    static let widthKey = "BoardPanelWidth"
    static let originKey = "BoardPanelTopLeft"

    private var lang: String
    var state: BoardViewState?
    var lastConfigWidth: Int?
    var programmaticFrame = false
    /// Compact frame used as the origin and destination of the expansion.
    var anchor: (() -> NSRect?)?
    var onMoveAnchor: ((CGSize) -> Void)?
    var morphing = false
    private var pendingCollapse: (() -> Void)?
    private var rootLeading: NSLayoutConstraint!
    private var rootTrailing: NSLayoutConstraint!
    private var rootWidthLock: NSLayoutConstraint?
    private static let morphSeconds: TimeInterval = 0.24

    // — вид —
    let root = boardStack(.vertical)
    private let titleLabel = boardLabel("", size: 16, weight: .semibold).hugText()
    private let dateLabel = boardLabel("", size: 12, color: BoardTheme.ink3).hugText()
    private let offlineLabel = boardLabel("", size: 11, color: BoardTheme.ink3).hugText()
    private var micButton: FlatButton!
    private var manualButton: FlatButton!
    private var gearButton: FlatButton!
    private var recordMark: TaskBadgeMarkView!
    private let messageLabel = boardLabel("", size: 12, color: BoardTheme.amber)
    private let messageRow: NSStackView
    private let voiceBar = BoxView(fill: BoardTheme.fill, radius: 10)
    private let voiceDot = RecDotView(frame: .zero)
    private let voiceLabel = boardLabel("", size: 13, weight: .medium)
    private let voiceHint = boardLabel("", size: 11.5, color: BoardTheme.ink3)
    private var voiceCancel: FlatButton!
    private let voiceWrap: NSStackView
    private let toastBox = BoxView(fill: BoardTheme.amberSoft, radius: 10, border: BoardTheme.amber.withAlphaComponent(0.4))
    private let toastHead = boardLabel("", size: 12, weight: .semibold, color: BoardTheme.amber)
    private let toastName = boardLabel("", size: 14, weight: .semibold)
    private let toastChips = boardStack(.horizontal, spacing: 6)
    private let toastHeard = boardLabel("", size: 11.5, color: BoardTheme.ink3)
    private var toastUndo: FlatButton!
    private let toastWrap: NSStackView
    private let formBox = BoxView(fill: BoardTheme.fill, radius: 10)
    private let formTitle = NSTextField()
    private let formDescription = NSTextField()
    private let formCountry = NSPopUpButton(frame: .zero, pullsDown: false)
    private let formDue = NSDatePicker()
    private let formCountryLabel = boardLabel("", size: 11.5, color: BoardTheme.ink3)
    private let formDueLabel = boardLabel("", size: 11.5, color: BoardTheme.ink3)
    private let formError = boardLabel("", size: 12, color: BoardTheme.rec)
    private var formCreate: FlatButton!
    private var formCancel: FlatButton!
    private let formWrap: NSStackView
    private var formMarkets: [String] = []
    private let callBox = BoxView(fill: BoardTheme.amberSoft, radius: 10, border: BoardTheme.amber.withAlphaComponent(0.4))
    private let callLabel = boardLabel("", size: 13, weight: .semibold)
    private let callPopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private var callYes: FlatButton!
    private var callOther: FlatButton!
    private var callNo: FlatButton!
    private var callChange: FlatButton!
    private let callWrap: NSStackView
    private var callMarkets: [String] = []

    private let body = boardStack(.vertical)
    var viewport: BoardViewport!
    private var arrangement: BoardArrangement?
    /// Линия между встречами и соседом по столбцу — прячется вместе со встречами.
    private var meetingsSeparator: NSView?
    private let tasksCol = boardStack(.vertical)
    private let tasksHeader = boardLabel("", size: 12, weight: .semibold, color: BoardTheme.ink2)
    private let tasksCount = boardLabel("", size: 11, color: BoardTheme.amber, mono: true).hugText()
    private let addLabel = boardLabel("", size: 13, color: BoardTheme.ink2)
    private let taskRows = boardStack(.vertical)
    private let meetingsCol = boardStack(.vertical)
    private let meetingsHeader = boardLabel("", size: 12, weight: .semibold, color: BoardTheme.ink2)
    private let meetingsCount = boardLabel("", size: 11, color: BoardTheme.amber, mono: true).hugText()
    private let meetingRows = boardStack(.vertical)
    private let columnsDivider = boardDivider(vertical: true)
    private var meetingsWidth: NSLayoutConstraint!

    init(lang: String, config: BoardConfig, notepadURL: URL = BoardNotepad.defaultFileURL) {
        self.lang = lang
        notepad = BoardNotepad(lang: lang, height: CGFloat(config.notesHeight), fileURL: notepadURL)
        messageRow = paddedRow(insets: NSEdgeInsets(top: 8, left: 14, bottom: 0, right: 14), views: [messageLabel])
        voiceWrap = boardStack(.vertical, insets: NSEdgeInsets(top: 10, left: 12, bottom: 0, right: 12), views: [voiceBar])
        toastWrap = boardStack(.vertical, insets: NSEdgeInsets(top: 10, left: 12, bottom: 0, right: 12), views: [toastBox])
        formWrap = boardStack(.vertical, insets: NSEdgeInsets(top: 10, left: 12, bottom: 0, right: 12), views: [formBox])
        callWrap = boardStack(.vertical, insets: NSEdgeInsets(top: 10, left: 12, bottom: 0, right: 12), views: [callBox])
        super.init()
        buildWindow()
        buildHeader()
        recordingNav.isHidden = true
        recordingNav.onSelect = { [weak self] page in if page == .notes { self?.onOpenNotes?() } }
        buildVoiceBar()
        buildToast()
        buildForm()
        buildCall()
        buildColumns()
        notepad.view.translatesAutoresizingMaskIntoConstraints = false
        for v in [messageRow, voiceWrap, toastWrap, formWrap, callWrap] { v.isHidden = true }
        let divider = boardDivider(vertical: false)
        viewport = BoardViewport(content: boardStack(.vertical, views: [messageRow, callWrap, voiceWrap, toastWrap, formWrap, body]))
        for v in [headerBar!, recordingNav, divider, viewport!, pillCollapseFooter(PillToggleButton(target: self, action: #selector(closeTapped)), board: self)] { root.addArrangedSubview(v) }
        arrange(.notesUnderTasks)
        guard let content = window.contentView else { return }
        content.addSubview(root)
        rootLeading = root.leadingAnchor.constraint(equalTo: content.leadingAnchor)
        rootTrailing = root.trailingAnchor.constraint(equalTo: content.trailingAnchor)
        NSLayoutConstraint.activate([rootLeading, rootTrailing, root.topAnchor.constraint(equalTo: content.topAnchor)])
    }

    // MARK: окно

    private func buildWindow() {
        let w = BoardWindow(contentRect: NSRect(x: 0, y: 0, width: 720, height: 560),
                            styleMask: [.borderless, .resizable],
                            backing: .buffered, defer: false)
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { w.standardWindowButton(b)?.isHidden = true }
        // Непрозрачное: сквозь доску не должны читаться окна под ней.
        w.isOpaque = false
        w.backgroundColor = .clear
        let card = BoxView(fill: BoardTheme.panelBg, radius: 16, border: BoardTheme.line)
        card.layer?.masksToBounds = true
        w.contentView = card
        w.isFloatingPanel = false
        w.level = .normal
        w.hidesOnDeactivate = false
        w.isMovableByWindowBackground = true
        w.isReleasedWhenClosed = false
        w.hasShadow = true
        w.delegate = self
        w.onEscape = { [weak self] in self?.onEscape?() ?? false }
        window = w
    }

    var isVisible: Bool { window.isVisible }
    var isFrontmost: Bool { window.isVisible && window.isKeyWindow }

    func setRecordingActive(_ active: Bool) {
        recordingActive = active
        recordMark.setRecordingAction(recording: active)
        recordingNav.isHidden = !active
    }
    func hideImmediately() { pendingCollapse = nil; notepad.flush(); window.orderOut(nil) }
    func windowDidResignKey(_ notification: Notification) { if recordingActive && window.isVisible && !morphing { onClose?() } }

    func show(makeKey: Bool) {
        recordingNav.select(.board)
        let appearing = !window.isVisible
        window.isMovableByWindowBackground = anchor?() == nil   // у значка доска стоит, двигают значок
        if appearing, let pill = anchor?() {
            let vf = NSScreen.screens.first(where: { $0.frame.intersects(pill) })?.visibleFrame ?? pill
            expandsLeft = pill.midX > vf.midX
            morphIn(from: pill)
        }
        if makeKey {
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
        } else {
            window.orderFrontRegardless()
        }
    }

    func hide(completion: @escaping () -> Void) {
        notepad.flush()
        if morphing { pendingCollapse = completion; return }
        guard window.isVisible, let pill = anchor?() else { window.orderOut(nil); completion(); return }
        morphOut(into: pill, completion: completion)
    }

    func followAnchor() {
        guard window.isVisible, !morphing, let o = anchoredOrigin(size: window.frame.size) else { return }
        programmaticFrame = true
        window.setFrameOrigin(o)
        programmaticFrame = false
    }

    // MARK: разворачивание из значка

    func anchoredOrigin(size: NSSize) -> NSPoint? {
        guard let pill = anchor?() else { return nil }
        let vf = NSScreen.screens.first(where: { $0.frame.intersects(pill) })?.visibleFrame
            ?? NSScreen.main?.visibleFrame ?? pill
        let x = growsLeft(pill, vf) ? pill.maxX - size.width : pill.minX
        let y = pill.maxY - size.height
        return NSPoint(x: min(max(x, vf.minX), max(vf.minX, vf.maxX - size.width)),
                       y: min(max(y, vf.minY), max(vf.minY, vf.maxY - size.height)))
    }

    private func growsLeft(_ pill: NSRect, _ vf: NSRect) -> Bool { window.isVisible ? expandsLeft : pill.midX > vf.midX }

    private func lockContent(width: CGFloat, toLeftEdge: Bool) {
        rootWidthLock?.isActive = false
        rootWidthLock = root.widthAnchor.constraint(equalToConstant: width)
        rootWidthLock?.isActive = true
        rootLeading.isActive = toLeftEdge
        rootTrailing.isActive = !toLeftEdge
    }

    private func unlockContent() {
        rootWidthLock?.isActive = false
        rootWidthLock = nil
        rootLeading.isActive = true
        rootTrailing.isActive = true
    }

    private func seed(of final: NSRect, pill: NSRect) -> NSRect {
        pill
    }

    private func morphIn(from pill: NSRect) {
        let final = window.frame
        let vf = NSScreen.screens.first(where: { $0.frame.intersects(pill) })?.visibleFrame ?? final
        morphing = true
        lockContent(width: final.width, toLeftEdge: !growsLeft(pill, vf))
        let savedMin = window.minSize
        window.minSize = NSSize(width: 1, height: 1)
        window.contentMinSize = NSSize(width: 1, height: 1)
        programmaticFrame = true
        window.alphaValue = 1
        window.setFrame(seed(of: final, pill: pill), display: false)
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = Self.morphSeconds
            ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
            window.animator().setFrame(final, display: true)
            window.animator().alphaValue = 1
        }, completionHandler: { [weak self] in
            guard let self else { return }
            self.window.setFrame(final, display: true)
            self.window.alphaValue = 1
            self.window.minSize = savedMin
            self.unlockContent()
            self.programmaticFrame = false
            self.morphing = false
            self.fit()
            if let completion = self.pendingCollapse {
                self.pendingCollapse = nil
                self.hide(completion: completion)
            }
        })
    }

    private func morphOut(into pill: NSRect, completion: @escaping () -> Void) {
        let final = window.frame
        let vf = NSScreen.screens.first(where: { $0.frame.intersects(pill) })?.visibleFrame ?? final
        morphing = true
        lockContent(width: final.width, toLeftEdge: !growsLeft(pill, vf))
        let savedMin = window.minSize
        window.minSize = NSSize(width: 1, height: 1)
        window.contentMinSize = NSSize(width: 1, height: 1)
        programmaticFrame = true
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = Self.morphSeconds * 0.8
            ctx.timingFunction = CAMediaTimingFunction(name: .easeIn)
            window.animator().setFrame(seed(of: final, pill: pill), display: true)
        }, completionHandler: { [weak self] in
            guard let self else { return }
            self.window.orderOut(nil)
            self.window.setFrame(final, display: false)
            self.window.alphaValue = 1
            self.window.minSize = savedMin
            self.unlockContent()
            self.programmaticFrame = false
            self.morphing = false
            completion()
        })
    }

    func focusFormTitle() { window.makeFirstResponder(formTitle); formTitle.scrollToVisible(formTitle.bounds) }

    /// Форма из блокнота: название — текст строки, курсор в конце названия.
    func prefillForm(title: String) {
        formTitle.stringValue = title
        window.makeFirstResponder(formTitle)
        formTitle.currentEditor()?.selectedRange = NSRange(location: (title as NSString).length, length: 0)
    }

    func windowDidMove(_ notification: Notification) {
        guard !programmaticFrame, anchor?() == nil else { return }
        UserDefaults.standard.set(NSStringFromPoint(NSPoint(x: window.frame.minX, y: window.frame.maxY)), forKey: Self.originKey)
    }

    func windowDidEndLiveResize(_ notification: Notification) {
        guard !programmaticFrame, !morphing else { return }
        UserDefaults.standard.set(Double(window.contentLayoutRect.width), forKey: Self.widthKey)
        fit()
    }

    // MARK: сборка вида

    private var headerBar: NSStackView!

    private func buildHeader() {
        gearButton = FlatButton(title: "⚙", fill: .clear, color: BoardTheme.ink2, size: 14, target: self, action: #selector(gearTapped))
        recordMark = TaskBadgeMarkView.recordingButton(recording: recordingActive) { [weak self] in guard let self else { return }; self.onToggleRecording?(self.recordingActive) }
        recordMark.onDrag = { [weak self] in self?.onMoveAnchor?($0) }
        let spacer = boardSpacer()
        let titleStack = boardStack(.horizontal, spacing: 8, views: [titleLabel, dateLabel, offlineLabel])
        callChange = FlatButton(title: "", fill: .clear, color: BoardTheme.amber, size: 12, radius: 6,
                                target: self, action: #selector(callChangeTapped))
        callChange.isHidden = true
        let headerRow = boardStack(.horizontal, spacing: 8,
                                   views: [recordMark, titleStack, spacer, callChange, gearButton])
        headerBar = boardStack(.vertical, insets: NSEdgeInsets(top: 8, left: 8, bottom: 8, right: 8), views: [headerRow])
        titleStack.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    }

    private func buildVoiceBar() {
        voiceCancel = FlatButton(title: "", fill: .clear, color: BoardTheme.ink2, size: 12, target: self, action: #selector(voiceCancelTapped))
        let spacer = boardSpacer()
        let row = paddedRow(spacing: 10, insets: NSEdgeInsets(top: 8, left: 12, bottom: 8, right: 8),
                             views: [voiceDot, voiceLabel, voiceHint, spacer, voiceCancel])
        row.translatesAutoresizingMaskIntoConstraints = false
        voiceBar.addSubview(row)
        pin(row, in: voiceBar)
    }

    private func buildToast() {
        toastUndo = FlatButton(title: "", fill: BoardTheme.amber.withAlphaComponent(0.25),
                               hover: BoardTheme.amber.withAlphaComponent(0.4), color: BoardTheme.amber,
                               size: 12, weight: .semibold, target: self, action: #selector(undoTapped))
        let spacer = boardSpacer()
        let head = boardStack(.horizontal, spacing: 8, views: [toastHead, spacer, toastUndo])
        let col = boardStack(.vertical, spacing: 6, insets: NSEdgeInsets(top: 10, left: 12, bottom: 10, right: 12),
                             views: [head, toastName, toastChips, toastHeard])
        col.translatesAutoresizingMaskIntoConstraints = false
        toastBox.addSubview(col)
        pin(col, in: toastBox)
    }

    private func buildForm() {
        for f in [formTitle, formDescription] {
            f.translatesAutoresizingMaskIntoConstraints = false
            f.font = BoardTheme.font(13)
            f.isBezeled = true
            f.bezelStyle = .roundedBezel
            f.focusRingType = .none
            f.target = self
            f.action = #selector(formCreateTapped)
            f.lineBreakMode = .byTruncatingTail
        }
        formCountry.translatesAutoresizingMaskIntoConstraints = false
        formCountry.font = BoardTheme.font(12.5)
        formDue.translatesAutoresizingMaskIntoConstraints = false
        formDue.datePickerStyle = .textFieldAndStepper
        formDue.datePickerElements = .yearMonthDay
        formDue.font = BoardTheme.font(12.5)
        formCreate = FlatButton(title: "", fill: BoardTheme.amber, hover: BoardTheme.amber.withAlphaComponent(0.85),
                                color: BoardTheme.amberInk, size: 12.5, weight: .semibold, radius: 8,
                                target: self, action: #selector(formCreateTapped))
        formCancel = FlatButton(title: "", target: self, action: #selector(formCancelTapped))
        let spacer = boardSpacer()
        let pickers = boardStack(.horizontal, spacing: 8, views: [formCountryLabel, formCountry, formDueLabel, formDue, boardSpacer()])
        let actions = boardStack(.horizontal, spacing: 8, views: [formError, spacer, formCancel, formCreate])
        let col = boardStack(.vertical, spacing: 8, insets: NSEdgeInsets(top: 10, left: 12, bottom: 10, right: 12),
                             views: [formTitle, formDescription, pickers, actions])
        col.translatesAutoresizingMaskIntoConstraints = false
        formBox.addSubview(col)
        pin(col, in: formBox)
    }

    /// Карточка страны созвона: вопрос «Это созвон по <стране>?» [Да] [Другая…] [Нет] или выбор страны.
    private func buildCall() {
        callYes = FlatButton(title: "", fill: BoardTheme.amber, hover: BoardTheme.amber.withAlphaComponent(0.85),
                             color: BoardTheme.amberInk, size: 12, weight: .semibold, target: self, action: #selector(callYesTapped))
        callOther = FlatButton(title: "", target: self, action: #selector(callOtherTapped))
        callNo = FlatButton(title: "", target: self, action: #selector(callNoTapped))
        callPopup.translatesAutoresizingMaskIntoConstraints = false
        callPopup.font = BoardTheme.font(12.5)
        let row = boardStack(.horizontal, spacing: 8, views: [callLabel, callPopup, boardSpacer(), callYes, callOther, callNo])
        row.alignment = .centerY
        let col = boardStack(.vertical, spacing: 6, insets: NSEdgeInsets(top: 10, left: 12, bottom: 10, right: 12), views: [row])
        col.translatesAutoresizingMaskIntoConstraints = false
        callBox.addSubview(col)
        pin(col, in: callBox)
    }

    /// Строка «Добавить задачу» в блоке задач: справа ＋ (форма руками) и микрофон (надиктовать).
    /// Решение владельца 23.10.2026 — кнопки ввода живут в задачах, а не в шапке панели.
    private func buildAddRow() -> NSView {
        manualButton = FlatButton(title: "", fill: .clear, radius: 13, target: self, action: #selector(manualTapped))
        manualButton.setSymbol("plus", color: BoardTheme.ink, pointSize: 13)
        micButton = FlatButton(title: "", fill: BoardTheme.amber, hover: BoardTheme.amber.withAlphaComponent(0.85),
                               radius: 13, target: self, action: #selector(micTapped))
        micButton.setSymbol("mic.fill", color: BoardTheme.amberInk, pointSize: 12)
        let box = BoxView(fill: BoardTheme.fill, radius: 9, border: .clear)
        let row = boardStack(.horizontal, spacing: 6, views: [addLabel, boardSpacer(), manualButton, micButton])
        row.alignment = .centerY
        row.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 12),
            row.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -5),
            row.topAnchor.constraint(equalTo: box.topAnchor, constant: 5),
            row.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -5),
        ])
        return boardStack(.vertical, insets: NSEdgeInsets(top: 0, left: 10, bottom: 6, right: 10), views: [box])
    }

    private func buildColumns() {
        let tHead = paddedRow(spacing: 8, insets: NSEdgeInsets(top: 10, left: 14, bottom: 6, right: 14),
                               views: [tasksHeader, tasksCount])
        tasksCol.addArrangedSubview(tHead); tasksCol.addArrangedSubview(buildAddRow()); tasksCol.addArrangedSubview(taskRows)
        let mHead = paddedRow(spacing: 8, insets: NSEdgeInsets(top: 10, left: 14, bottom: 6, right: 14),
                               views: [meetingsHeader, meetingsCount])
        meetingsCol.addArrangedSubview(mHead); meetingsCol.addArrangedSubview(meetingRows)
        meetingsWidth = meetingsCol.widthAnchor.constraint(equalToConstant: 240)
        meetingsWidth.isActive = true
        tasksCol.setContentHuggingPriority(.defaultLow, for: .horizontal)
        for v in [tasksCol, meetingsCol] as [NSView] { v.setContentHuggingPriority(.defaultLow, for: .vertical) }
        tasksCol.setHuggingPriority(.defaultLow, for: .vertical)
    }

    /// Раскладывает задачи, встречи и блокнот (решение владельца 23.10.2026): поровну — задачи |
    /// встречи сверху и блокнот снизу; задач заметно больше — задачи столбцом слева, справа встречи
    /// и блокнот; встреч заметно больше — блокнот столбцом слева, справа задачи и встречи.
    /// Виды те же, меняется только то, в какой стек они вложены.
    private func arrange(_ a: BoardArrangement) {
        guard a != arrangement else { return }
        arrangement = a
        // Перекладка вынимает виды из окна, и поле, где человек печатает, теряет фокус: запоминаем
        // поле и курсор, после перекладки возвращаем.
        let editor = window.firstResponder as? NSTextView
        let editing = editor?.delegate as? NSTextField
        let caret = editor?.selectedRange()
        defer {
            if let f = editing, f.window != nil, window.makeFirstResponder(f), let r = caret {
                f.currentEditor()?.selectedRange = r
            }
        }
        for v in body.arrangedSubviews { body.removeArrangedSubview(v); v.removeFromSuperview() }
        for v in [tasksCol, meetingsCol, notepad.view, columnsDivider] { v.removeFromSuperview() }
        meetingsWidth.isActive = false
        meetingsSeparator = nil
        switch a {
        case .tasksOnly:
            notepad.setFillsColumn(false)
            for v in [tasksCol, boardDivider(vertical: false), notepad.view] { body.addArrangedSubview(v) }
        case .notesUnderTasks:
            twoColumns(left: [tasksCol, boardDivider(vertical: false), notepad.view], right: [meetingsCol], notesLeft: true)
        case .notesUnderMeetings:
            twoColumns(left: [tasksCol], right: [meetingsCol, boardDivider(vertical: false), notepad.view], notesLeft: false)
        }
    }

    /// Задачи слева, встречи справа, пополам; блокнот в своём столбце тянется до низа доски.
    private func twoColumns(left: [NSView], right: [NSView], notesLeft: Bool) {
        notepad.setFillsColumn(false)
        let l = boardStack(.vertical, views: left)
        let r = boardStack(.vertical, views: right)
        let row = boardStack(.horizontal, views: [l, columnsDivider, r])
        row.alignment = .top
        NSLayoutConstraint.activate([
            r.widthAnchor.constraint(equalTo: row.widthAnchor, multiplier: Self.sideShare),
            columnsDivider.heightAnchor.constraint(equalTo: row.heightAnchor),
        ])
        body.addArrangedSubview(row)
    }

    /// Доля ширины правого столбца (встречи): пополам с задачами.
    private static let sideShare: CGFloat = 0.42

    private func pin(_ v: NSView, in container: NSView) {
        NSLayoutConstraint.activate([
            v.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            v.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            v.topAnchor.constraint(equalTo: container.topAnchor),
            v.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
    }

    // MARK: отрисовка

    func render(_ s: BoardViewState) {
        state = s
        lang = s.lang
        notepad.lang = s.lang
        notepad.setHeight(min(200, CGFloat(s.config.notesHeight)))
        func t(_ k: String) -> String { BoardL10n.text(k, lang: s.lang) }

        titleLabel.stringValue = t("board.title")
        dateLabel.stringValue = BoardDay.headerDate(now: s.now, lang: s.lang)
        offlineLabel.stringValue = s.offline ? "· " + t("board.offline") : ""
        let hint = s.hotKeyHint ? "  ⌃⌥Space" : ""
        addLabel.stringValue = t("tasks.add")
        micButton.toolTip = t("voice.button") + hint
        manualButton.toolTip = t("manual.button")

        messageLabel.stringValue = s.message ?? ""
        messageRow.isHidden = s.message == nil

        renderCall(s)
        renderVoice(s)
        renderToast(s)
        renderForm(s)
        renderTasks(s)
        renderMeetings(s)

        meetingsWidth.constant = CGFloat(s.config.meetingsWidth)
        if s.loaded {
            arrange(BoardLayout.arrangement(tasks: s.tasksTotal, meetings: s.meetings.count, showMeetings: s.showMeetings))
        }
        meetingsCol.isHidden = !s.showMeetings
        meetingsSeparator?.isHidden = !s.showMeetings
        columnsDivider.isHidden = !s.showMeetings
        fit()
    }

    /// Страна созвона: заголовок «Созвон · 🇷🇸 Сербия» и «Сменить страну»; вопрос или выбор — карточкой под шапкой.
    /// Сам список задач страны подставляет хаб в `tasks`, здесь меняются только подписи.
    private func renderCall(_ s: BoardViewState) {
        func t(_ k: String) -> String { BoardL10n.text(k, lang: s.lang) }
        callChange.isHidden = true
        callWrap.isHidden = true
        callPopup.isHidden = true
        callNo.isHidden = true
        callYes.isEnabled = true
        if case .pick = s.call {} else { callMarkets = [] }
        switch s.call {
        case .none:
            break
        case .country(let code, _):
            titleLabel.stringValue = BoardL10n.format("call.title", lang: s.lang, CallCountry.label(code, lang: s.lang))
            callChange.setTitle(t("call.change"), color: BoardTheme.amber, size: 12)
            callChange.isHidden = false
        case .ask(let code):
            callWrap.isHidden = false
            callLabel.stringValue = BoardL10n.format("call.ask", lang: s.lang, CallCountry.label(code, lang: s.lang))
            callYes.setTitle(t("call.yes"), color: BoardTheme.amberInk, size: 12, weight: .semibold)
            callOther.setTitle(t("call.other"), color: BoardTheme.ink)
            callNo.setTitle(t("call.no"), color: BoardTheme.ink)
            callNo.isHidden = false
        case .pick(let markets, let selected):
            callWrap.isHidden = false
            callLabel.stringValue = t("call.pick")
            callYes.setTitle(t("call.pick.set"), color: BoardTheme.amberInk, size: 12, weight: .semibold)
            callOther.setTitle(t("call.pick.cancel"), color: BoardTheme.ink)
            callPopup.isHidden = false
            if callMarkets != markets || callPopup.numberOfItems == 0 {
                callMarkets = markets
                callPopup.removeAllItems()
                for code in markets {
                    callPopup.addItem(withTitle: CallCountry.label(code, lang: s.lang))
                    callPopup.lastItem?.representedObject = code
                }
                if let selected, let i = markets.firstIndex(of: selected) { callPopup.selectItem(at: i) }
            }
            callYes.isEnabled = !markets.isEmpty
        }
    }

    private func renderVoice(_ s: BoardViewState) {
        func t(_ k: String) -> String { BoardL10n.text(k, lang: s.lang) }
        switch s.voice {
        case .idle:
            voiceWrap.isHidden = true
            voiceDot.setPulsing(false)
        case .recording(let sec):
            voiceWrap.isHidden = false
            voiceLabel.stringValue = t("voice.recording") + String(format: "  %d:%02d", sec / 60, sec % 60)
            voiceHint.stringValue = t("voice.hint")
            voiceHint.isHidden = false
            voiceCancel.setTitle(t("voice.cancel"), color: BoardTheme.ink2, size: 12)
            voiceCancel.isHidden = false
            voiceDot.layer?.backgroundColor = BoardTheme.rec.cgColor
            voiceDot.setPulsing(true)
        case .sending:
            voiceWrap.isHidden = false
            voiceLabel.stringValue = t("voice.sending")
            voiceHint.isHidden = true
            voiceCancel.isHidden = true
            voiceDot.layer?.backgroundColor = BoardTheme.amber.cgColor
            voiceDot.setPulsing(true)
        }
    }

    private func renderToast(_ s: BoardViewState) {
        guard let toast = s.toast else { toastWrap.isHidden = true; return }
        toastWrap.isHidden = false
        func t(_ k: String) -> String { BoardL10n.text(k, lang: s.lang) }
        switch toast.kind {
        case .message(let text):
            toastHead.stringValue = text
            toastName.isHidden = true; toastChips.isHidden = true; toastHeard.isHidden = true; toastUndo.isHidden = true
        case .created(let task, let undoLeft):
            toastHead.stringValue = t("card.created")
            toastName.stringValue = task.title
            toastName.isHidden = false
            for v in toastChips.arrangedSubviews { toastChips.removeArrangedSubview(v); v.removeFromSuperview() }
            if let c = task.country, !c.isEmpty { toastChips.addArrangedSubview(chip(BoardCountries.name(c, lang: s.lang))) }
            if let d = task.dueDate { toastChips.addArrangedSubview(chip(BoardDay.dueLabel(d, today: s.today, lang: s.lang))) }
            let hasChips = !toastChips.arrangedSubviews.isEmpty
            if hasChips { toastChips.addArrangedSubview(boardSpacer()) }
            toastChips.isHidden = !hasChips
            if let heard = task.heard, !heard.isEmpty {
                toastHeard.stringValue = BoardL10n.format("card.heard", lang: s.lang, heard)
                toastHeard.toolTip = heard
                toastHeard.isHidden = false
            } else { toastHeard.isHidden = true }
            if let undoLeft {
                toastUndo.setTitle(BoardL10n.format("card.undo", lang: s.lang, undoLeft), color: BoardTheme.amber, size: 12, weight: .semibold)
                toastUndo.isHidden = false
            } else { toastUndo.isHidden = true }
        }
    }

    private func chip(_ text: String) -> NSView {
        let l = boardLabel(text, size: 11.5, color: BoardTheme.ink2)
        let box = BoxView(fill: BoardTheme.fill, radius: 6)
        box.addSubview(l)
        NSLayoutConstraint.activate([
            l.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 7),
            l.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -7),
            l.topAnchor.constraint(equalTo: box.topAnchor, constant: 2),
            l.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -2),
        ])
        return box
    }

    private func renderForm(_ s: BoardViewState) {
        guard let form = s.form else { formWrap.isHidden = true; return }
        func t(_ k: String) -> String { BoardL10n.text(k, lang: s.lang) }
        let wasHidden = formWrap.isHidden
        formWrap.isHidden = false
        formTitle.placeholderString = t("form.title")
        formDescription.placeholderString = t("form.description")
        formCountryLabel.stringValue = t("form.country")
        formDueLabel.stringValue = t("form.due")
        formCreate.setTitle(t("form.create"), color: BoardTheme.amberInk, size: 12.5, weight: .semibold)
        formCancel.setTitle(t("form.cancel"), color: BoardTheme.ink)
        formError.stringValue = form.error ?? ""
        formError.isHidden = form.error == nil
        formCreate.isEnabled = !form.busy
        formTitle.isEnabled = !form.busy; formDescription.isEnabled = !form.busy
        if wasHidden || formMarkets != form.markets {
            let keep = formCountry.selectedItem?.representedObject as? String
            formMarkets = form.markets
            formCountry.removeAllItems()
            formCountry.addItem(withTitle: t("form.country.none"))
            for code in form.markets {
                formCountry.addItem(withTitle: BoardCountries.name(code, lang: s.lang))
                formCountry.lastItem?.representedObject = code
            }
            if let keep, let i = formCountry.itemArray.firstIndex(where: { ($0.representedObject as? String) == keep }) {
                formCountry.selectItem(at: i)
            }
        }
        if wasHidden {
            formTitle.stringValue = ""; formDescription.stringValue = ""
            formCountry.selectItem(at: 0)
            formDue.dateValue = BoardDay.date(from: BoardDay.tomorrow()) ?? Date()
        }
    }

    private func renderTasks(_ s: BoardViewState) {
        func t(_ k: String) -> String { BoardL10n.text(k, lang: s.lang) }
        var isCountry = false
        if case .country = s.call { isCountry = true }
        tasksHeader.stringValue = t(isCountry ? "call.tasks.header" : "tasks.header")
        tasksCount.stringValue = s.loaded ? " \(s.tasksTotal) " : ""
        for v in taskRows.arrangedSubviews { taskRows.removeArrangedSubview(v); v.removeFromSuperview() }
        let cut = BoardList.trim(s.tasks, rows: s.config.taskRows, total: s.tasksTotal)
        for task in cut.visible {
            taskRows.addArrangedSubview(taskRow(task, struck: s.struck.contains(task.id)))
        }
        if s.loaded, cut.visible.isEmpty {
            let box = boardStack(.vertical, insets: NSEdgeInsets(top: 14, left: 14, bottom: 14, right: 14),
                                 views: [boardLabel(t(isCountry ? "call.tasks.empty" : "tasks.empty"), size: 14, weight: .semibold)])
            taskRows.addArrangedSubview(box)
        }
        if cut.more > 0 {
            let more = FlatButton(title: "", fill: .clear, color: BoardTheme.ink2, size: 12, radius: 6,
                                  target: self, action: #selector(moreTapped))
            more.setTitle(BoardL10n.format("tasks.more", lang: s.lang, cut.more), color: BoardTheme.ink2, size: 12)
            let wrap = paddedRow(insets: NSEdgeInsets(top: 4, left: 8, bottom: 6, right: 8), views: [more, boardSpacer()])
            taskRows.addArrangedSubview(wrap)
        }
    }

    private func taskRow(_ task: BoardTask, struck: Bool) -> NSView {
        let check = CheckBoxButton(target: self, action: #selector(checkTapped(_:)))
        check.identifier = NSUserInterfaceItemIdentifier(task.id)
        check.isStruck = struck
        // Название целиком, в две строки — обрезанное в одну не читалось (владелец 26.10.2026).
        let label = FitWidthLabel(wrappingLabelWithString: "")
        label.maximumNumberOfLines = 2
        label.lineBreakMode = .byTruncatingTail
        label.cell?.truncatesLastVisibleLine = true
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        label.attributedStringValue = NSAttributedString(string: task.title, attributes: [
            .font: BoardTheme.font(13),
            .foregroundColor: struck ? BoardTheme.ink3 : BoardTheme.ink,
            .strikethroughStyle: struck ? NSUnderlineStyle.single.rawValue : 0,
        ])
        label.toolTip = task.title
        label.heightAnchor.constraint(lessThanOrEqualToConstant: 34).isActive = true
        let row = boardStack(.horizontal, spacing: 10, insets: NSEdgeInsets(top: 5, left: 14, bottom: 5, right: 14),
                             views: [check, label])
        row.alignment = .centerY
        row.heightAnchor.constraint(equalToConstant: 48).isActive = true
        row.setAccessibilityIdentifier("board.task.row")
        return row
    }

    private func renderMeetings(_ s: BoardViewState) {
        func t(_ k: String) -> String { BoardL10n.text(k, lang: s.lang) }
        meetingsHeader.stringValue = t("meetings.header")
        meetingsCount.stringValue = s.loaded && s.meetingsReason == nil ? " \(s.meetings.count) " : ""
        for v in meetingRows.arrangedSubviews { meetingRows.removeArrangedSubview(v); v.removeFromSuperview() }
        guard s.loaded else { return }
        if let reason = s.meetingsReason {
            let key = BoardL10n.dictionaries[BoardL10n.fallbackLanguage]?["meetings.reason.\(reason)"] != nil
                ? "meetings.reason.\(reason)" : "meetings.reason.calendar_error"
            let l = boardLabel(t(key), size: 12, color: BoardTheme.ink2)
            wrap(l, width: CGFloat(s.config.meetingsWidth) - 28)
            meetingRows.addArrangedSubview(boardStack(.vertical, insets: NSEdgeInsets(top: 6, left: 14, bottom: 10, right: 14), views: [l]))
            return
        }
        if s.meetings.isEmpty {
            meetingRows.addArrangedSubview(boardStack(.vertical, insets: NSEdgeInsets(top: 6, left: 14, bottom: 10, right: 14),
                                                      views: [boardLabel(t("meetings.empty"), size: 12, color: BoardTheme.ink2)]))
            return
        }
        let highlight = BoardList.highlightedMeetingID(s.meetings, now: s.now)
        for m in s.meetings {
            meetingRows.addArrangedSubview(boardMeetingRow(m, highlighted: m.id == highlight,
                                                      past: BoardList.isPast(m, now: s.now), lang: lang,
                                                      target: self, action: #selector(joinTapped(_:))))
        }
    }

    private func wrap(_ l: NSTextField, width: CGFloat) {
        l.maximumNumberOfLines = 0
        l.lineBreakMode = .byWordWrapping
        l.preferredMaxLayoutWidth = max(width, 80)
    }

    // MARK: действия

    @objc private func micTapped() { onVoiceToggle?() }
    @objc private func manualTapped() { onManualOpen?() }
    @objc private func closeTapped() { onClose?() }
    @objc private func voiceCancelTapped() { onVoiceCancel?() }
    @objc private func undoTapped() { onUndo?() }
    @objc private func moreTapped() { onOpenMore?() }
    @objc private func formCancelTapped() { onFormCancel?() }
    @objc private func callOtherTapped() {
        if case .pick? = state?.call { onCallPickCancel?() } else { onCallOther?() }
    }
    @objc private func callNoTapped() { onCallNo?() }
    @objc private func callChangeTapped() { onCallChange?() }
    @objc private func callYesTapped() {
        if case .pick? = state?.call {
            if let code = callPopup.selectedItem?.representedObject as? String { onCallPick?(code) }
        } else { onCallYes?() }
    }

    @objc private func checkTapped(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue else { return }
        onToggleTask?(id)
    }

    @objc private func joinTapped(_ sender: NSButton) {
        guard let url = sender.identifier?.rawValue else { return }
        onJoin?(url)
    }

    @objc private func formCreateTapped() {
        let title = formTitle.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else {
            formError.stringValue = BoardL10n.text("form.err.title", lang: lang)
            formError.isHidden = false
            window.makeFirstResponder(formTitle)
            return
        }
        let country = formCountry.selectedItem?.representedObject as? String
        onFormSubmit?(title, formDescription.stringValue, country, BoardDay.ymd(formDue.dateValue))
    }

    @objc private func gearTapped() {
        let menu = NSMenu()
        let item = NSMenuItem(title: BoardL10n.text("settings.meetings", lang: lang), action: #selector(meetingsToggled), keyEquivalent: "")
        item.target = self
        item.state = (state?.showMeetings ?? true) ? .on : .off
        menu.addItem(item)
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: gearButton.bounds.height + 2), in: gearButton)
    }

    @objc private func meetingsToggled() { onMeetingsToggle?(!(state?.showMeetings ?? true)) }
}

/// Многострочная подпись, которая сама узнаёт свою ширину: высота по переносу без заранее
/// известной ширины столбца.
final class FitWidthLabel: NSTextField {
    override func layout() {
        super.layout()
        if abs(preferredMaxLayoutWidth - bounds.width) > 0.5 {
            preferredMaxLayoutWidth = bounds.width
            invalidateIntrinsicContentSize()
        }
    }
}
