import AppKit

/// A bounded board body. The bee and page navigation stay above the scroll area.
final class BoardViewport: NSScrollView {
    private final class Document: NSView { override var isFlipped: Bool { true } }
    private let document = Document()
    private let content: NSView
    private let documentHeight: NSLayoutConstraint

    init(content: NSView) {
        self.content = content
        documentHeight = document.heightAnchor.constraint(equalToConstant: 500)
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        drawsBackground = false
        hasVerticalScroller = true
        autohidesScrollers = true
        scrollerStyle = .overlay
        borderType = .noBorder
        document.translatesAutoresizingMaskIntoConstraints = false
        document.addSubview(content)
        documentView = document
        NSLayoutConstraint.activate([
            document.widthAnchor.constraint(equalTo: contentView.widthAnchor),
            documentHeight,
            content.leadingAnchor.constraint(equalTo: document.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: document.trailingAnchor),
            content.topAnchor.constraint(equalTo: document.topAnchor)
        ])
        let height = heightAnchor.constraint(equalToConstant: 500)
        height.isActive = true
        activeHeight = height
    }
    private var activeHeight: NSLayoutConstraint!
    required init?(coder: NSCoder) { nil }

    var currentHeight: CGFloat { activeHeight.constant }
    func fit(maxHeight: CGFloat) {
        content.layoutSubtreeIfNeeded()
        let natural = ceil(content.fittingSize.height)
        documentHeight.constant = natural
        activeHeight.constant = min(natural, max(1, maxHeight))
        document.layoutSubtreeIfNeeded()
    }
}
