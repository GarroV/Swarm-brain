import XCTest
@testable import RecorderKit

final class MeetAdmissionTests: XCTestCase {
    private let room = "abc-defg-hij"
    private let now: Double = 1_000_000
    private let document = UUID().uuidString

    private func event(_ intent: MeetAdmission.Pending, _ phase: MeetAdmission.Phase,
                       at: Double, document: String? = nil, room: String? = nil, nonce: String? = nil)
        -> MeetAdmission.Observation {
        .init(nonce: nonce ?? intent.nonce, room: room ?? intent.room, state: phase,
              document: document ?? self.document, observedAt: at, documentStartedAt: intent.createdAt)
    }

    func testLobbyAndWaitingCannotStartEvenWithRepeatedEvents() {
        var gate = MeetAdmission()
        let intent = gate.arm(room: room, now: now)
        for (index, phase) in [MeetAdmission.Phase.lobby, .waiting, .unknown, .left].enumerated() {
            let time = now + Double(index) * 500
            XCTAssertFalse(gate.observe(event(intent, phase, at: time), now: time))
        }
        XCTAssertNotNil(gate.pending)
    }

    func testFreshAdmissionRequiresTwoSamplesAndStartsOnlyOnce() {
        var gate = MeetAdmission()
        let intent = gate.arm(room: room, now: now)
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now), now: now))
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now + 100), now: now + 100))
        XCTAssertTrue(gate.observe(event(intent, .joined, at: now + 400), now: now + 400))
        XCTAssertNil(gate.pending)
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now + 900), now: now + 900))
    }

    func testForeignRoomOrOldIntentCannotAuthorizeRecording() {
        var gate = MeetAdmission()
        let old = gate.arm(room: room, now: now)
        let current = gate.arm(room: room, now: now + 500)
        XCTAssertFalse(gate.observe(event(old, .joined, at: now + 1_000), now: now + 1_000))
        XCTAssertFalse(gate.observe(event(current, .joined, at: now + 1_000, room: "xyz-uvwx-rst"), now: now + 1_000))
        XCTAssertFalse(gate.observe(event(current, .joined, at: now + 1_500), now: now + 1_500))
        XCTAssertTrue(gate.observe(event(current, .joined, at: now + 2_000), now: now + 2_000))
    }

    func testStaleFutureAndPreIntentEventsAreRejected() {
        var gate = MeetAdmission()
        let intent = gate.arm(room: room, now: now)
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now - 1), now: now))
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now), now: now + 6_000))
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now + 3_000), now: now))
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now + 100, document: "invalid"), now: now + 100))
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now + 500), now: now + 500))
    }

    func testInterveningLobbyAndDocumentChangeRequireNewConfirmation() {
        var gate = MeetAdmission()
        let intent = gate.arm(room: room, now: now)
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now), now: now))
        XCTAssertFalse(gate.observe(event(intent, .waiting, at: now + 500), now: now + 500))
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now + 1_000), now: now + 1_000))
        let reloaded = UUID().uuidString
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now + 1_500, document: reloaded), now: now + 1_500))
        XCTAssertTrue(gate.observe(event(intent, .joined, at: now + 2_000, document: reloaded), now: now + 2_000))
    }

    func testManualCancellationAndTimeoutNeverStart() {
        var gate = MeetAdmission()
        let intent = gate.arm(room: room, now: now)
        gate.cancel()
        XCTAssertFalse(gate.observe(event(intent, .joined, at: now + 500), now: now + 500))
        let next = gate.arm(room: room, now: now)
        XCTAssertFalse(gate.observe(event(next, .joined, at: next.expiresAt), now: next.expiresAt))
        XCTAssertNil(gate.pending)
    }

    func testPreviouslyOpenDocumentCannotStartTheNewJoin() {
        var gate = MeetAdmission()
        let intent = gate.arm(room: room, now: now)
        for delay in [500.0, 1_000.0] {
            let old = MeetAdmission.Observation(nonce: intent.nonce, room: room, state: .joined,
                document: document, observedAt: now + delay, documentStartedAt: now - 10_000)
            XCTAssertFalse(gate.observe(old, now: now + delay))
        }
        XCTAssertNotNil(gate.pending)
    }

    func testExactRoomAndExistingWorkAccountRedirect() throws {
        let direct = try XCTUnwrap(URL(string: "https://meet.google.com/\(room)?authuser=work%40example.com"))
        XCTAssertEqual(MeetAdmission.room(from: direct), room)
        var entry = URLComponents(string: "https://accounts.google.com/AccountChooser")!
        entry.queryItems = [.init(name: "continue", value: direct.absoluteString)]
        XCTAssertEqual(MeetAdmission.room(from: entry.url!), room)
        for raw in ["https://meet.google.com.evil.test/\(room)", "https://evil.test/\(room)",
                    "http://meet.google.com/\(room)", "https://meet.google.com/lookup/abc",
                    "https://meet.google.com/\(room)/other", "https://meet.google.com:8443/\(room)"] {
            XCTAssertNil(MeetAdmission.room(from: try XCTUnwrap(URL(string: raw))))
        }
    }

    func testTaggedRedirectPreservesWorkAccountAndTargetsOnlyTheOpenedDocument() throws {
        let nonce = UUID().uuidString
        let direct = URL(string: "https://meet.google.com/\(room)?authuser=work%40example.com#old-option=1")!
        var entry = URLComponents(string: "https://accounts.google.com/AccountChooser")!
        entry.queryItems = [.init(name: "Email", value: "work@example.com"),
                            .init(name: "continue", value: direct.absoluteString)]
        let tagged = try XCTUnwrap(MeetAdmission.taggedURL(entry.url!, nonce: nonce))
        let query = try XCTUnwrap(URLComponents(url: tagged, resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(query.first { $0.name == "Email" }?.value, "work@example.com")
        let target = try XCTUnwrap(query.first { $0.name == "continue" }?.value.flatMap(URL.init(string:)))
        XCTAssertEqual(MeetAdmission.room(from: target), room)
        XCTAssertTrue(target.fragment?.contains("bumblebee-join=\(nonce)") == true)
        XCTAssertTrue(target.fragment?.contains("old-option=1") == true)
        XCTAssertEqual(URLComponents(url: target, resolvingAgainstBaseURL: false)?.queryItems?.first?.value,
                       "work@example.com")
        let renewed = try XCTUnwrap(MeetAdmission.taggedURL(target, nonce: UUID().uuidString))
        XCTAssertFalse(renewed.fragment?.contains(nonce) == true)
        XCTAssertNil(MeetAdmission.taggedURL(direct, nonce: "invalid"))
        XCTAssertNil(MeetAdmission.taggedURL(URL(string: "https://evil.test/\(room)")!, nonce: nonce))
        let aliasEntry = URL(string: "https://accounts.google.com/AccountChooser?Email=work%2Bmeet%40example.com&continue=https%3A%2F%2Fmeet.google.com%2F\(room)")!
        let aliasTagged = try XCTUnwrap(MeetAdmission.taggedURL(aliasEntry, nonce: nonce))
        XCTAssertTrue(URLComponents(url: aliasTagged, resolvingAgainstBaseURL: false)?.percentEncodedQuery?
            .contains("Email=work%2Bmeet%40example.com") == true, "encoded account must not become form-decoded plus/space")
    }
}
