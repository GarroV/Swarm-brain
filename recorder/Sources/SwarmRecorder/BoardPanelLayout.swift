import AppKit
import RecorderKit

extension BoardPanel {
    private var visibleScreen: CGRect {
        if let frame = anchor?(), let screen = NSScreen.screens.first(where: { $0.frame.intersects(frame) }) {
            return screen.visibleFrame
        }
        return window.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1440, height: 900)
    }
    func fit() {
        guard let state, !morphing, !interactionWindow.inLiveResize else { return }
        let screen = visibleScreen
        let saved = UserDefaults.standard.object(forKey: Self.widthKey) as? Double
        let width = BoardPanelSizing.width(saved: saved.map { CGFloat($0) }, configured: CGFloat(state.config.panelWidth), screen: screen)
        programmaticFrame = true
        defer { programmaticFrame = false }
        // Establish the real column widths before measuring wrapping labels.
        window.setContentSize(NSSize(width: width, height: window.frame.height))
        surfaceContent.setFrameSize(NSSize(width: width, height: window.frame.height))
        root.layoutSubtreeIfNeeded()
        let headerHeight = root.fittingSize.height - viewport.currentHeight
        let limit = BoardPanelSizing.height(content: .greatestFiniteMagnitude, screen: screen)
        viewport.fit(maxHeight: limit - headerHeight)
        root.layoutSubtreeIfNeeded()
        let height = min(limit, headerHeight + viewport.currentHeight)
        let size = NSSize(width: width, height: height)
        let current = window.frame
        let origin = anchoredOrigin(size: size) ?? NSPoint(
            x: min(max(current.minX, screen.minX), max(screen.minX, screen.maxX - width)),
            y: min(max(current.maxY - height, screen.minY), max(screen.minY, screen.maxY - height)))
        window.contentMinSize = NSSize(width: min(Self.minWidth, screen.width - 32), height: 200)
        window.contentMaxSize = NSSize(width: min(Self.maxWidth, screen.width - 32), height: limit)
        window.setFrame(NSRect(origin: origin, size: size), display: true)
        surfaceHost?.resize(size, for: .board)
        lastConfigWidth = state.config.panelWidth
    }
}
