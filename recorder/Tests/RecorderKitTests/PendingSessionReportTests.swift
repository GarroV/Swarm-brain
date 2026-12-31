import XCTest
@testable import RecorderKit

// Отчёт о прошлой сессии не должен теряться ни из-за запоздавшего `.ips`, ни из-за сети (#2465).
final class PendingSessionReportTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 2_000_000)
    private func report(_ kind: String, at: Date? = nil) -> PendingSessionReport {
        PendingSessionReport(kind: kind, build: 42, detectedAt: at ?? t0, previousStartedAt: nil, lines: ["x"])
    }

    func testОборванСессияЖдётОтчётОПадении() {
        XCTAssertEqual(SessionReportPolicy.readiness(of: report("abnormal"), now: t0.addingTimeInterval(15),
                                                     crashReportFound: false), .waitForCrashReport)
    }

    func testОборванСессияУходитКакТолькоПоявилсяОтчёт() {
        XCTAssertEqual(SessionReportPolicy.readiness(of: report("abnormal"), now: t0.addingTimeInterval(15),
                                                     crashReportFound: true), .send)
    }

    func testОборванСессияУходитБезОтчётаПослеОжидания() {
        let late = t0.addingTimeInterval(SessionReportPolicy.crashWaitSeconds)
        XCTAssertEqual(SessionReportPolicy.readiness(of: report("abnormal"), now: late, crashReportFound: false), .send)
    }

    func testШтатнаяСессияНеЖдёт() {
        for kind in ["clean", "first_run"] {
            XCTAssertEqual(SessionReportPolicy.readiness(of: report(kind), now: t0, crashReportFound: false), .send)
        }
    }

    func testОтчётОПаденииПрикладываетсяТолькоКОборваннойСессии() {
        XCTAssertTrue(SessionReportPolicy.attachesCrashReport(report("abnormal")))
        for kind in ["clean", "first_run"] {
            XCTAssertFalse(SessionReportPolicy.attachesCrashReport(report(kind)))
        }
    }

    func testОтказКлиентаНеПовторяетсяКромеТаймаутаИЧастоты() {
        for status in [400, 401, 403, 404, 413] { XCTAssertFalse(SessionReportPolicy.shouldRetry(status: status), "\(status)") }
        for status in [0, 408, 429, 500, 502, 503] { XCTAssertTrue(SessionReportPolicy.shouldRetry(status: status), "\(status)") }
    }

    func testОтчётСтаршеТрёхСутокВыбрасывается() {
        let now = t0.addingTimeInterval(SessionReportPolicy.maxAgeSeconds + 10)
        let old = report("clean", at: t0)
        let fresh = report("clean", at: now.addingTimeInterval(-60))
        XCTAssertEqual(SessionReportPolicy.unexpired([old, fresh], now: now), [fresh])
        XCTAssertEqual(SessionReportPolicy.unexpired([old], now: t0.addingTimeInterval(SessionReportPolicy.maxAgeSeconds)), [old])
    }

    func testОчередьДержитПоследниеИВытесняетСтарые() {
        var queue: [PendingSessionReport] = []
        for i in 0..<(SessionReportPolicy.maxPending + 2) {
            queue = SessionReportPolicy.appending(report("abnormal", at: t0.addingTimeInterval(Double(i))), to: queue)
        }
        XCTAssertEqual(queue.count, SessionReportPolicy.maxPending)
        XCTAssertEqual(queue.first?.detectedAt, t0.addingTimeInterval(2))
    }

    func testОтчётПереживаетДиск() throws {
        let e = JSONEncoder(); e.dateEncodingStrategy = .iso8601
        let d = JSONDecoder(); d.dateDecodingStrategy = .iso8601
        let original = report("abnormal")
        let back = try d.decode([PendingSessionReport].self, from: e.encode([original]))
        XCTAssertEqual(back, [original])
    }
}
