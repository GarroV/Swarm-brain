import XCTest
@testable import RecorderKit

final class PillDragTests: XCTestCase {
    func testClickAndHandJitterDoNotMoveWindow() {
        var drag = PillDrag(pointer: CGPoint(x: 20, y: 20), windowOrigin: CGPoint(x: 100, y: 100))
        XCTAssertNil(drag.windowOrigin(at: CGPoint(x: 22, y: 21)))
        XCTAssertFalse(drag.isDragging)
    }
    func testDragTracksScreenCoordinates() {
        var drag = PillDrag(pointer: CGPoint(x: 20, y: 20), windowOrigin: CGPoint(x: 100, y: 100))
        XCTAssertEqual(drag.windowOrigin(at: CGPoint(x: 70, y: -10)), CGPoint(x: 150, y: 70))
        XCTAssertTrue(drag.isDragging)
    }
    func testReturningToStartDoesNotDispatchClick() {
        var drag = PillDrag(pointer: .zero, windowOrigin: CGPoint(x: 100, y: 100))
        _ = drag.windowOrigin(at: CGPoint(x: 40, y: 0))
        XCTAssertEqual(drag.windowOrigin(at: .zero), CGPoint(x: 100, y: 100))
        XCTAssertTrue(drag.isDragging)
    }
    func testExpandedDragMovesCompactAnchorAndSurvivesCollapse() {
        let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let compact = CGRect(x: 1200, y: 650, width: 44, height: 44)
        let moved = PillDrag.movedAnchor(compact, by: CGSize(width: -300, height: -200), in: screen)
        XCTAssertEqual(moved.origin, CGPoint(x: 900, y: 450))
        let saved = WidgetPlacement.inset(of: moved, in: screen)
        XCTAssertEqual(WidgetPlacement.origin(savedInset: saved, size: compact.size, in: screen), moved.origin)
    }
    func testDraggingBeyondScreenKeepsBeeReachable() {
        let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let moved = PillDrag.movedAnchor(CGRect(x: 1200, y: 650, width: 44, height: 44),
                                         by: CGSize(width: 1000, height: 1000), in: screen)
        XCTAssertTrue(screen.contains(moved))
    }
    func testMoveAcrossMonitorsWithNegativeOrigin() {
        let screen = CGRect(x: -1920, y: 100, width: 1920, height: 1080)
        let moved = PillDrag.movedAnchor(CGRect(x: 100, y: 650, width: 44, height: 44),
                                         by: CGSize(width: -1000, height: 200), in: screen)
        XCTAssertEqual(moved.origin, CGPoint(x: -900, y: 850))
    }
}
