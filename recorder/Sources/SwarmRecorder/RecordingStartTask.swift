/// The recording-start operation owns UI state before and after capture suspension.
enum RecordingStartTask {
    @discardableResult
    static func run(_ operation: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        Task { @MainActor in await operation() }
    }
}
