import AppKit

/// Header shares the bee's row; the meeting list uses the full width underneath.
final class RecorderOfferCard: NSView {
    private var preferredWidth: NSLayoutConstraint!
    private var headerLeading: NSLayoutConstraint!
    private var headerTrailing: NSLayoutConstraint!
    private var closeTrailing: NSLayoutConstraint!
    private var bodyBottom: NSLayoutConstraint!

    func configure(title: NSView, subtitle: NSView, body: NSView, close: NSView, accent: NSView) {
        let header = NSStackView(views: [title, subtitle])
        header.orientation = .vertical; header.alignment = .leading; header.spacing = 4
        header.translatesAutoresizingMaskIntoConstraints = false
        for view in [header, body, close, accent] { addSubview(view) }
        headerLeading = header.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16)
        headerTrailing = header.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -102)
        closeTrailing = close.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -76)
        bodyBottom = body.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -14)
        preferredWidth = widthAnchor.constraint(equalToConstant: 360)
        let bodyTop = body.topAnchor.constraint(equalTo: topAnchor, constant: 64)
        bodyTop.priority = .defaultLow
        NSLayoutConstraint.activate([
            preferredWidth, headerLeading, headerTrailing, closeTrailing, bodyBottom,
            header.topAnchor.constraint(equalTo: topAnchor, constant: 14),
            close.topAnchor.constraint(equalTo: topAnchor, constant: 14),
            bodyTop, body.topAnchor.constraint(greaterThanOrEqualTo: topAnchor, constant: 64),
            body.topAnchor.constraint(greaterThanOrEqualTo: header.bottomAnchor, constant: 12),
            body.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            body.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            accent.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 7),
            accent.topAnchor.constraint(equalTo: topAnchor, constant: 16)
        ])
        for label in [title, subtitle] {
            label.widthAnchor.constraint(equalTo: header.widthAnchor).isActive = true
        }
    }

    func fittedSize(width: CGFloat, beeOnRight: Bool = true, beeAtTop: Bool = true) -> NSSize {
        preferredWidth.constant = width
        headerLeading.constant = beeOnRight ? 16 : 78
        headerTrailing.constant = beeOnRight ? -102 : -44
        closeTrailing.constant = beeOnRight ? -76 : -16
        bodyBottom.constant = beeAtTop ? -14 : -70
        setFrameSize(NSSize(width: width, height: frame.height))
        layoutSubtreeIfNeeded()
        return NSSize(width: width, height: max(110, fittingSize.height))
    }
}
