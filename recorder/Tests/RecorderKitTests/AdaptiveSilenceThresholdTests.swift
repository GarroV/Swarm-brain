import XCTest
@testable import RecorderKit

// Ядро оплаты Whisper-минут (#1458): порог тишины подстраивается под шум дорожки.
final class AdaptiveSilenceThresholdTests: XCTestCase {
    private func power(_ db: Float) -> Float { AdaptiveSilenceThreshold.power(fromDb: db) }

    // 100 окон: `quiet` процентов — фон на уровне noiseDb, остальное — речь на speechDb.
    private func windows(quiet: Int, noiseDb: Float, speechDb: Float) -> [Float] {
        Array(repeating: power(noiseDb), count: quiet) + Array(repeating: power(speechDb), count: 100 - quiet)
    }

    func testЧистаяЗаписьОстаётсяНаБазовомПороге() {
        let d = AdaptiveSilenceThreshold.decide(meanSquares: windows(quiet: 80, noiseDb: -60, speechDb: -20))
        XCTAssertEqual(d.thresholdDb, -30, accuracy: 0.01)
        XCTAssertFalse(d.isRaised)
    }

    func testПостоянныйШумВышеПорогаПоднимаетПорог() {
        // Шум −28 dB: со старым порогом −30 весь файл — «речь». Теперь порог −18.
        let d = AdaptiveSilenceThreshold.decide(meanSquares: windows(quiet: 60, noiseDb: -28, speechDb: -10))
        XCTAssertEqual(d.noiseFloorDb, -28, accuracy: 0.01)
        XCTAssertEqual(d.thresholdDb, -18, accuracy: 0.01)
        XCTAssertTrue(d.isRaised)
    }

    func testТихийГоворящийНеТеряетсяПриЧистомФоне() {
        // Речь −24 dB при фоне −36: порог −26 (пол + запас), речь выше него.
        let d = AdaptiveSilenceThreshold.decide(meanSquares: windows(quiet: 50, noiseDb: -36, speechDb: -24))
        XCTAssertEqual(d.thresholdDb, -26, accuracy: 0.01)
        XCTAssertLessThan(d.thresholdDb, -24)
    }

    func testЦифроваяТишинаДаётПолМинусСтоВыше() {
        let d = AdaptiveSilenceThreshold.decide(meanSquares: Array(repeating: 0, count: 50))
        XCTAssertEqual(d.noiseFloorDb, AdaptiveSilenceThreshold.minDb)
        XCTAssertEqual(d.thresholdDb, -30, accuracy: 0.01)
    }

    func testПустойВходДаётБазовыйПорог() {
        XCTAssertEqual(AdaptiveSilenceThreshold.decide(meanSquares: []).thresholdDb, -30)
    }

    func testПорогНеНижеБазового() {
        let d = AdaptiveSilenceThreshold.decide(meanSquares: windows(quiet: 90, noiseDb: -80, speechDb: -10))
        XCTAssertGreaterThanOrEqual(d.thresholdDb, -30)
    }
}
