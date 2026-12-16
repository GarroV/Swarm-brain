import AppKit

enum WidgetHover {
    static func apply(to view: NSView, hovered: Bool, scale: CGFloat, offset: CGSize = .zero) {
        view.wantsLayer = true
        guard let layer = view.layer else { return }
        let reducedMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let factor: CGFloat = hovered && !reducedMotion ? scale : 1
        let pivot = CGPoint(x: layer.bounds.width * (0.5 - layer.anchorPoint.x),
                            y: layer.bounds.height * (0.5 - layer.anchorPoint.y))
        let shift = hovered && !reducedMotion ? offset : .zero
        var transform = CATransform3DMakeTranslation(pivot.x + shift.width, pivot.y + shift.height, 0)
        transform = CATransform3DScale(transform, factor, factor, 1)
        transform = CATransform3DTranslate(transform, -pivot.x, -pivot.y, 0)
        let previous = layer.presentation()?.transform ?? layer.transform
        CATransaction.begin(); CATransaction.setDisableActions(true)
        layer.transform = transform
        CATransaction.commit()
        guard !reducedMotion else { return }
        let animation = CABasicAnimation(keyPath: "transform")
        animation.fromValue = NSValue(caTransform3D: previous)
        animation.toValue = NSValue(caTransform3D: transform)
        animation.duration = 0.16
        animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.add(animation, forKey: "widget.hover")
    }
}
