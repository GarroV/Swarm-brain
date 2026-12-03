import Foundation

public enum BoardPanelSizing {
    public static func width(saved: CGFloat?, configured: CGFloat, screen: CGRect) -> CGFloat {
        let preferred = saved.flatMap { $0 >= 680 && $0.isFinite ? $0 : nil } ?? max(760, configured)
        return min(max(680, preferred), min(1060, max(1, screen.width - 32)))
    }
    public static func height(content: CGFloat, screen: CGRect) -> CGFloat {
        min(max(1, content), min(700, max(1, screen.height - 48)))
    }
}
