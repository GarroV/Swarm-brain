import AppKit
import RecorderKit

extension AppDelegate {
    /// Both native join buttons use the same pending intent. Opening a browser never starts audio.
    func joinMeeting(_ url: URL?, identity: MeetingIdentity.Info? = nil) {
        meetAdmission.cancel()
        guard let url else { return }
        guard MeetAdmissionCoordinator.isEnabled else { _ = openJoinLink(url); return }
        var chosen = identity
        if chosen == nil, let room = MeetAdmission.room(from: url) {
            let events = liveCalendarEvents().filter { meeting in
                meeting.joinURL.flatMap { MeetAdmission.room(from: $0) } == room
            }
            if events.count == 1 { chosen = events[0] }
        }
        let handler = NSWorkspace.shared.urlForApplication(toOpen: url)
        let browser = handler.flatMap { Bundle(url: $0)?.bundleIdentifier }
        let waiting = browser != nil && meetAdmission.arm(url: url, identity: chosen, browser: browser)
        if !openJoinLink(waiting ? meetAdmission.preparedURL : url) { meetAdmission.cancel() }
        else if !waiting { Diagnostics.shared.log("JOIN admission unavailable; manual recording remains available") }
    }

    /// Open in the system browser. Log no address, account or room identifier.
    @discardableResult
    func openJoinLink(_ url: URL?) -> Bool {
        guard let url else {
            Diagnostics.shared.log("JOIN browser entry unavailable")
            return false
        }
        let handler = NSWorkspace.shared.urlForApplication(toOpen: url)
        let bundleID = handler.flatMap { Bundle(url: $0)?.bundleIdentifier }
        let running = bundleID.map { NSRunningApplication.runningApplications(withBundleIdentifier: $0).count } ?? 0
        let opened = NSWorkspace.shared.open(url)
        Diagnostics.shared.log("JOIN host=\(url.host ?? "?") open=\(opened ? "ok" : "ОТКАЗ") "
            + "обработчик=\(bundleID ?? "нет") экземпляров=\(running)")
        return opened
    }
}
