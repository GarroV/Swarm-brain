import XCTest
@testable import RecorderKit

// Словарь строк доски. Главное: ключ без перевода на одном из языков — это дыра в экране,
// которую в живом прогоне заметишь только на втором языке.
final class BoardL10nTests: XCTestCase {
    func testEveryKeyExistsInEveryLanguage() {
        let all = Set(BoardL10n.dictionaries.values.flatMap { $0.keys })
        for (lang, dict) in BoardL10n.dictionaries {
            XCTAssertEqual(Set(dict.keys), all, "в словаре \(lang) не хватает: \(all.subtracting(dict.keys).sorted())")
            for (k, v) in dict { XCTAssertFalse(v.isEmpty, "\(lang).\(k) пустой") }
        }
    }

    func testFormatPlaceholdersMatchAcrossLanguages() {
        func placeholders(_ s: String) -> [String] {
            ["%d", "%@"].flatMap { p in s.components(separatedBy: p).dropFirst().map { _ in p } }.sorted()
        }
        let fallback = BoardL10n.dictionaries[BoardL10n.fallbackLanguage]!
        for (language, dictionary) in BoardL10n.dictionaries {
            for (key, value) in fallback {
                XCTAssertEqual(placeholders(dictionary[key] ?? ""), placeholders(value), "\(language).\(key)")
            }
        }
    }

    func testLanguageChoice() {
        XCTAssertEqual(BoardL10n.language(preferred: ["ru-RS", "en"]), "ru")
        XCTAssertEqual(BoardL10n.language(preferred: ["ru"]), "ru")
        XCTAssertEqual(BoardL10n.language(preferred: ["en-US"]), "en")
        XCTAssertEqual(BoardL10n.language(preferred: ["sl-SI"]), "en", "языка нет в словарях — английский")
        XCTAssertEqual(BoardL10n.language(preferred: []), "en")
    }

    func testRecorderNoticesAreLocalizedAndFormatted() {
        XCTAssertEqual(BoardL10n.format("notice.update.upToDate.body", lang: "en", 66), "Build 66 — nothing to update.")
        XCTAssertEqual(BoardL10n.format("notice.update.upToDate.body", lang: "ru", 66), "Сборка 66 — обновлять нечего.")
        XCTAssertEqual(BoardL10n.text("notice.uploaded.title", lang: "en"), "Recording sent")
    }

    func testFallbackAndFormat() {
        XCTAssertEqual(BoardL10n.text("tasks.empty", lang: "sl"), "All clear for today")
        XCTAssertEqual(BoardL10n.text("no.such.key", lang: "ru"), "no.such.key")
        XCTAssertEqual(BoardL10n.format("tasks.more", lang: "ru", 4), "ещё 4 → открыть в Swarm")
        XCTAssertEqual(BoardL10n.format("card.heard", lang: "en", "по Словении"), "Heard: по Словении")
    }

    func testCountryNames() {
        XCTAssertEqual(BoardCountries.name("SI", lang: "ru"), "Словения")
        XCTAssertEqual(BoardCountries.name("si", lang: "en"), "Slovenia")
        XCTAssertEqual(BoardCountries.name("ZZ", lang: "en"), "ZZ")
    }
}
