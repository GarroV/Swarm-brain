import Foundation

enum RecorderState: Equatable {
    case idle, recording, sending
    case noScreenRecording, noSystemAudio, noMic, offline, tokenExpired
    case error(String)

    /// Credentials repair authentication; capture, delivery and permission failures keep their state.
    var afterTokenRefresh: Self {
        if case .tokenExpired = self { return .idle }
        return self
    }

    var protectsActiveWork: Bool { self == .recording || self == .sending }
}
