import AppKit
import RecorderKit

func boardMeetingRow(_ m: BoardMeeting, highlighted: Bool, past: Bool, lang: String, target: AnyObject, action: Selector) -> NSView {
    let timeText: String
    if let d = m.start {
        let f = DateFormatter()
        f.locale = Locale(identifier: lang)
        f.dateFormat = "HH:mm"
        timeText = f.string(from: d)
    } else { timeText = "--:--" }
    let time = boardLabel(timeText, size: 12, color: highlighted ? BoardTheme.amber : BoardTheme.ink2, mono: true).hugText()
    time.setContentCompressionResistancePriority(.required, for: .horizontal)
    let title = FitWidthLabel(wrappingLabelWithString: m.title?.isEmpty == false ? m.title! : BoardL10n.text("meetings.untitled", lang: lang))
    title.font = BoardTheme.font(13)
    title.textColor = highlighted ? BoardTheme.amber : BoardTheme.ink
    title.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    title.toolTip = title.stringValue
    title.maximumNumberOfLines = 2
    title.heightAnchor.constraint(lessThanOrEqualToConstant: 34).isActive = true
    let textCol = NSStackView(views: [title])   // не FillStack: кнопка «Подключиться» остаётся по размеру текста
    textCol.orientation = .vertical
    textCol.spacing = 3
    textCol.alignment = .leading
    textCol.translatesAutoresizingMaskIntoConstraints = false
    title.translatesAutoresizingMaskIntoConstraints = false
    title.widthAnchor.constraint(equalTo: textCol.widthAnchor).isActive = true
    if highlighted, let url = m.joinURL, !url.isEmpty {
        let join = FlatButton(title: "", fill: BoardTheme.amber, hover: BoardTheme.amber.withAlphaComponent(0.85),
                              color: BoardTheme.amberInk, size: 11, weight: .semibold, radius: 6,
                              target: target, action: action)
        join.setTitle(BoardL10n.text("meetings.join", lang: lang), color: BoardTheme.amberInk, size: 11, weight: .semibold)
        join.identifier = NSUserInterfaceItemIdentifier(url)
        textCol.addArrangedSubview(join)
    }
    let row = paddedRow(spacing: 8, insets: NSEdgeInsets(top: 5, left: 14, bottom: 5, right: 12),
                        alignment: .top, views: [time, textCol])
    row.heightAnchor.constraint(greaterThanOrEqualToConstant: 36).isActive = true
    row.alphaValue = past ? 0.6 : 1
    return row
}
