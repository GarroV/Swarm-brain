import XCTest

// Сторож i18n рекордера (#1061): новый русский литерал в UI-коде SwarmRecorder вне словарей —
// красный тест. Тексты для человека идут через `recorderText`/`BoardL10n`; логи, NSLog,
// fatalError и комментарии — не UI и не считаются; файлы проверок и самотестов тоже.
//
// Долг заморожен храповиком: у файла с русскими литералами на момент ввода сторожа записан
// потолок. Литералов стало больше — тест красный; стало меньше — тест просит снизить потолок,
// чтобы долг не мог вернуться. Новый файл с русским литералом — потолок 0, то есть красный.
final class UiLiteralGuardTests: XCTestCase {
    // Файл → сколько строк с русским UI-литералом допустимо (долг, который нужно перевести).
    static let debtCeiling: [String: Int] = [
        "AppDelegate+MeetingJoin.swift": 1,
        "AppDelegate.swift": 37,
        "BrowserRoom.swift": 2,
        "CallReminderTracker.swift": 7,
        "LiveNotesPanel.swift": 15,
        "RecorderWidget.swift": 14,
        "RecorderWidgetChoice.swift": 7,
        "SystemAudioCapturer.swift": 3,
        "UploadQueue.swift": 2,
        "main.swift": 25,
    ]

    private static let sourcesDirectory: URL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Sources/SwarmRecorder")

    private static let nonUiMarkers = ["log(", "dbg(", "NSLog(", "print(", "fatalError(", "assertionFailure("]

    private static func isChecksFile(_ name: String) -> Bool {
        ["Checks", "SelfTest", "Probe"].contains { name.contains($0) }
    }

    /// Строки файла, где есть строковый литерал с кириллицей вне комментария и вне логов.
    static func uiLiteralLines(in source: String) -> [Int] {
        let cyrillicInString = try! NSRegularExpression(pattern: "\"[^\"\\n]*[А-Яа-яЁё][^\"\\n]*\"")
        var found: [Int] = []
        var inBlockComment = false
        for (index, raw) in source.components(separatedBy: "\n").enumerated() {
            var line = raw
            if inBlockComment {
                guard let end = line.range(of: "*/") else { continue }
                line = String(line[end.upperBound...]); inBlockComment = false
            }
            if let start = line.range(of: "/*"), line.range(of: "*/", range: start.upperBound..<line.endIndex) == nil {
                inBlockComment = true; line = String(line[..<start.lowerBound])
            }
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("//") || trimmed.hasPrefix("///") { continue }
            if nonUiMarkers.contains(where: { line.contains($0) }) { continue }
            let range = NSRange(line.startIndex..., in: line)
            if cyrillicInString.firstMatch(in: line, range: range) != nil { found.append(index + 1) }
        }
        return found
    }

    func testNoNewRussianUiLiteralsOutsideDictionaries() throws {
        let files = try FileManager.default.contentsOfDirectory(atPath: Self.sourcesDirectory.path)
            .filter { $0.hasSuffix(".swift") && !Self.isChecksFile($0) }.sorted()
        XCTAssertFalse(files.isEmpty, "не нашёл исходники рекордера в \(Self.sourcesDirectory.path)")
        for name in files {
            let text = try String(contentsOf: Self.sourcesDirectory.appendingPathComponent(name), encoding: .utf8)
            let lines = Self.uiLiteralLines(in: text)
            let ceiling = Self.debtCeiling[name] ?? 0
            XCTAssertLessThanOrEqual(lines.count, ceiling,
                "\(name): русский UI-литерал вне словаря, строки \(lines). Заведи ключ в RecorderMenuStrings (RU+EN) и бери recorderText(…)")
            XCTAssertGreaterThanOrEqual(lines.count, ceiling,
                "\(name): долг уменьшился до \(lines.count) — снизь потолок в debtCeiling (сейчас \(ceiling))")
        }
    }

    // Сам сторож должен краснеть на подложенной строке и пропускать логи и комментарии.
    func testDetectorSeesPlantedLiteralAndIgnoresLogsAndComments() {
        let source = """
        // комментарий «по-русски»
        Diagnostics.shared.log("лог по-русски")
        NSLog("SwarmRecorder: ошибка")
        let ok = recorderText("notice.uploaded.title")
        let bad = "Запись отправлена"
        /* блок
           "тоже комментарий по-русски" */
        """
        XCTAssertEqual(Self.uiLiteralLines(in: source), [5])
    }
}
