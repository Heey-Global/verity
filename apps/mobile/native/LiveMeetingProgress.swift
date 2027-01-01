import AVFoundation
import Foundation

// The audio tap never waits for the main actor or for disk/network work.
final class LiveMeetingProgress: @unchecked Sendable {
  private let lock = NSLock()
  private var seconds: Double = 0
  private var lastAudio: Date?

  func capture(frames: UInt32, sampleRate: Double) -> Double {
    lock.lock()
    defer { lock.unlock() }
    let start = seconds
    seconds += Double(frames) / sampleRate
    lastAudio = Date()
    return start
  }

  func snapshot() -> (seconds: Double, lastAudio: Date?) {
    lock.lock()
    defer { lock.unlock() }
    return (seconds, lastAudio)
  }

  /// Whether new audio arrives in time. An engine can start without delivering any.
  func audioArrives(within limit: Double) async -> Bool {
    let before = snapshot().seconds
    let deadline = Date().addingTimeInterval(limit)
    while !Task.isCancelled, Date() < deadline {
      try? await Task.sleep(for: .seconds(0.1))
      if snapshot().seconds > before { return true }
    }
    return false
  }
}

extension AVAudioPCMBuffer {
  /// The audio tap reuses its buffer after returning.
  func copied() -> AVAudioPCMBuffer? {
    guard let copy = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameLength),
      let source = floatChannelData, let target = copy.floatChannelData
    else { return nil }
    copy.frameLength = frameLength
    for channel in 0..<Int(format.channelCount) {
      target[channel].update(from: source[channel], count: Int(frameLength))
    }
    return copy
  }
}
