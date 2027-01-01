import Foundation

enum LiveSTTError: LocalizedError {
  case unavailable(String)
  case alreadyRunning
  case microphoneDenied
  case audioFormat

  var errorDescription: String? {
    switch self {
    case .unavailable(let reason): return reason
    case .alreadyRunning: return "Another voice recording is active."
    case .microphoneDenied: return "Microphone access is required for speech recognition."
    case .audioFormat: return "The microphone format could not be converted for speech recognition."
    }
  }
}
