import AppKit

/// Timestamped meeting note; the buffer and delivery remain in LiveNotesPanel.
func liveNoteRow(time: String, text: String) -> NSView {
    let rule = NSView(); rule.wantsLayer = true; rule.layer?.backgroundColor = BoardTheme.amber.cgColor
    rule.layer?.cornerRadius = 1; rule.translatesAutoresizingMaskIntoConstraints = false
    let chip = NSTextField(labelWithString: " \(time) ")
    chip.font = .monospacedSystemFont(ofSize: 10, weight: .semibold); chip.textColor = BoardTheme.amber
    chip.wantsLayer = true; chip.layer?.backgroundColor = BoardTheme.amberSoft.cgColor; chip.layer?.cornerRadius = 5
    chip.setContentHuggingPriority(.required, for: .horizontal)
    let label = NSTextField(wrappingLabelWithString: text)
    label.font = .systemFont(ofSize: 13, weight: .semibold); label.textColor = BoardTheme.ink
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
    return row
}
