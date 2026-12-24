import Foundation

/// Не пускает второй AppleScript-вызов, пока предыдущий не вернулся (#479).
///
/// `NSAppleScript.executeAndReturnError` синхронный, но пока висит системный запрос на управление
/// браузером, он прокручивает цикл событий — и таймер опроса может выстрелить поверх неотвеченного
/// запроса, породив второй диалог. Вызов, пришедший во время первого, не выполняется: `run` отдаёт
/// `nil`, а вызывающий трактует это как «неизвестно» (так же, как отказ в доступе).
public final class ScriptGate: @unchecked Sendable {
    private let lock = NSLock()
    private var busy = false

    public init() {}

    /// Выполняет `body`, если предыдущий вызов завершён; иначе возвращает `nil` и `body` не трогает.
    public func run<T>(_ body: () -> T) -> T? {
        lock.lock()
        if busy {
            lock.unlock()
            return nil
        }
        busy = true
        lock.unlock()
        defer {
            lock.lock()
            busy = false
            lock.unlock()
        }
        return body()
    }
}
