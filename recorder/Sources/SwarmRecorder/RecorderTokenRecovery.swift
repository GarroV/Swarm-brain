import AppKit
import RecorderKit

enum RecorderTokenRecovery {
    /// An auth failure must expose recovery without replacing the active recording controls.
    static func append(to menu: NSMenu, needed: Bool, target: AnyObject, issue: Selector, paste: Selector) {
        guard needed, !menu.items.contains(where: { $0.action == paste }) else { return }
        for (key, action) in [("recorder.menu.newToken", issue), ("recorder.menu.updateToken", paste)] {
            let item = NSMenuItem(title: recorderText(key), action: action, keyEquivalent: "")
            item.target = target
            menu.addItem(item)
        }
    }
}
