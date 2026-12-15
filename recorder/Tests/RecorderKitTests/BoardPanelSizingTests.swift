import XCTest
@testable import RecorderKit

final class BoardPanelSizingTests: XCTestCase {
    private let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
    func testLegacyNarrowPreferenceIsRepaired() {
        XCTAssertEqual(BoardPanelSizing.width(saved: 380, configured: 720, screen: screen), 760)
    }
    func testValidUserWidthIsPreserved() {
        XCTAssertEqual(BoardPanelSizing.width(saved: 900, configured: 720, screen: screen), 900)
    }
    func testPanelFitsNarrowScreen() {
        XCTAssertEqual(BoardPanelSizing.width(saved: 900, configured: 720, screen: CGRect(x: 0, y: 0, width: 600, height: 700)), 568)
    }
    func testLongTaskListDoesNotMakeWindowTallerThanScreen() {
        XCTAssertEqual(BoardPanelSizing.height(content: 8000, screen: screen), 700)
        XCTAssertEqual(BoardPanelSizing.height(content: 8000, screen: CGRect(x: 0, y: 0, width: 900, height: 500)), 452)
    }
}
