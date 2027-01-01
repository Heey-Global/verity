import CoreML
import FluidAudio
import Foundation

struct SpeakerAudio: Sendable {
  let samples: [Float]
  let sampleRate: Double
}

struct SpeakerUpdate: Sendable {
  let finalized: [DiarizerSegment]
  /// Turns still open at the end of the processed audio; replaced by the next update.
  let tentative: [DiarizerSegment]
  /// Audio seconds the diarizer has processed through, finalized or not.
  let through: Double
}

// CoreML compilation is not cooperatively cancelled. Keep one permit until the
// underlying load actually returns, even when the recording that requested it ends.
actor LiveModelLoadGate {
  static let shared = LiveModelLoadGate()
  private var busy = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  func acquire() async {
    if busy {
      await withCheckedContinuation { waiters.append($0) }
    } else {
      busy = true
    }
  }

  func release() {
    if waiters.isEmpty { busy = false }
    else { waiters.removeFirst().resume() }
  }
}

// Each key fixes the variant, step size, cache location and compute-unit policy.
// Add a distinct key before exposing another configuration to a caller.
private enum SpeakerModelVariant: Hashable, Sendable {
  case sortformerDefault
  case lsEendDihard3Step100ms
}

private enum SpeakerDiarizer {
  case sortformer(SortformerDiarizer)
  case lsEend(LSEENDDiarizer)
}

// The loaded weights are immutable. Predictions use the lock; every recording gets
// its own diarizer, recurrent state and Sortformer MLMultiArray scratch buffers.
private final class LoadedSpeakerModel: @unchecked Sendable {
  private enum Weights {
    case sortformer(MLModel)
    case lsEend(LSEENDModel)
  }
  private let weights: Weights
  private let predictionLock = NSLock()

  init(sortformer: SortformerModels) { weights = .sortformer(sortformer.mainModel) }
  init(lsEend: LSEENDModel) { weights = .lsEend(lsEend) }

  func withPredictionLock<T>(_ work: () throws -> T) rethrows -> T {
    predictionLock.lock()
    defer { predictionLock.unlock() }
    return try work()
  }

  func makeDiarizer(timeline: (Float) -> DiarizerTimelineConfig) throws -> SpeakerDiarizer {
    try withPredictionLock {
      switch weights {
      case .sortformer(let main):
        let config = SortformerConfig.default
        let models = try SortformerModels(config: config, main: main)
        let diarizer = SortformerDiarizer(
          config: config,
          timelineConfig: timeline(DiarizerTimelineConfig.sortformerDefault.frameDurationSeconds))
        diarizer.initialize(models: models)
        return .sortformer(diarizer)
      case .lsEend(let model):
        return .lsEend(try LSEENDDiarizer(
          model: model, timelineConfig: timeline(model.metadata.frameDurationSeconds)))
      }
    }
  }
}

actor LiveSpeakerModels {
  static let shared = LiveSpeakerModels()
  private struct Pending {
    let id = UUID()
    let task: Task<LoadedSpeakerModel, Error>
    let cacheGeneration: Int
  }
  private var loading: [SpeakerModelVariant: Pending] = [:]
  private var cached: [SpeakerModelVariant: LoadedSpeakerModel] = [:]
  private var cacheGeneration = 0

  fileprivate func load(_ variant: SpeakerModelVariant) async throws -> LoadedSpeakerModel {
    if let model = cached[variant] { return model }
    let pending: Pending
    if let existing = loading[variant] {
      pending = existing
    } else {
      let task = Task.detached(priority: .utility) {
        await LiveModelLoadGate.shared.acquire()
        defer { Task { await LiveModelLoadGate.shared.release() } }
        switch variant {
        case .sortformerDefault:
          // FluidAudio's ModelHub validates revision and compiled-model layout
          // before CoreML loading, and owns its targeted cache recovery.
          let key = "sortformer-default"
          let units = LiveModelCrashGuard.shared.begin(key)
          defer { LiveModelCrashGuard.shared.finished(key) }
          return LoadedSpeakerModel(sortformer: try await SortformerModels.loadFromHuggingFace(
            config: .default, computeUnits: units))
        case .lsEendDihard3Step100ms:
          return LoadedSpeakerModel(lsEend: try await LSEENDModel.loadFromHuggingFace(
            variant: .dihard3, stepSize: .step100ms))
        }
      }
      pending = Pending(task: task, cacheGeneration: cacheGeneration)
      loading[variant] = pending
    }
    do {
      let model = try await pending.task.value
      if loading[variant]?.id == pending.id {
        loading[variant] = nil
        if cacheGeneration == pending.cacheGeneration { cached[variant] = model }
      }
      return model
    } catch {
      if loading[variant]?.id == pending.id { loading[variant] = nil }
      throw error
    }
  }

  func releaseCachedModels() {
    cacheGeneration += 1
    cached.removeAll()
    // Do not drop or cancel in-flight loads: another start must join them.
  }
}

actor LiveSpeakerProcessor {
  private let model: SpeakerDiarizer
  private let loadedModel: LoadedSpeakerModel

  // FluidAudio's default timeline turns raw frame decisions into segments with no
  // smoothing, so every breath split a turn and words in the gaps lost their speaker.
  // These are NeMo's CALLHOME-tuned post-processing values for streaming Sortformer
  // v2 (diar_streaming_sortformer_4spk-v2_callhome-part1.yaml), except the minimum
  // speech length, shortened from 0.51 s so a brief "yes" keeps its speaker.
  private static func timelineConfig(frameDuration: Float) -> DiarizerTimelineConfig {
    DiarizerTimelineConfig(
      frameDurationSeconds: frameDuration,
      onsetThreshold: 0.641,
      offsetThreshold: 0.561,
      onsetPadSeconds: 0.229,
      offsetPadSeconds: 0.079,
      minDurationOn: 0.16,
      minDurationOff: 0.296)
  }

  init(participants: Int) async throws {
    let variant: SpeakerModelVariant = participants > 4 ? .lsEendDihard3Step100ms : .sortformerDefault
    let loaded = try await LiveSpeakerModels.shared.load(variant)
    try Task.checkCancellation()
    loadedModel = loaded
    model = try loaded.makeDiarizer(timeline: Self.timelineConfig)
  }

  func process(_ audio: SpeakerAudio) throws -> SpeakerUpdate? {
    try loadedModel.withPredictionLock {
      let update: DiarizerTimelineUpdate?
      let frameDuration: Float
      switch model {
      case .sortformer(let diarizer):
        update = try diarizer.process(samples: audio.samples, sourceSampleRate: audio.sampleRate)
        frameDuration = diarizer.timeline.config.frameDurationSeconds
      case .lsEend(let diarizer):
        update = try diarizer.process(samples: audio.samples, sourceSampleRate: audio.sampleRate)
        frameDuration = diarizer.timeline.config.frameDurationSeconds
      }
      guard let update else { return nil }
      let chunk = update.chunkResult
      let frames = chunk.startFrame + chunk.finalizedFrameCount + chunk.tentativeFrameCount
      return SpeakerUpdate(
        finalized: update.finalizedSegments, tentative: update.tentativeSegments,
        through: Double(Float(frames) * frameDuration))
    }
  }

  func finish() throws -> [DiarizerSegment] {
    try loadedModel.withPredictionLock {
      let update: DiarizerTimelineUpdate?
      switch model {
      case .sortformer(let diarizer): update = try diarizer.finalizeSession()
      case .lsEend(let diarizer): update = try diarizer.finalizeSession()
      }
      return update?.finalizedSegments ?? []
    }
  }
}
