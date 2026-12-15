import AppKit
import RecorderKit

/// Receives authenticated local page observations; never treats an opened link or audio input as admission.
final class MeetAdmissionCoordinator {
    /// Experimental browser-assisted recording requires a separately verified, explicit opt-in.
    static let enabledKey = "BumblebeeMeetAdmissionEnabled"
    static var isEnabled: Bool { UserDefaults.standard.bool(forKey: enabledKey) }

    private(set) var preparedURL: URL?
    private var gate = MeetAdmission()
    private var identity: MeetingIdentity.Info?
    private var observer: NSObjectProtocol?
    private var timeout: Timer?
    private var readiness: Timer?
    private var lastObservation: Date?
    private var browserAvailable: Bool?
    private var noticeExpiresAt: Date?
    private var lastPhase: MeetAdmission.Phase?
    private let onAdmitted: (MeetingIdentity.Info?) -> Void
    private let showNotices: Bool
    private let noticeID = "meet-admission"
    private weak var widget: RecorderWidget?

    init(showNotices: Bool = true, widget: RecorderWidget? = nil, onAdmitted: @escaping (MeetingIdentity.Info?) -> Void) {
        self.showNotices = showNotices
        self.widget = widget
        self.onAdmitted = onAdmitted
        observer = DistributedNotificationCenter.default().addObserver(
            forName: MeetNativeHost.notification, object: nil, queue: .main
        ) { [weak self] note in self?.receive(note) }
    }

    @discardableResult
    func arm(url: URL, identity: MeetingIdentity.Info?, browser: String? = nil) -> Bool {
        cancel()
        guard let room = MeetAdmission.room(from: identity?.joinURL ?? url) else { return false }
        let pending = gate.arm(room: room, now: Date().timeIntervalSince1970 * 1_000, browser: browser)
        guard MeetAdmission.room(from: url) == room,
              let tagged = MeetAdmission.taggedURL(url, nonce: pending.nonce) else { cancel(); return false }
        preparedURL = tagged
        self.identity = identity ?? MeetingIdentity.Info(kind: .room, key: "meet:\(room)", title: nil,
            attendees: [], startISO: nil, endISO: nil, joinURL: url)
        do {
            let data = try JSONEncoder().encode(pending)
            try FileManager.default.createDirectory(at: MeetNativeHost.pendingURL.deletingLastPathComponent(),
                withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try FileManager.default.setAttributes([.posixPermissions: 0o700],
                ofItemAtPath: MeetNativeHost.pendingURL.deletingLastPathComponent().path)
            try data.write(to: MeetNativeHost.pendingURL, options: [.atomic])
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: MeetNativeHost.pendingURL.path)
        } catch {
            Diagnostics.shared.log("JOIN pending unavailable")
            cancel()
            return false
        }
        Diagnostics.shared.log("JOIN waiting for admission")
        noticeExpiresAt = Date().addingTimeInterval(300)
        showNotice(connected: nil)
        readiness = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            guard let self, Date().timeIntervalSince(self.lastObservation ?? .distantPast) > 5 else { return }
            if self.browserAvailable != false {
                self.browserAvailable = false
                self.showNotice(connected: false)
            }
        }
        timeout = Timer.scheduledTimer(withTimeInterval: 900, repeats: false) { [weak self] _ in
            self?.cancel()
            Diagnostics.shared.log("JOIN admission timed out; recording not started")
        }
        return true
    }

    func cancel() {
        let previous = gate.pending?.nonce
        gate.cancel(); identity = nil; preparedURL = nil
        timeout?.invalidate(); timeout = nil
        readiness?.invalidate(); readiness = nil
        lastObservation = nil; browserAvailable = nil; noticeExpiresAt = nil; lastPhase = nil
        if let previous, MeetNativeHost.storedPending()?.nonce == previous {
            try? FileManager.default.removeItem(at: MeetNativeHost.pendingURL)
        }
        RecorderNotices.shared.dismiss(id: noticeID)
        if let previous { widget?.clearAdmissionWaiting(id: previous) }
    }

    @discardableResult func renderWaiting() -> Bool {
        guard showNotices, widget != nil, gate.pending != nil,
              (noticeExpiresAt?.timeIntervalSinceNow ?? 0) > 0 else { return false }
        showNotice(connected: browserAvailable)
        return true
    }

    private func showNotice(connected: Bool?) {
        let remaining = noticeExpiresAt?.timeIntervalSinceNow ?? 0
        guard showNotices, gate.pending != nil, remaining > 0 else { return }
        let lang = BoardL10n.language()
        let title = BoardL10n.text("recorder.join.waiting", lang: lang)
        let key = connected.map { $0 ? "recorder.join.connected" : "recorder.join.connectBrowser" }
            ?? "recorder.join.waitingBody"
        let body = BoardL10n.text(key, lang: lang)
        if let widget, let pending = gate.pending {
            widget.showAdmissionWaiting(id: pending.nonce, title: title, body: body,
                onCancel: { [weak self] in self?.cancel() })
            return
        }
        RecorderNotices.shared.post(id: noticeID, title: title, body: body, lifetime: remaining,
            onUserDismiss: { [weak self] in self?.cancel() })
    }

    private func receive(_ note: Notification) {
        guard let text = note.userInfo?["json"] as? String, text.utf8.count <= 4_096,
              let data = text.data(using: .utf8), let pending = gate.pending else { return }
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              pending.browser == nil || json["browser"] as? String == pending.browser else { return }
        guard MeetNativeHost.storedPending()?.nonce == pending.nonce else { cancel(); return }
        guard let value = try? JSONDecoder().decode(MeetAdmission.Observation.self, from: data) else { return }
        let now = Date().timeIntervalSince1970 * 1_000
        guard gate.isCurrent(value, now: now) else { return }
        if lastPhase != value.state {
            lastPhase = value.state
            Diagnostics.shared.log("JOIN page phase=\(value.state.rawValue)")
        }
        lastObservation = Date()
        if browserAvailable != true { browserAvailable = true; showNotice(connected: true) }
        guard gate.observe(value, now: now) else { return }
        let chosen = identity
        if MeetNativeHost.storedPending()?.nonce == pending.nonce {
            try? FileManager.default.removeItem(at: MeetNativeHost.pendingURL)
        }
        cancel()
        Diagnostics.shared.log("JOIN admitted; starting recording")
        onAdmitted(chosen)
    }
}
