import AppKit
import RecorderKit

extension RecorderWidget {
    func choiceRow(_ c: Choice, index: Int) -> NSView {
        let title = NSTextField(wrappingLabelWithString: c.notice.title)
        title.font = .systemFont(ofSize: 12, weight: .semibold)
        title.textColor = NSColor(white: 1, alpha: 0.95)
        title.lineBreakMode = .byWordWrapping
        title.maximumNumberOfLines = 2
        title.toolTip = c.notice.title
        let when = NSTextField(labelWithString: c.notice.subtitle)
        when.font = .systemFont(ofSize: 11, weight: .regular)
        when.textColor = NSColor(white: 1, alpha: 0.55)
        when.lineBreakMode = .byTruncatingTail
        when.isHidden = c.notice.subtitle.isEmpty
        for label in [title, when] {
            label.translatesAutoresizingMaskIntoConstraints = false
            label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        }
        let join = NSButton()
        textButton(join, title: "Подключиться", filled: true, action: #selector(joinChoiceAction(_:)))
        join.tag = index
        join.isEnabled = c.canJoin
        join.toolTip = "Откроет «\(c.notice.title)» и включит запись"
        join.setAccessibilityIdentifier("choice.join.\(index)")
        join.setAccessibilityLabel("Подключиться: \(c.notice.title)")
        let record = NSButton()
        textButton(record, title: "Записать", filled: false, action: #selector(recordChoiceAction(_:)))
        record.tag = index
        record.setAccessibilityIdentifier("choice.record.\(index)")
        record.setAccessibilityLabel("Записать: \(c.notice.title)")
        let invite = NSButton()
        textButton(invite, title: "Позвать бота", filled: false, action: #selector(inviteAction(_:)))
        invite.tag = index
        invite.setAccessibilityIdentifier("choice.invite.\(index)")
        invite.setAccessibilityLabel("Позвать бота: \(c.notice.title)")
        configInvite(invite, c.missed)
        let failure = NSTextField(wrappingLabelWithString: "")
        styleFailure(failure)
        configFailure(failure, c.missed)
        let buttons = NSStackView(views: [join, record, invite])
        buttons.orientation = .horizontal
        buttons.spacing = 6
        let row = NSStackView(views: [title, when, buttons, failure])
        row.orientation = .vertical
        row.alignment = .leading
        row.spacing = 6
        title.widthAnchor.constraint(equalTo: row.widthAnchor).isActive = true
        when.widthAnchor.constraint(equalTo: row.widthAnchor).isActive = true
        row.edgeInsets = NSEdgeInsets(top: 0, left: 0, bottom: 8, right: 0)
        return row
    }

}
