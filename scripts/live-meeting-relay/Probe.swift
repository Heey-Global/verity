import Foundation

/// Runs the audio relay of the meeting recorder without a microphone or recognizer.
/// Each chunk is its own number, so lost, repeated or reordered audio is visible.
@main
enum Probe {
  static var failures = 0

  static func expect(_ actual: [Int], _ expected: [Int], _ name: String) {
    if actual == expected { return }
    failures += 1
    print("FAIL \(name): expected \(expected), got \(actual)")
  }

  static func expect(_ condition: Bool, _ name: String) {
    if condition { return }
    failures += 1
    print("FAIL \(name)")
  }

  static func fill(_ relay: LiveMeetingAudioRelay<Int>, _ range: Range<Int>) -> Bool {
    range.reduce(true) { relay.append($1, start: Double($1), duration: 1) && $0 }
  }

  static func read(_ reader: LiveMeetingAudioRelay<Int>.Reader, _ count: Int) async -> [Int] {
    var result: [Int] = []
    while result.count < count, let chunk = await reader.next() { result.append(chunk.audio) }
    return result
  }

  static func main() async {
    // A failed recognizer: its successor reads the unconfirmed audio again, then live audio.
    let replaced = LiveMeetingAudioRelay<Int>(capacitySeconds: 120)
    let first = replaced.makeReader(replaying: true)
    expect(fill(replaced, 0..<10), "no loss within the capacity")
    expect(await read(first, 8), Array(0..<8), "first recognizer reads in order")
    replaced.confirm(through: 5)
    let second = replaced.makeReader(replaying: true)
    _ = fill(replaced, 10..<12)
    replaced.finish()
    expect(await read(second, 99), Array(5..<12), "successor continues at the confirmed boundary")
    expect(await first.next() == nil, "a replaced recognizer receives nothing")

    // Confirmed in the middle of a chunk: that chunk belongs to a finished sentence.
    let middle = LiveMeetingAudioRelay<Int>(capacitySeconds: 120)
    let reader = middle.makeReader(replaying: true)
    _ = fill(middle, 0..<4)
    _ = await read(reader, 4)
    middle.confirm(through: 1.5)
    let after = middle.makeReader(replaying: true)
    middle.finish()
    expect(await read(after, 99), [2, 3], "no overlap with a finished sentence")

    // Confirming further than was read must not discard unread audio.
    let eager = LiveMeetingAudioRelay<Int>(capacitySeconds: 120)
    let eagerReader = eager.makeReader(replaying: true)
    _ = fill(eager, 0..<4)
    eager.confirm(through: 3)
    eager.finish()
    expect(await read(eagerReader, 99), [0, 1, 2, 3], "unread audio survives a confirmation")

    // A stuck recognizer: the newest audio is kept and the loss is reported.
    let stuck = LiveMeetingAudioRelay<Int>(capacitySeconds: 10)
    let late = stuck.makeReader(replaying: true)
    expect(fill(stuck, 0..<10), "full is not lost")
    expect(!fill(stuck, 10..<13), "unread loss is reported")
    stuck.finish()
    expect(await read(late, 99), Array(3..<13), "the newest audio is kept")

    // Audio that was read but never confirmed may expire: nothing is lost by that.
    let silent = LiveMeetingAudioRelay<Int>(capacitySeconds: 10)
    let listening = silent.makeReader(replaying: true)
    var heard: [Int] = []
    var complete = true
    for value in 0..<50 {
      complete = fill(silent, value..<value + 1) && complete
      heard += await read(listening, 1)
    }
    expect(heard, Array(0..<50), "long silence reads on")
    expect(complete, "expired read audio is no loss")

    // Giving up on the retained audio continues live.
    let skipping = silent.makeReader(replaying: false)
    _ = fill(silent, 50..<52)
    silent.finish()
    expect(await read(skipping, 99), [50, 51], "skips to live audio")

    // An hour of audio arriving from another thread while recognizers keep failing.
    let busy = LiveMeetingAudioRelay<Int>(capacitySeconds: 1_000_000)
    let total = 42_000
    var current = busy.makeReader(replaying: true)
    let producer = Thread { _ = fill(busy, 0..<total); busy.finish() }
    producer.start()
    var seen: [Int] = []
    while let chunk = await current.next() {
      seen.append(chunk.audio)
      busy.confirm(through: chunk.end)
      if seen.count % 500 == 0 { current = busy.makeReader(replaying: true) }
    }
    expect(seen == Array(0..<total), "nothing lost or repeated across recognizer changes")

    print(failures == 0 ? "live meeting audio relay: ok" : "\(failures) failed")
    exit(failures == 0 ? 0 : 1)
  }
}
