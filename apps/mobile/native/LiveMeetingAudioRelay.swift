import Foundation

/// Sits between the microphone and speech recognition, so neither has to stop for the other.
///
/// Audio stays here until the recognizer has confirmed it. A recognizer that fails is replaced
/// and reads the unconfirmed audio again; a slow one catches up. The audio tap only ever takes a
/// short lock and never waits. Foundation only: `scripts/live-meeting-relay/Probe.swift` runs it.
final class LiveMeetingAudioRelay<Audio>: @unchecked Sendable {
  struct Chunk: @unchecked Sendable {
    let audio: Audio
    let start: Double
    let end: Double
  }

  /// One recognizer's place in the audio. It ends once a later reader replaces it.
  struct Reader: Sendable {
    fileprivate let relay: LiveMeetingAudioRelay
    fileprivate let id: Int

    func next() async -> Chunk? { await relay.next(id) }
  }

  private let lock = NSLock()
  private let capacity: Double
  private var chunks: [Chunk] = []
  /// Index of the first chunk the current reader has not taken.
  private var unread = 0
  private var confirmed: Double = 0
  private var readerId = 0
  private var waiter: CheckedContinuation<Chunk?, Never>?
  private var finished = false

  init(capacitySeconds: Double) { capacity = capacitySeconds }

  /// Returns false when audio no recognizer has read had to make room.
  func append(_ audio: Audio, start: Double, duration: Double) -> Bool {
    lock.lock()
    guard !finished else {
      lock.unlock()
      return true
    }
    let chunk = Chunk(audio: audio, start: start, end: start + duration)
    chunks.append(chunk)
    let waiting = waiter
    waiter = nil
    if waiting != nil { unread = chunks.count }
    var expired = 0
    while expired < chunks.count - 1, chunk.end - chunks[expired].start > capacity { expired += 1 }
    let lost = expired > unread
    if expired > 0 {
      chunks.removeFirst(expired)
      unread = max(0, unread - expired)
    }
    lock.unlock()
    waiting?.resume(returning: chunk)
    return !lost
  }

  /// Everything up to here is in the transcript and never needs to be recognized again.
  func confirm(through: Double) {
    lock.lock()
    defer { lock.unlock() }
    guard through > confirmed else { return }
    confirmed = through
    let done = chunks.prefix(unread).prefix { $0.end <= through }.count
    chunks.removeFirst(done)
    unread -= done
  }

  /// Hands the audio to a new recognizer. Without `replaying` it starts with the next live audio,
  /// which is the way out when the recognizer keeps failing on the retained part.
  func makeReader(replaying: Bool) -> Reader {
    lock.lock()
    readerId += 1
    let id = readerId
    let waiting = waiter
    waiter = nil
    if replaying {
      // A chunk reaching back into confirmed speech would overlap a finished sentence and
      // could repeat or replace it. It lasts less than a tenth of a second.
      let boundary = confirmed
      chunks.removeAll { $0.start < boundary - 0.001 }
    } else {
      chunks.removeAll()
    }
    unread = 0
    lock.unlock()
    waiting?.resume(returning: nil)
    return Reader(relay: self, id: id)
  }

  /// No more audio follows; the reader still receives what is left.
  func finish() {
    lock.lock()
    finished = true
    let waiting = waiter
    waiter = nil
    lock.unlock()
    waiting?.resume(returning: nil)
  }

  private func next(_ id: Int) async -> Chunk? {
    await withCheckedContinuation { continuation in
      lock.lock()
      guard id == readerId, waiter == nil else {
        lock.unlock()
        continuation.resume(returning: nil)
        return
      }
      if unread < chunks.count {
        let chunk = chunks[unread]
        unread += 1
        lock.unlock()
        continuation.resume(returning: chunk)
      } else if finished {
        lock.unlock()
        continuation.resume(returning: nil)
      } else {
        waiter = continuation
        lock.unlock()
      }
    }
  }
}
