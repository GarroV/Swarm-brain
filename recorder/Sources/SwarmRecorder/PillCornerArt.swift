import AppKit

/// A solid corner fitting whose broad head points down-left and follows the widget radius.
enum PillCornerArt {
    static func draw(in bounds: NSRect, highlighted: Bool) {
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        let scale = bounds.width / 28
        let transform = NSAffineTransform()
        transform.scaleX(by: scale, yBy: scale); transform.concat()
        let arrow = NSBezierPath()
        arrow.move(to: NSPoint(x: 11, y: 15))
        arrow.line(to: NSPoint(x: 7, y: 11)); arrow.line(to: NSPoint(x: 2, y: 23))
        arrow.line(to: NSPoint(x: 2, y: 18))
        arrow.curve(to: NSPoint(x: 18, y: 2), controlPoint1: NSPoint(x: 2, y: 9.16), controlPoint2: NSPoint(x: 9.16, y: 2))
        arrow.line(to: NSPoint(x: 23, y: 2)); arrow.line(to: NSPoint(x: 11, y: 7))
        arrow.line(to: NSPoint(x: 15, y: 11)); arrow.close()
        let light = NSColor(srgbRed: 1, green: highlighted ? 0.83 : 0.73, blue: 0.39, alpha: 1)
        let dark = NSColor(srgbRed: 0.68, green: 0.36, blue: 0.08, alpha: 1)
        NSGradient(starting: dark, ending: light)?.draw(in: arrow, angle: 45)
        let bevel = NSBezierPath()
        bevel.move(to: NSPoint(x: 2.8, y: 20)); bevel.line(to: NSPoint(x: 6.8, y: 10.2))
        bevel.line(to: NSPoint(x: 11.1, y: 14.4)); bevel.line(to: NSPoint(x: 14.4, y: 11.1))
        bevel.line(to: NSPoint(x: 10.2, y: 6.8)); bevel.line(to: NSPoint(x: 20, y: 2.8))
        bevel.lineWidth = 0.9; bevel.lineJoinStyle = .round
        light.withAlphaComponent(0.8).setStroke(); bevel.stroke()
        for point in [NSPoint(x: 3.6, y: 18.5), NSPoint(x: 18.5, y: 3.6)] {
            NSColor(srgbRed: 0.35, green: 0.19, blue: 0.04, alpha: 0.7).setFill()
            NSBezierPath(ovalIn: NSRect(x: point.x - 0.65, y: point.y - 0.65, width: 1.3, height: 1.3)).fill()
        }
    }
}
