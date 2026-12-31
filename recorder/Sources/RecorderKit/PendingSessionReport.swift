import Foundation

// Отчёт о прошлой сессии, который лежит на диске, пока сервер его не принял (#2465).
//
// Было: отчёт уходил один раз через 15 с после старта, а список падений читался в момент старта —
// через ~2 с после смерти процесса, когда ReportCrash ещё не записал `.ips`. Без сети отчёт
// (хвост журнала и падение) пропадал насовсем.
// Стало: отчёт сохраняется при старте, а уходит, когда есть падение или прошло достаточно времени
// на его появление; не принят сервером — повторяется на плановых выгрузках, пока не получит 200.
public struct PendingSessionReport: Codable, Equatable {
    public var kind: String                 // SessionVerdict.kind: first_run | clean | abnormal
    public var build: Int
    public var detectedAt: Date             // когда новый процесс увидел итог прошлой сессии
    public var previousStartedAt: Date?     // с этой даты ищем `.ips`
    public var lines: [String]              // хвост журнала на момент старта

    public init(kind: String, build: Int, detectedAt: Date, previousStartedAt: Date?, lines: [String]) {
        self.kind = kind; self.build = build; self.detectedAt = detectedAt
        self.previousStartedAt = previousStartedAt; self.lines = lines
    }
}

public enum SessionReportPolicy {
    // ReportCrash пишет `.ips` не сразу; ждём его не дольше этого.
    public static let crashWaitSeconds: TimeInterval = 180
    // Неотправленные отчёты не копятся без конца: новые вытесняют самые старые.
    public static let maxPending = 5
    // Срок хранения неотправленного отчёта — как хранение диагностики на сервере (3 суток):
    // более старый уже не нужен и при загрузке очереди выбрасывается.
    public static let maxAgeSeconds: TimeInterval = 3 * 86_400

    public enum Readiness: Equatable { case send, waitForCrashReport }

    // Отправлять ли отчёт сейчас. Для штатных итогов ждать нечего. Для оборванной сессии — ждём
    // `.ips` до crashWaitSeconds, потом шлём без него (его может и не быть: SIGKILL, память).
    public static func readiness(of report: PendingSessionReport, now: Date, crashReportFound: Bool) -> Readiness {
        guard report.kind == "abnormal" else { return .send }
        if crashReportFound { return .send }
        return now.timeIntervalSince(report.detectedAt) >= crashWaitSeconds ? .send : .waitForCrashReport
    }

    // Отчёт о падении macOS прикладывается только к оборванной сессии: у штатной и у первого
    // запуска падения нет, а `.ips` «с даты прошлого старта» относится уже к другой сессии.
    public static func attachesCrashReport(_ report: PendingSessionReport) -> Bool {
        report.kind == "abnormal"
    }

    // Отчёты не старше maxAgeSeconds.
    public static func unexpired(_ queue: [PendingSessionReport], now: Date) -> [PendingSessionReport] {
        queue.filter { now.timeIntervalSince($0.detectedAt) <= maxAgeSeconds }
    }

    // Повторять ли отправку после неудачи. Отказ клиента (4xx, кроме 408 «таймаут» и 429 «слишком
    // часто») от повтора не изменится — такой отчёт выбрасывается; сеть (0), 5xx, 408, 429 — повторяем.
    public static func shouldRetry(status: Int) -> Bool {
        guard (400..<500).contains(status) else { return true }
        return status == 408 || status == 429
    }

    // Добавить отчёт к очереди с потолком maxPending (старые выпадают первыми).
    public static func appending(_ report: PendingSessionReport, to queue: [PendingSessionReport]) -> [PendingSessionReport] {
        Array((queue + [report]).suffix(maxPending))
    }
}
