import XCTest
@testable import RecorderKit

final class ScriptGateTests: XCTestCase {
    func testCallDuringRunningCallIsSkipped() {
        let gate = ScriptGate()
        var nestedRan = false
        var nestedResult: Int? = 0
        let outer = gate.run { () -> Int in
            nestedResult = gate.run { () -> Int in nestedRan = true; return 2 }
            return 1
        }
        XCTAssertEqual(outer, 1)
        XCTAssertNil(nestedResult)
        XCTAssertFalse(nestedRan)
    }

    func testGateOpensAgainAfterCallReturns() {
        let gate = ScriptGate()
        XCTAssertEqual(gate.run { 1 }, 1)
        XCTAssertEqual(gate.run { 2 }, 2)
    }
}
