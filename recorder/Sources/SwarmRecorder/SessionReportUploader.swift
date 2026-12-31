import Foundation
import RecorderKit

// Отправка отчётов о прошлых сессиях (#2465). Повторяется на каждой плановой выгрузке, пока сервер
// не примет: `.ips` ищется заново при каждой попытке, потому что macOS пишет его позже, чем
// рекордер перезапускается. Политика «когда слать» — RecorderKit/PendingSessionReport.swift.
enum SessionReportUploader {
    private static let lock = NSLock()
    private static var isFlushing = false

    private static func claimFlush() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if isFlushing { return false }
        isFlushing = true
        return true
    }

    private static func releaseFlush() {
        lock.lock(); isFlushing = false; lock.unlock()
    }

    static func flush(config: SwarmConfig) {
        let diag = Diagnostics.shared
        let now = Date()
        let ready: [(report: PendingSessionReport, crash: String?)] = diag.pendingSessionReports().compactMap { report in
            let found = SessionReportPolicy.attachesCrashReport(report) ? diag.crashReports(since: report.previousStartedAt) : []
            guard SessionReportPolicy.readiness(of: report, now: now, crashReportFound: !found.isEmpty) == .send
            else { return nil }
            return (report, found.last.flatMap { diag.crashSummary($0) })
        }
        guard !ready.isEmpty, claimFlush() else { return }
        Task {
            defer { releaseFlush() }
            for item in ready {
                let status = await SwarmClient(config: config).uploadDiagnostics(
                    kind: "session_\(item.report.kind)", build: item.report.build,
                    lines: item.report.lines, crash: item.crash)
                guard status == 200 else {
                    if SessionReportPolicy.shouldRetry(status: status) {
                        diag.log("DIAG отчёт о прошлой сессии не ушёл: HTTP \(status), повторю на следующей выгрузке")
                        return
                    }
                    diag.log("DIAG отчёт о прошлой сессии отклонён: HTTP \(status), повтора не будет")
                    diag.removeSessionReport(detectedAt: item.report.detectedAt)
                    continue
                }
                diag.removeSessionReport(detectedAt: item.report.detectedAt)
            }
        }
    }
}
