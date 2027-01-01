import Foundation

/// Parts of a recording, in seconds, that never reached the transcript although later speech did.
struct LiveMeetingMissingAudio: Codable, Sendable {
  struct Part: Codable, Sendable, Equatable {
    var start: Double
    var end: Double
  }

  private(set) var parts: [Part] = []

  mutating func add(_ part: Part) {
    guard part.end > part.start else { return }
    var merged = part
    while let last = parts.last, merged.start <= last.end {
      merged = Part(start: min(last.start, merged.start), end: max(last.end, merged.end))
      parts.removeLast()
    }
    parts.append(merged)
  }

  /// What a saved piece of audio still holds that the transcript, complete up to `confirmed`, lacks.
  func unheard(from start: Double, to end: Double, confirmed: Double) -> [Part] {
    var result = LiveMeetingMissingAudio()
    for part in parts {
      result.add(Part(start: max(part.start, start), end: min(part.end, end, confirmed)))
    }
    result.add(Part(start: max(start, confirmed), end: end))
    return result.parts
  }
}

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
  /// End of the audio that had to make room before it was confirmed.
  private var expiredThrough: Double = 0
  private var missing = LiveMeetingMissingAudio()
  private var missingThrough: Double = 0
  /// Recognizers in a row that read audio and failed without confirming any of it.
  private var failedReaders = 0
  private var confirmedBefore: Double = 0
  private var readerRead = false
  private var readerExcused = false
  private static var readersPerAudio: Int { 3 }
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
    if waiting != nil {
      unread = chunks.count
      readerRead = true
    }
    var expired = 0
    while expired < chunks.count - 1, chunk.end - chunks[expired].start > capacity { expired += 1 }
    let lost = expired > unread
    if expired > 0 {
      expiredThrough = chunks[expired - 1].end
      if lost { missing.add(.init(start: chunks[unread].start, end: expiredThrough)) }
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

  /// The current recognizer's end says nothing about the audio: it never started, or ran for long.
  func excuseReader() {
    lock.lock()
    readerExcused = true
    lock.unlock()
  }

  /// Parts no recognizer will read anymore, each returned once.
  func takeMissing() -> [LiveMeetingMissingAudio.Part] {
    lock.lock()
    defer { lock.unlock() }
    let parts = missing.parts
    missing = LiveMeetingMissingAudio()
    return parts
  }

  /// Hands the unconfirmed audio to a new recognizer. Audio that several in a row failed on is
  /// given up, so that the recording continues with what is said from now on.
  func makeReader() -> Reader {
    lock.lock()
    readerId += 1
    let id = readerId
    let waiting = waiter
    waiter = nil
    if confirmed > confirmedBefore {
      failedReaders = 0
    } else if readerRead, !readerExcused {
      failedReaders += 1
    }
    confirmedBefore = confirmed
    readerRead = false
    readerExcused = false
    // A chunk reaching back into confirmed speech would overlap a finished sentence and
    // could repeat or replace it. It lasts less than a tenth of a second.
    let boundary = confirmed
    chunks.removeAll { $0.start < boundary - 0.001 }
    if failedReaders >= Self.readersPerAudio {
      failedReaders = 0
      expiredThrough = max(expiredThrough, chunks.last?.end ?? 0)
      chunks.removeAll()
    }
    // Silence is never confirmed, so a later failure must not report the same part again.
    missing.add(.init(start: max(confirmed, missingThrough), end: expiredThrough))
    missingThrough = expiredThrough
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
        readerRead = true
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
