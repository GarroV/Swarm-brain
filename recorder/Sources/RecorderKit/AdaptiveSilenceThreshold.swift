import Foundation

// Порог тишины для обрезки перед Whisper, подстраиваемый под шум дорожки (#1458).
//
// Абсолютный порог −30 dB молча выключал обрезку целиком, когда микрофон постоянно шумел выше
// него (фон, вентилятор, усиление): весь файл считался речью, и встреча оплачивалась почти вдвое.
// Здесь порог = max(базовый, пол шума + запас). Пол шума — 10-й перцентиль мощности окон: даже
// у говорящего без пауз самые тихие 10% окон — это шум, а не речь. На чистой записи пол ниже
// базового порога минус запас, и результат совпадает со старым.
//
// Ядро: ошибка тут — правдоподобно неверная оплата или потерянная речь, а не падение.
public enum AdaptiveSilenceThreshold {
    public static let baseDb: Float = -30
    // На сколько выше пола шума должна быть речь.
    public static let marginDb: Float = 10
    public static let floorPercentile: Double = 0.10
    // Цифровая тишина (нули) не уходит в −∞: иначе пол шума нельзя сравнивать и печатать.
    public static let minDb: Float = -120

    public struct Decision: Equatable {
        public let noiseFloorDb: Float
        public let thresholdDb: Float
        // true — порог поднят выше базового из-за шума.
        public var isRaised: Bool { thresholdDb > AdaptiveSilenceThreshold.baseDb }

        public init(noiseFloorDb: Float, thresholdDb: Float) {
            self.noiseFloorDb = noiseFloorDb
            self.thresholdDb = thresholdDb
        }
    }

    // meanSquares — средняя мощность (RMS²) по окнам анализа. Пусто → базовый порог.
    public static func decide(meanSquares: [Float], baseDb: Float = baseDb) -> Decision {
        guard !meanSquares.isEmpty else { return Decision(noiseFloorDb: minDb, thresholdDb: baseDb) }
        let levels = meanSquares.map(db(fromPower:)).sorted()
        let index = Int((Double(levels.count - 1) * floorPercentile).rounded(.down))
        let floor = levels[index]
        return Decision(noiseFloorDb: floor, thresholdDb: max(baseDb, floor + marginDb))
    }

    public static func db(fromPower power: Float) -> Float {
        guard power > 0 else { return minDb }
        return max(minDb, 10 * log10f(power))
    }

    // Порог в единицах мощности (RMS²) — им сравнивают окна без log в горячем цикле.
    public static func power(fromDb db: Float) -> Float { powf(10, db / 10) }
}
