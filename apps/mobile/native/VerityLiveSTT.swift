internal import ExpoModulesCore
import AVFoundation
import CoreML
import FluidAudio
import Foundation
import Speech
import UIKit
import UserNotifications

class VerityLiveSTT: Module {
  public func definition() -> ModuleDefinition {
    Name("VerityLiveSTT")
    Events("onSTTEvent", "onDictationEvent")

    AsyncFunction("engines") { () async -> [[String: Any]] in
      guard #available(iOS 26.0, *) else { return [] }
      return await LiveSTTService.shared.engines()
    }

    AsyncFunction("start") { (engine: String, locale: String, vocabulary: [String], participants: Int) async throws in
      guard #available(iOS 26.0, *) else {
        throw LiveSTTError.unavailable("The STT test requires iOS 26 or later.")
      }
      try await LiveSTTService.shared.start(
        engine: engine, locale: locale, vocabulary: vocabulary, participants: participants
      ) { [weak self] event in
        self?.sendEvent("onSTTEvent", event)
      }
    }

    AsyncFunction("dictationLocales") { () async -> [String] in
      guard #available(iOS 26.0, *), SpeechTranscriber.isAvailable else { return [] }
      return await SpeechTranscriber.supportedLocales.map { $0.identifier }
    }

    AsyncFunction("prepareDictation") { (locale: String) async throws in
      guard #available(iOS 26.0, *) else { return }
      try await LiveSTTService.shared.prepareDictation(locale: locale)
    }

    AsyncFunction("releasePreparedDictation") { () async in
      guard #available(iOS 26.0, *) else { return }
      await LiveSTTService.shared.releasePreparedDictation()
    }

    AsyncFunction("startDictation") { (session: String, locale: String, vocabulary: [String], tappedAt: Double) async throws in
      guard #available(iOS 26.0, *) else {
        throw LiveSTTError.unavailable("Voice input requires a supported iOS device.")
      }
      try await LiveSTTService.shared.start(
        engine: "apple-speech", locale: locale, vocabulary: vocabulary, participants: 0,
        owner: session, tappedAt: tappedAt
      ) { [weak self] event in
        var scoped = event
        scoped["session"] = session
        self?.sendEvent("onDictationEvent", scoped)
      }
    }

    AsyncFunction("stopDictation") { (session: String, abort: Bool) async throws in
      guard #available(iOS 26.0, *) else { return }
      try await LiveSTTService.shared.finishDictation(session: session, abort: abort)
    }

    AsyncFunction("configureMeeting") { (meetingId: String, sessionId: String, startedAt: Double, audioSafetyBuffer: Bool) async throws in
      guard #available(iOS 26.0, *) else { return }
      try await LiveSTTService.shared.configureMeeting(
        meetingId: meetingId, sessionId: sessionId, startedAt: Date(timeIntervalSince1970: startedAt / 1000),
        audioSafetyBuffer: audioSafetyBuffer)
    }

    AsyncFunction("currentCapture") { () async -> [String: Any]? in
      guard #available(iOS 26.0, *) else { return nil }
      return await LiveSTTService.shared.currentCapture()
    }

    AsyncFunction("journalMeetings") { () async throws -> [[String: Any]] in
      try await LiveMeetingJournal.shared.meetings()
    }

    AsyncFunction("readMeetingJournal") { (meetingId: String, after: Int, limit: Int) async throws -> [[String: Any]] in
      try await LiveMeetingJournal.shared.read(meetingId: meetingId, after: after, limit: limit)
    }

    AsyncFunction("acknowledgeMeetingJournal") { (meetingId: String, through: Int) async throws in
      try await LiveMeetingJournal.shared.acknowledge(meetingId: meetingId, through: through)
      if #available(iOS 26.0, *) { await LiveSTTService.shared.acknowledgeAudio(meetingId: meetingId, through: through) }
    }

    AsyncFunction("discardMeetingData") { (meetingId: String) async throws in
      if #available(iOS 26.0, *) { try await LiveSTTService.shared.prepareAudioRecovery(meetingId: meetingId, allowOtherCapture: true) }
      try await LiveMeetingJournal.shared.discard(meetingId: meetingId)
      try LiveMeetingAudioBuffer.discard(meetingId: meetingId)
    }

    AsyncFunction("pendingAudioBuffers") { () throws -> [[String: Any]] in
      try LiveMeetingAudioBuffer.pending()
    }

    AsyncFunction("discardAudioBuffer") { (meetingId: String) async throws in
      if #available(iOS 26.0, *) { try await LiveSTTService.shared.prepareAudioRecovery(meetingId: meetingId) }
      try LiveMeetingAudioBuffer.discard(meetingId: meetingId)
    }

    AsyncFunction("recoverAudioBuffer") { (meetingId: String, confirmedThrough: Double) async throws -> [[String: Any]] in
      guard #available(iOS 26.0, *) else { throw LiveSTTError.unavailable("Audio recovery requires iOS 26.") }
      try await LiveSTTService.shared.prepareAudioRecovery(meetingId: meetingId)
      return try await LiveMeetingAudioBuffer.recover(meetingId: meetingId, confirmedThrough: confirmedThrough)
    }

    AsyncFunction("acknowledgeAudioRecovery") { (meetingId: String, segmentIds: [String]) async throws in
      if #available(iOS 26.0, *) { try await LiveSTTService.shared.prepareAudioRecovery(meetingId: meetingId) }
      try LiveMeetingAudioBuffer.acknowledgeRecovery(meetingId: meetingId, segmentIds: segmentIds)
    }

    AsyncFunction("stop") { () async throws in
      guard #available(iOS 26.0, *) else { return }
      try await LiveSTTService.shared.stopMeeting()
    }

    AsyncFunction("pause") { () async throws in
      guard #available(iOS 26.0, *) else { return }
      try await LiveSTTService.shared.pauseMeeting()
    }

    AsyncFunction("resume") { () async throws in
      guard #available(iOS 26.0, *) else { return }
      try await LiveSTTService.shared.resumeMeeting()
    }
  }
}

// A single microphone owner keeps the test independent of the screen mount.
// Leaving the test screen calls stop; V1 will replace this with durable capture.
@available(iOS 26.0, *)
@MainActor
private final class LiveSTTService {
  static let shared = LiveSTTService()

  private var meetingId: String?
  private var meetingSessionId: String?
  private var meetingStartedAt = Date()
  private var meetingState = "preparing"
  private var progress = LiveMeetingProgress()
  private var progressTask: Task<Void, Never>?
  private var lastTranscriptAt: Date?
  private var journalFailed = false
  private var buffer: LiveMeetingAudioBuffer?
  private var retainedBuffers: [String: LiveMeetingAudioBuffer] = [:]
  private var audioEngine: AVAudioEngine?
  private typealias AudioRelay = LiveMeetingAudioRelay<AVAudioPCMBuffer>
  private var relay: AudioRelay?
  /// Recognizers count from their own first audio; this places a replacement in the recording.
  private var timeOffset: Double = 0
  private var snapshotBase = ""
  private var lastSnapshot = ""
  private var engineLocale = ""
  private var engineVocabulary: [String] = []
  private var captureReady = false
  private var recognitionRecovery: Task<Void, Never>?
  private var recognitionBroke = false
  private var recognitionAttempts = 0
  private var recognitionStartedAt = Date()
  private var microphoneRecovery: Task<Void, Never>?
  private var microphoneStalled = false
  /// Audio is only overdue once the microphone had time to deliver after starting or resuming.
  private var microphoneStartedAt = Date()
  /// Paused by a call or another app, not by the user: only then may recording resume itself.
  private var pausedBySystem = false
  private var processingTask: Task<Void, Error>?
  private var resultsTask: Task<Void, Error>?
  private var analyzerInput: AsyncStream<AnalyzerInput>.Continuation?
  private var analyzer: SpeechAnalyzer?
  private var nemotron: StreamingNemotronMultilingualAsrManager?
  private var parakeet: SlidingWindowAsrManager?
  private var speakerProcessor: LiveSpeakerProcessor?
  private var speakerModelTask: Task<LiveSpeakerProcessor?, Never>?
  private var speakerInput: AsyncStream<SpeakerAudio>.Continuation?
  private var speakerTask: Task<Void, Never>?
  private var speakerUnavailable = false
  private var emit: (([String: Any]) -> Void)?
  private var activeEngine: String?
  private var dictationOwner: String?
  private var generation = 0
  private var reportedOverflow = false
  private var paused = false
  private var emittedWordCount = 0

  private struct PreparedDictation {
    let locale: String
    let transcriber: SpeechTranscriber
    let analyzer: SpeechAnalyzer
    let format: AVAudioFormat
  }

  private var prepared: PreparedDictation?
  private var preparationTask: Task<PreparedDictation?, Error>?
  private var preparationLocale: String?
  private var preparationGeneration = 0
  private var desiredLocale: String?
  private var observers: [NSObjectProtocol] = []
  private var firstAudioReported = false
  private var firstResultReported = false
  private var dictationStartedAt: TimeInterval?

  private init() {
    Task { await LiveMeetingActivity.discardOrphans() }
    LiveMeetingActivity.onAvailabilityChanged = { [weak self] id, available in
      guard let self, self.meetingId == id else { return }
      self.emit?(["kind": "activity-status", "available": available])
    }
    LiveMeetingActivity.onAction = { [weak self] id, action in
      guard let self, self.meetingId == id, self.activeEngine != nil else {
        throw LiveSTTError.unavailable("This meeting is no longer recording.")
      }
      switch action {
      case "pause": try self.pauseMeeting()
      case "resume": try self.resumeMeeting()
      case "end": try await self.stopMeeting()
      default: throw LiveSTTError.unavailable("Unknown meeting action.")
      }
    }
    for name in [AVAudioSession.interruptionNotification, AVAudioSession.routeChangeNotification,
      AVAudioSession.mediaServicesWereResetNotification, .AVAudioEngineConfigurationChange,
      UIApplication.didBecomeActiveNotification] {
      observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
        let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue
        let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue
        let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? NSNumber)?.uintValue
        let source = note.object.map { ObjectIdentifier($0 as AnyObject) }
        Task { @MainActor in
          await self?.audioSessionChanged(
            name: name, type: type, reason: reason, options: options, source: source)
        }
      })
    }
    for name in [UIApplication.didEnterBackgroundNotification, UIApplication.didReceiveMemoryWarningNotification] {
      observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in
          // A delayed background notification must not cancel a new foreground capture.
          if name == UIApplication.didEnterBackgroundNotification,
            UIApplication.shared.applicationState == .active { return }
          if name == UIApplication.didReceiveMemoryWarningNotification {
            self?.discardPreparation()
            self?.disableSpeakers(message: "Speaker recognition paused because memory is low.")
          } else {
            self?.releasePreparedDictation()
          }
          if name == UIApplication.didEnterBackgroundNotification, let session = self?.dictationOwner {
            try? await self?.finishDictation(session: session, abort: true)
          }
        }
      })
    }
  }

  func prepareAudioRecovery(meetingId: String, allowOtherCapture: Bool = false) async throws {
    guard activeEngine == nil || (allowOtherCapture && self.meetingId != meetingId) else {
      throw LiveSTTError.unavailable("End recording before changing saved audio.")
    }
    await retainedBuffers[meetingId]?.flush()
    // Awaiting the writer must not allow a new recorder to take this same identity.
    guard activeEngine == nil || (allowOtherCapture && self.meetingId != meetingId) else {
      throw LiveSTTError.unavailable("Recording changed before saved audio was opened.")
    }
  }

  func configureMeeting(meetingId: String, sessionId: String, startedAt: Date, audioSafetyBuffer: Bool) throws {
    guard activeEngine == nil else { throw LiveSTTError.alreadyRunning }
    try LiveMeetingJournal.shared.start(meetingId: meetingId)
    self.meetingId = meetingId
    meetingSessionId = sessionId
    meetingStartedAt = startedAt
    meetingState = "preparing"
    journalFailed = false
    buffer = nil
    do {
      if audioSafetyBuffer {
        let newBuffer = try LiveMeetingAudioBuffer(meetingId: meetingId, enabled: true, onFailure: { [weak self] message in
          Task { @MainActor in
            guard let self, self.meetingId == meetingId else { return }
            self.emit?(["kind": "buffer-status", "state": "failed", "message": message])
          }
        })
        buffer = newBuffer
        retainedBuffers[meetingId] = newBuffer
      }
    } catch {
      buffer = nil
      self.meetingId = nil
      meetingSessionId = nil
      LiveMeetingJournal.shared.close()
      throw error
    }
  }

  func currentCapture() -> [String: Any]? {
    guard let meetingId, activeEngine != nil else { return nil }
    return ["meetingId": meetingId, "state": meetingState]
  }

  func acknowledgeAudio(meetingId: String, through: Int) async {
    // Finished writers must drain before their instance is released or recovery opens their files.
    guard self.meetingId != meetingId else { return }
    await retainedBuffers[meetingId]?.flush()
    if self.meetingId != meetingId { retainedBuffers.removeValue(forKey: meetingId) }
  }

  private func deliver(_ event: [String: Any], to callback: ([String: Any]) -> Void) {
    guard dictationOwner == nil, let meetingId else { callback(event); return }
    guard !journalFailed else { return }
    var event = event
    event["recordedAt"] = (Date().timeIntervalSince1970 * 1000).rounded()
    if event["kind"] as? String == "snapshot", event["final"] as? Bool == true {
      event["audioThrough"] = progress.snapshot().seconds
    }
    let kind = event["kind"] as? String
    if kind == "segment" || kind == "snapshot" { lastTranscriptAt = Date() }
    if kind == "status", let state = event["state"] as? String { meetingState = state }
    do {
      let sequence = try LiveMeetingJournal.shared.append(event)
      // Before anything later is confirmed, which would delete the audio of a missing part.
      keepMissingAudio()
      if event["final"] as? Bool == true {
        if kind == "segment", let end = event["end"] as? Double {
          // A synchronized journal entry is already durable local transcript storage;
          // do not retain its raw audio merely because JavaScript is suspended.
          retainedBuffers[meetingId]?.confirm(through: end)
        } else if kind == "snapshot" {
          retainedBuffers[meetingId]?.confirm(through: progress.snapshot().seconds)
        }
      }
      var delivered = event
      delivered["journalMeetingId"] = meetingId
      delivered["journalSequence"] = sequence
      callback(delivered)
      if kind == "status" || kind == "health" { updateActivity() }
    } catch {
      journalFailed = true
      meetingState = "failed"
      callback(["kind": "status", "state": "failed", "message": "Native meeting save failed: \(error.localizedDescription)"])
      // A full or inaccessible journal must stop capture instead of losing words silently.
      Task { await self.failCapture(error) }
    }
  }

  private func updateActivity() {
    guard let meetingId else { return }
    // "failed" reads as "Recording needs attention", also on the Lock Screen.
    let needsAttention = meetingState == "listening" && (recognitionRecovery != nil || microphoneStalled)
    LiveMeetingActivity.update(meetingId: meetingId, state: needsAttention ? "failed" : meetingState,
      lastAudioAt: progress.snapshot().lastAudio, lastTranscriptAt: lastTranscriptAt)
  }

  private func startProgressReporting() {
    progressTask?.cancel()
    progressTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(5))
        guard !Task.isCancelled, let self, self.meetingId != nil, self.activeEngine != nil else { return }
        self.reportHealth()
        // Some route changes end audio delivery without any notification.
        if self.microphoneStalled { self.recoverMicrophone(reason: "No audio arrived from the microphone.") }
        if ProcessInfo.processInfo.thermalState == .serious || ProcessInfo.processInfo.thermalState == .critical {
          self.disableSpeakers(message: "Speaker recognition paused because the device is hot.")
        }
      }
    }
  }

  private func reportHealth() {
    guard dictationOwner == nil, captureReady else { return }
    let snapshot = progress.snapshot()
    let expectedSince = max(snapshot.lastAudio ?? .distantPast, microphoneStartedAt)
    microphoneStalled = !paused && expectedSince.timeIntervalSinceNow <= -15
    emit?(["kind": "health",
      "microphone": paused ? "paused" : (microphoneStalled ? "stalled" : "running"),
      "transcription": paused ? "paused" : (recognitionRecovery != nil ? "recovering" : "listening"),
      "persistence": "saved",
      "audioSeconds": snapshot.seconds,
      "lastAudioAt": snapshot.lastAudio.map { $0.timeIntervalSince1970 * 1000 as Any } ?? NSNull(),
      "lastTranscriptAt": lastTranscriptAt.map { $0.timeIntervalSince1970 * 1000 as Any } ?? NSNull()])
  }

  private func reportGap(_ message: String) {
    emit?(["kind": "gap", "at": progress.snapshot().seconds, "message": message])
  }

  private func disableSpeakers(message: String) {
    // Idle recordings and dictation can still retain previously loaded weights.
    Task { await LiveSpeakerModels.shared.releaseCachedModels() }
    guard dictationOwner == nil, activeEngine != nil, speakerModelTask != nil, !speakerUnavailable else { return }
    speakerUnavailable = true
    speakerInput?.finish()
    speakerModelTask?.cancel()
    speakerTask?.cancel()
    speakerProcessor = nil
    speakerModelTask = nil
    speakerTask = nil
    speakerInput = nil
    emit?(["kind": "speaker-status", "state": "unavailable", "message": message])
  }

  private func audioSessionChanged(
    name: Notification.Name, type: UInt?, reason: UInt?, options: UInt?, source: ObjectIdentifier?
  ) async {
    guard activeEngine != nil, dictationOwner == nil else { return }
    switch name {
    case AVAudioSession.interruptionNotification:
      // Preparation has no microphone to pause; activation will validate audio availability.
      guard let audioEngine else { return }
      if type == AVAudioSession.InterruptionType.began.rawValue {
        // A recovery may already have started the engine while still paused.
        guard !paused || microphoneRecovery != nil else { return }
        cancelMicrophoneRecovery()
        audioEngine.pause()
        paused = true
        pausedBySystem = true
        reportGap("Audio interrupted by another app or a call.")
        emit?(["kind": "status", "state": "paused", "engine": activeEngine ?? ""])
      } else if AVAudioSession.InterruptionOptions(rawValue: options ?? 0).contains(.shouldResume) {
        // Without this hint another app still owns the audio; opening Verity then resumes.
        resumeAfterInterruption(announced: true)
      }
    case UIApplication.didBecomeActiveNotification:
      // The end of an interruption is not always announced to an app in the background.
      resumeAfterInterruption(announced: false)
    case AVAudioSession.mediaServicesWereResetNotification:
      reportGap("The audio service restarted.")
      await failCapture(LiveSTTError.unavailable("Audio service restarted. Start a new recording to continue."))
    case AVAudioSession.routeChangeNotification:
      guard !paused, reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
      recoverMicrophone(reason: "The microphone was disconnected.")
    case .AVAudioEngineConfigurationChange:
      // The engine stops itself when the input changes, for example to or from a headset.
      guard !paused, let audioEngine, source == ObjectIdentifier(audioEngine), !audioEngine.isRunning
      else { return }
      recoverMicrophone(reason: "The microphone changed.")
    default: break
    }
  }

  private func resumeAfterInterruption(announced: Bool) {
    guard paused, pausedBySystem else { return }
    // The announced end must not be lost to the two quiet attempts after opening Verity.
    if announced { cancelMicrophoneRecovery() }
    // Opening Verity during a call is no reason to report a microphone problem.
    recoverMicrophone(reason: nil, delays: announced ? Self.microphoneDelays : [0.3, 1], quiet: !announced)
  }

  private func cancelMicrophoneRecovery() {
    microphoneRecovery?.cancel()
    microphoneRecovery = nil
  }

  /// A new route, or a call that just ended, needs a moment before it accepts a recording.
  nonisolated private static let microphoneDelays: [Double] = [0.3, 1, 2, 4, 8, 15]

  /// Starts a fresh audio engine on the current input. The recognizer and the meeting continue.
  private func recoverMicrophone(
    reason: String?, delays: [Double] = microphoneDelays, quiet: Bool = false
  ) {
    guard microphoneRecovery == nil, activeEngine != nil, dictationOwner == nil, audioEngine != nil
    else { return }
    if let reason { reportGap(reason) }
    let expected = generation
    microphoneRecovery = Task { [weak self] in
      for delay in delays {
        try? await Task.sleep(for: .seconds(delay))
        guard !Task.isCancelled, let self, self.generation == expected else { return }
        do {
          try self.rebuildMicrophone()
          let arrived = await self.progress.audioArrives(within: 3)
          guard !Task.isCancelled, self.generation == expected else { return }
          guard arrived else { throw LiveSTTError.unavailable("No audio arrived.") }
          self.microphoneRecovery = nil
          self.microphoneResumed()
          return
        } catch {
          NSLog("VerityLiveSTT: the microphone did not restart: \(error.localizedDescription)")
        }
      }
      guard !Task.isCancelled, let self, self.generation == expected else { return }
      self.microphoneRecovery = nil
      self.audioEngine?.pause()
      if quiet { return }
      let message = "The microphone could not be restarted. Open Verity and tap Resume."
      self.reportGap(message)
      self.paused = true
      self.pausedBySystem = true
      self.emit?(["kind": "status", "state": "paused", "engine": self.activeEngine ?? ""])
      self.reportHealth()
      self.notifyInBackground(title: "Meeting recording is paused", body: message)
    }
  }

  private func microphoneResumed() {
    paused = false
    pausedBySystem = false
    microphoneStartedAt = Date()
    microphoneStalled = false
    emit?(["kind": "status", "state": "listening", "engine": activeEngine ?? ""])
  }

  /// A locked phone shows nothing of a stopped recording: its Live Activity is gone by then.
  private func notifyInBackground(title: String, body: String) {
    guard UIApplication.shared.applicationState != .active else { return }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = .default
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: "live-meeting-recording", content: content, trigger: nil))
  }

  func releasePreparedDictation() {
    desiredLocale = nil
    discardPreparation()
  }

  private func discardPreparation() {
    preparationGeneration += 1
    preparationTask?.cancel()
    preparationTask = nil
    preparationLocale = nil
    prepared = nil
  }

  func prepareDictation(locale: String) async throws {
    desiredLocale = locale
    guard activeEngine == nil, UIApplication.shared.applicationState == .active else { return }
    if preparationLocale != locale { discardPreparation() }
    if prepared != nil { return }
    if let task = preparationTask { _ = try await task.value; return }
    let epoch = preparationGeneration
    preparationLocale = locale
    let task = Task<PreparedDictation?, Error> {
      guard SpeechTranscriber.isAvailable,
        let supported = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: locale))
      else { return nil }
      try Task.checkCancellation()
      let transcriber = SpeechTranscriber(locale: supported, preset: .timeIndexedProgressiveTranscription)
      // Preparation must never install assets or activate the microphone.
      guard await AssetInventory.status(forModules: [transcriber]) == .installed else { return nil }
      guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
        throw LiveSTTError.audioFormat
      }
      try Task.checkCancellation()
      let analyzer = SpeechAnalyzer(modules: [transcriber],
        options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .whileInUse))
      try await analyzer.prepareToAnalyze(in: format)
      try Task.checkCancellation()
      return PreparedDictation(locale: locale, transcriber: transcriber, analyzer: analyzer, format: format)
    }
    preparationTask = task
    do {
      let result = try await task.value
      guard preparationGeneration == epoch else { return }
      prepared = result
      preparationTask = nil
    } catch {
      if preparationGeneration == epoch {
        preparationTask = nil
        preparationLocale = nil
      }
      throw error
    }
  }

  private func takePreparedDictation(locale: String, generation: Int) async throws -> PreparedDictation? {
    if preparationLocale != locale { discardPreparation(); return nil }
    let epoch = preparationGeneration
    let pending = preparationTask
    let result: PreparedDictation?
    if let pending { result = try? await pending.value } else { result = prepared }
    try ensureActive(generation)
    guard preparationGeneration == epoch else { return nil }
    discardPreparation()
    return result
  }

  private func prepareNextDictation() {
    guard let locale = desiredLocale, UIApplication.shared.applicationState == .active else { return }
    Task { try? await self.prepareDictation(locale: locale) }
  }

  private func reportDictationTiming(_ phase: String, capturedAt: TimeInterval? = nil) {
    #if DEBUG
    guard let started = dictationStartedAt else { return }
    print("Dictation timing \(phase): \(((capturedAt ?? Date().timeIntervalSince1970) - started) * 1000) ms")
    #endif
  }

  func engines() async -> [[String: Any]] {
    let appleAvailable = SpeechTranscriber.isAvailable
    return [
      ["id": "apple-speech", "name": "Apple SpeechTranscriber", "available": appleAvailable],
      ["id": "apple-dictation", "name": "Apple DictationTranscriber", "available": true],
      ["id": "fluid-nemotron", "name": "FluidAudio Nemotron", "available": true],
      ["id": "fluid-parakeet", "name": "FluidAudio Parakeet Ultra", "available": true],
    ]
  }

  func start(
    engine: String, locale: String, vocabulary: [String], participants: Int, owner: String? = nil,
    tappedAt: Double? = nil, emit: @escaping ([String: Any]) -> Void
  ) async throws {
    guard activeEngine == nil else { throw LiveSTTError.alreadyRunning }
    defer { if activeEngine == nil { prepareNextDictation() } }
    if owner != nil && UIApplication.shared.applicationState != .active {
      throw LiveSTTError.unavailable("Dictation requires the app to be active.")
    }
    if owner == nil { discardPreparation() }
    dictationStartedAt = owner == nil ? nil : (tappedAt.map { $0 / 1000 } ?? Date().timeIntervalSince1970)
    firstAudioReported = false
    firstResultReported = false
    progress = LiveMeetingProgress()
    lastTranscriptAt = nil
    generation += 1
    let startGeneration = generation
    activeEngine = engine
    dictationOwner = owner
    paused = false
    reportedOverflow = false
    speakerUnavailable = false
    emittedWordCount = 0
    timeOffset = 0
    snapshotBase = ""
    lastSnapshot = ""
    engineLocale = locale
    engineVocabulary = vocabulary
    captureReady = false
    recognitionBroke = false
    recognitionAttempts = 0
    microphoneStalled = false
    pausedBySystem = false
    self.emit = { [weak self] event in self?.deliver(event, to: emit) }
    self.emit?(["kind": "status", "state": "preparing", "engine": engine])

    do {
      guard await AVAudioApplication.requestRecordPermission() else {
        throw LiveSTTError.microphoneDenied
      }
      try ensureActive(startGeneration)
      if participants > 0 {
        self.emit?(["kind": "speaker-status", "state": "loading"])
        speakerModelTask = Task { [weak self] in
          do {
            let processor = try await LiveSpeakerProcessor(participants: participants)
            guard !Task.isCancelled, let self, self.generation == startGeneration, self.activeEngine != nil,
              !self.speakerUnavailable else {
              return nil
            }
            self.speakerProcessor = processor
            self.emit?(["kind": "speaker-status", "state": "ready"])
            return processor
          } catch {
            guard !Task.isCancelled, let self, self.generation == startGeneration, self.activeEngine != nil,
              !self.speakerUnavailable else {
              return nil
            }
            self.speakerUnavailable = true
            self.speakerInput?.finish()
            self.emit?(["kind": "speaker-status", "state": "unavailable", "message": error.localizedDescription])
            return nil
          }
        }
      }
      try await startRecognizer(generation: startGeneration)
      // A meeting ended meanwhile must not be reported as recording.
      if owner == nil { try ensureActive(startGeneration) }
      guard generation == startGeneration else { return }
      captureReady = true
      microphoneStartedAt = Date()
      recognitionStartedAt = Date()
      self.emit?(["kind": "status", "state": "listening", "engine": engine])
      if owner == nil, let meetingId {
        LiveMeetingActivity.start(meetingId: meetingId, startedAt: meetingStartedAt, sessionId: meetingSessionId ?? "")
        updateActivity()
        startProgressReporting()
      }
    } catch {
      if generation == startGeneration {
        stopMicrophone()
        let failedAnalyzer = analyzer
        let failedParakeet = parakeet
        await failedAnalyzer?.cancelAndFinishNow()
        await failedParakeet?.cancel()
        if generation == startGeneration { clear() }
      }
      throw error
    }
  }

  private func startRecognizer(generation: Int) async throws {
    let locale = engineLocale
    let vocabulary = engineVocabulary
    switch activeEngine {
    case "apple-speech":
      try await startSpeechTranscriber(locale: locale, vocabulary: vocabulary, generation: generation)
    case "apple-dictation":
      try await startDictationTranscriber(locale: locale, vocabulary: vocabulary, generation: generation)
    case "fluid-nemotron":
      try await startNemotron(locale: locale, vocabulary: vocabulary, generation: generation)
    case "fluid-parakeet":
      try await startParakeet(generation: generation)
    default:
      throw LiveSTTError.unavailable("Unknown transcription engine: \(activeEngine ?? "")")
    }
  }

  /// A recognizer that ended by itself leaves a recording without text. Call at the end of its results.
  private func failIfStillRecording(_ startedGeneration: Int) throws {
    guard generation == startedGeneration, activeEngine != nil else { return }
    throw LiveSTTError.unavailable("Speech recognition stopped by itself.")
  }

  /// The microphone keeps recording while a new recognizer takes over the unconfirmed audio.
  private func recognitionFailed(_ error: Error, generation failedGeneration: Int) async {
    // Once stopping has begun, `stop` awaits the same tasks and reports their errors.
    guard generation == failedGeneration, activeEngine != nil else { return }
    guard dictationOwner == nil, captureReady else {
      await failCapture(error)
      return
    }
    guard recognitionRecovery == nil else {
      recognitionBroke = true
      return
    }
    // Only a recognizer that lasted counts as recovered; otherwise a quick failure loops for good.
    if Date().timeIntervalSince(recognitionStartedAt) > 60 {
      recognitionAttempts = 0
      relay?.excuseReader()
    }
    reportGap("Speech recognition was interrupted. It restarts while recording continues.")
    recognitionRecovery = Task { [weak self] in
      await self?.recoverRecognition(after: error, generation: failedGeneration)
    }
    reportHealth()
  }

  private func recoverRecognition(after failure: Error, generation expected: Int) async {
    // About five minutes in total. The relay keeps the last two for the new recognizer.
    let delays: [Double] = [0, 1, 2, 5, 10, 20, 30, 30, 30, 30, 30, 30, 30, 30]
    var failure = failure
    while recognitionAttempts < delays.count {
      let delay = delays[recognitionAttempts]
      recognitionAttempts += 1
      dropRecognizer()
      try? await Task.sleep(for: .seconds(delay))
      guard !Task.isCancelled, generation == expected, activeEngine != nil else { return }
      recognitionBroke = false
      do {
        try await startRecognizer(generation: expected)
        guard !Task.isCancelled, generation == expected, activeEngine != nil else { return }
        if recognitionBroke { continue }
        recognitionRecovery = nil
        recognitionStartedAt = Date()
        reportedOverflow = false
        // Clears the warning; a paused microphone reports its own state when it resumes.
        if !paused { emit?(["kind": "status", "state": "listening", "engine": activeEngine ?? ""]) }
        reportHealth()
        return
      } catch {
        guard !Task.isCancelled, generation == expected, activeEngine != nil else { return }
        failure = error
        relay?.excuseReader()
      }
    }
    recognitionRecovery = nil
    await failCapture(failure)
  }

  /// Detaches the recognizer without waiting for it: a hanging one may never answer.
  private func dropRecognizer() {
    let oldAnalyzer = analyzer
    let oldParakeet = parakeet
    resultsTask?.cancel()
    processingTask?.cancel()
    analyzerInput?.finish()
    resultsTask = nil
    processingTask = nil
    analyzerInput = nil
    analyzer = nil
    nemotron = nil
    parakeet = nil
    snapshotBase = lastSnapshot
    emittedWordCount = 0
    Task {
      await oldAnalyzer?.cancelAndFinishNow()
      await oldParakeet?.cancel()
    }
  }

  private func emitSnapshot(_ text: String, final: Bool) {
    // Snapshots replace the whole text, so a new recognizer continues after the old one's.
    lastSnapshot = [snapshotBase, text].filter { !$0.isEmpty }.joined(separator: " ")
    emit?(["kind": "snapshot", "text": lastSnapshot, "final": final])
  }

  /// Speech that no recognizer got stays recoverable from the optional safety buffer.
  @discardableResult
  private func keepMissingAudio() -> Bool {
    let parts = relay?.takeMissing() ?? []
    for part in parts { buffer?.keep(part) }
    return !parts.isEmpty
  }

  private func audioOverflowed(generation overflowed: Int) {
    keepMissingAudio()
    guard generation == overflowed, !reportedOverflow else { return }
    reportedOverflow = true
    if dictationOwner == nil, captureReady { reportGap("Speech recognition fell too far behind; some speech is missing here.") }
    guard recognitionRecovery == nil else { return }
    Task {
      await self.recognitionFailed(
        LiveSTTError.unavailable("Speech recognition fell behind audio capture."), generation: overflowed)
    }
  }

  func stopMeeting() async throws {
    guard dictationOwner == nil else { return }
    if activeEngine == nil, meetingId != nil {
      clear()
      return
    }
    try await stop()
  }

  func pauseMeeting() throws {
    guard dictationOwner == nil else { return }
    try pause()
  }

  func resumeMeeting() throws {
    guard dictationOwner == nil else { return }
    try resume()
  }

  func finishDictation(session: String, abort: Bool) async throws {
    guard dictationOwner == session else { return }
    defer { if activeEngine == nil { prepareNextDictation() } }
    if !abort { try await stop(); return }
    generation += 1
    stopMicrophone()
    let currentAnalyzer = analyzer
    let stopped = emit
    resultsTask?.cancel()
    processingTask?.cancel()
    clear()
    await currentAnalyzer?.cancelAndFinishNow()
    stopped?(["kind": "status", "state": "stopped", "engine": "apple-speech"])
  }

  func stop() async throws {
    guard let engine = activeEngine else { return }
    defer { if activeEngine == nil { prepareNextDictation() } }
    generation += 1
    let stopGeneration = generation
    let wasCapturing = audioEngine != nil
    stopMicrophone()
    if speakerProcessor == nil {
      speakerModelTask?.cancel()
      speakerTask?.cancel()
    }
    if let recovery = recognitionRecovery {
      recovery.cancel()
      recognitionRecovery = nil
      dropRecognizer()
      reportGap("Recording ended while speech recognition was restarting; the last words are missing.")
    }
    if !wasCapturing {
      let stoppingAnalyzer = analyzer
      let stoppingParakeet = parakeet
      resultsTask?.cancel()
      await stoppingAnalyzer?.cancelAndFinishNow()
      await stoppingParakeet?.cancel()
      if generation == stopGeneration { clear() }
      return
    }
    do {
      // Drain every captured buffer before asking the recognizer to finalize.
      try await processingTask?.value
      guard generation == stopGeneration else { return }
      if speakerProcessor != nil { await speakerTask?.value }
      if let speakerProcessor, !speakerUnavailable {
        if let segments = try? await speakerProcessor.finish() { emitSpeakerSegments(segments) }
      }
      if let analyzer {
        try await analyzer.finalizeAndFinishThroughEndOfInput()
      } else if let nemotron {
        let (text, timings) = try await nemotron.finishWithTokenTimings()
        emitWords(buildWordTimings(from: timings), includeLast: true)
        emitSnapshot(text, final: true)
        await nemotron.reset()
      } else if let parakeet {
        let text = try await parakeet.finish()
        emitSnapshot(text, final: true)
        await parakeet.cancel()
      }
      try await resultsTask?.value
      guard generation == stopGeneration else { return }
      emit?(["kind": "status", "state": "stopped", "engine": engine])
      clear()
    } catch {
      guard generation == stopGeneration else { throw error }
      let stoppingAnalyzer = analyzer
      let stoppingParakeet = parakeet
      await stoppingAnalyzer?.cancelAndFinishNow()
      await stoppingParakeet?.cancel()
      if generation == stopGeneration { clear() }
      throw error
    }
  }

  func pause() throws {
    guard let engine = activeEngine, let audioEngine else {
      throw LiveSTTError.unavailable("The microphone is not ready to pause.")
    }
    cancelMicrophoneRecovery()
    guard !paused else {
      // The user wants it paused: neither the end of a call nor a recovery may resume it.
      audioEngine.pause()
      pausedBySystem = false
      return
    }
    audioEngine.pause()
    do {
      try AVAudioSession.sharedInstance().setActive(false)
    } catch {
      try? audioEngine.start()
      throw error
    }
    paused = true
    emit?(["kind": "status", "state": "paused", "engine": engine])
  }

  func resume() throws {
    guard activeEngine != nil, audioEngine != nil else {
      throw LiveSTTError.unavailable("The microphone is not ready to resume.")
    }
    guard paused else { return }
    cancelMicrophoneRecovery()
    do {
      // The input may have changed during the pause, and the old engine keeps its old format.
      try rebuildMicrophone()
    } catch {
      try? AVAudioSession.sharedInstance().setActive(false)
      throw error
    }
    microphoneResumed()
  }

  private func clear() {
    if dictationOwner == nil {
      progressTask?.cancel()
      progressTask = nil
      buffer?.finish()
      buffer = nil
      if let meetingId { LiveMeetingActivity.end(meetingId: meetingId) }
      LiveMeetingJournal.shared.close()
      meetingId = nil
      meetingSessionId = nil
    }
    speakerTask?.cancel()
    speakerModelTask?.cancel()
    cancelMicrophoneRecovery()
    recognitionRecovery?.cancel()
    recognitionRecovery = nil
    captureReady = false
    microphoneStalled = false
    pausedBySystem = false
    audioEngine = nil
    relay = nil
    analyzerInput = nil
    processingTask = nil
    resultsTask = nil
    analyzer = nil
    nemotron = nil
    parakeet = nil
    speakerProcessor = nil
    speakerModelTask = nil
    speakerInput = nil
    speakerTask = nil
    speakerUnavailable = false
    activeEngine = nil
    dictationOwner = nil
    paused = false
    emit = nil
    dictationStartedAt = nil
  }

  private func startSpeechTranscriber(locale: String, vocabulary: [String], generation: Int) async throws {
    let ready = dictationOwner == nil ? nil : try await takePreparedDictation(locale: locale, generation: generation)
    try ensureActive(generation)
    let transcriber: SpeechTranscriber
    if let ready {
      transcriber = ready.transcriber
    } else {
      guard SpeechTranscriber.isAvailable,
        let supported = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: locale))
      else {
        throw LiveSTTError.unavailable("Apple SpeechTranscriber does not support this device or locale.")
      }
      try ensureActive(generation)
      transcriber = SpeechTranscriber(locale: supported, preset: .timeIndexedProgressiveTranscription)
      try await prepareApple(transcriber, generation: generation)
    }
    try ensureActive(generation)
    let analyzer: SpeechAnalyzer
    if let ready {
      analyzer = ready.analyzer
    } else if dictationOwner != nil {
      analyzer = SpeechAnalyzer(modules: [transcriber],
        options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .whileInUse))
    } else {
      analyzer = SpeechAnalyzer(modules: [transcriber])
    }
    if dictationOwner != nil && !vocabulary.isEmpty {
      // SpeechTranscriber currently ignores contextual strings; local correction
      // handles vocabulary until the framework supports recognition hints.
      let context = AnalysisContext()
      context.contextualStrings[.general] = Array(vocabulary.prefix(100))
      try await analyzer.setContext(context)
      try ensureActive(generation)
    }
    self.analyzer = analyzer
    resultsTask = Task {
      do {
        for try await result in transcriber.results {
          guard self.analyzer === analyzer else { return }
          self.emitAppleResult(
            text: result.text, start: result.range.start,
            end: CMTimeRangeGetEnd(result.range), final: result.isFinal)
        }
        try self.failIfStillRecording(generation)
      } catch {
        if self.analyzer === analyzer { await self.recognitionFailed(error, generation: generation) }
        throw error
      }
    }
    try await startAppleMicrophone(
      analyzer: analyzer, module: transcriber, generation: generation, preparedFormat: ready?.format)
  }

  private func startDictationTranscriber(
    locale: String, vocabulary: [String], generation: Int
  ) async throws {
    guard let supported = await DictationTranscriber.supportedLocale(
      equivalentTo: Locale(identifier: locale))
    else { throw LiveSTTError.unavailable("Apple DictationTranscriber does not support this locale.") }
    let transcriber = DictationTranscriber(
      locale: supported,
      contentHints: [.farField],
      transcriptionOptions: [.punctuation],
      reportingOptions: [.volatileResults, .frequentFinalization],
      attributeOptions: [.audioTimeRange])
    try await prepareApple(transcriber, generation: generation)
    try ensureActive(generation)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    if !vocabulary.isEmpty {
      let context = AnalysisContext()
      context.contextualStrings[.general] = Array(vocabulary.prefix(100))
      try await analyzer.setContext(context)
    }
    self.analyzer = analyzer
    resultsTask = Task {
      do {
        for try await result in transcriber.results {
          guard self.analyzer === analyzer else { return }
          self.emitAppleResult(
            text: result.text, start: result.range.start,
            end: CMTimeRangeGetEnd(result.range), final: result.isFinal)
        }
        try self.failIfStillRecording(generation)
      } catch {
        if self.analyzer === analyzer { await self.recognitionFailed(error, generation: generation) }
        throw error
      }
    }
    try await startAppleMicrophone(
      analyzer: analyzer, module: transcriber, generation: generation)
  }

  private func prepareApple(_ module: any SpeechModule, generation: Int) async throws {
    for _ in 0..<300 {
      try ensureActive(generation)
      switch await AssetInventory.status(forModules: [module]) {
      case .installed: return
      case .supported:
        emitDownloading()
        // A nil request means the asset was installed after the status check.
        guard let request = try await AssetInventory.assetInstallationRequest(supporting: [module])
        else { return }
        try await request.downloadAndInstall()
        return
      case .downloading:
        emitDownloading()
      case .unsupported:
        throw LiveSTTError.unavailable("The selected Apple language assets are unavailable.")
      @unknown default:
        throw LiveSTTError.unavailable("Unknown Apple language asset state.")
      }
      try await Task.sleep(for: .seconds(1))
    }
    throw LiveSTTError.unavailable("The Apple language assets did not finish downloading.")
  }

  private func emitDownloading() {
    // A replacement recognizer loads while the meeting is still recording.
    if !captureReady { emit?(["kind": "status", "state": "downloading"]) }
  }

  private func startAppleMicrophone(
    analyzer: SpeechAnalyzer, module: any SpeechModule, generation: Int, preparedFormat: AVAudioFormat? = nil
  ) async throws {
    let negotiatedFormat = preparedFormat == nil ? await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) : preparedFormat
    guard let format = negotiatedFormat else {
      throw LiveSTTError.audioFormat
    }
    try ensureActive(generation)
    // Dictation stays immediate; a meeting may lag for about two minutes and catch up.
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream(
      bufferingPolicy: dictationOwner == nil ? .bufferingOldest(1500) : .bufferingOldest(128))
    analyzerInput = continuation
    try startMicrophone { reader in
      self.processingTask = Task {
        defer { continuation.finish() }
        var converter: AVAudioConverter?
        var placed = false
        do {
          while let chunk = await reader.next() {
            guard self.analyzer === analyzer else { return }
            let buffer = chunk.audio
            if !placed {
              self.timeOffset = chunk.start
              placed = true
            }
            if converter?.inputFormat.isEqual(buffer.format) != true {
              converter = AVAudioConverter(from: buffer.format, to: format)
            }
            guard let converter else { throw LiveSTTError.audioFormat }
            let capacity = AVAudioFrameCount(
              ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 1024)
            var suppliedInput = false
            while true {
              guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else {
                throw LiveSTTError.audioFormat
              }
              var conversionError: NSError?
              let result = converter.convert(to: converted, error: &conversionError) {
                _, inputStatus in
                guard !suppliedInput else {
                  inputStatus.pointee = .noDataNow
                  return nil
                }
                suppliedInput = true
                inputStatus.pointee = .haveData
                return buffer
              }
              if let conversionError { throw conversionError }
              if converted.frameLength > 0 {
                switch continuation.yield(AnalyzerInput(buffer: converted)) {
                case .enqueued: break
                case .dropped: throw LiveSTTError.unavailable("Speech recognition fell behind audio capture.")
                // The analyzer let go of its input without reporting an error.
                default: throw LiveSTTError.unavailable("Speech recognition stopped accepting audio.")
                }
              }
              if result != .haveData || converted.frameLength == 0 { break }
            }
          }
        } catch {
          if self.analyzer === analyzer { await self.recognitionFailed(error, generation: generation) }
          throw error
        }
      }
    }
    if dictationOwner != nil {
      emit?(["kind": "status", "state": "listening", "engine": "apple-speech"])
    }
    // Capture and buffer the opening words while the analyzer starts.
    try await analyzer.start(inputSequence: stream)
    try ensureActive(generation)
  }

  private func emitAppleResult(text: AttributedString, start: CMTime, end: CMTime, final: Bool) {
    if !firstResultReported { reportDictationTiming("first-result"); firstResultReported = true }
    let offset = timeOffset
    let segmentEnd = CMTimeGetSeconds(end) + offset
    var event: [String: Any] = [
      "kind": "segment", "text": String(text.characters), "final": final,
      "start": CMTimeGetSeconds(start) + offset, "end": segmentEnd,
    ]
    // One range for the whole phrase includes its pauses, which the diarizer does not
    // mark as anyone's speech; per-run ranges let each word find its speaker.
    if final {
      event["runs"] = text.runs.map { run -> [String: Any] in
        var entry: [String: Any] = ["text": String(text[run.range].characters)]
        if let range = run[AttributeScopes.SpeechAttributes.TimeRangeAttribute.self],
          range.isValid, CMTimeGetSeconds(range.duration) > 0
        {
          entry["start"] = CMTimeGetSeconds(range.start) + offset
          entry["end"] = CMTimeGetSeconds(CMTimeRangeGetEnd(range)) + offset
        }
        return entry
      }
    }
    emit?(event)
    if final { relay?.confirm(through: segmentEnd) }
  }

  private func startNemotron(
    locale: String, vocabulary: [String], generation: Int
  ) async throws {
    emitDownloading()
    await LiveModelLoadGate.shared.acquire()
    let models: SharedNemotronMultilingualModels
    let key = "nemotron-\(locale)-2240ms"
    do {
      try ensureActive(generation)
      let variant = try await StreamingNemotronMultilingualAsrManager.downloadVariant(
        languageCode: locale, chunkMs: 2240)
      try ensureActive(generation)
      // Only the CoreML load is guarded: a process ended while downloading is no crash of it.
      let units = LiveModelCrashGuard.shared.begin(key)
      models = try await StreamingNemotronMultilingualAsrManager.preloadShared(
        from: variant,
        configuration: units.map { MLModelConfigurationUtils.defaultConfiguration(computeUnits: $0) })
      LiveModelCrashGuard.shared.finished(key)
      await LiveModelLoadGate.shared.release()
    } catch {
      LiveModelCrashGuard.shared.finished(key)
      await LiveModelLoadGate.shared.release()
      throw error
    }
    try ensureActive(generation)
    let manager = StreamingNemotronMultilingualAsrManager()
    try await manager.loadFromShared(models)
    await manager.setLanguage(locale)
    await manager.setCustomVocabulary(vocabulary.prefix(100).map { CustomVocabularyTerm(text: $0) })
    try ensureActive(generation)
    nemotron = manager
    try startMicrophone { reader in
      self.processingTask = Task {
        var last = ""
        var placed = false
        do {
          while let chunk = await reader.next() {
            guard self.nemotron === manager else { return }
            if !placed {
              self.timeOffset = chunk.start
              placed = true
            }
            _ = try await manager.process(audioBuffer: chunk.audio)
            guard self.nemotron === manager else { return }
            self.relay?.confirm(through: chunk.end)
            let text = await manager.getPartialTranscript()
            if text != last {
              let timings = await manager.getTokenTimings()
              guard self.nemotron === manager else { return }
              last = text
              self.emitSnapshot(text, final: false)
              self.emitWords(buildWordTimings(from: timings), includeLast: false)
            }
          }
        } catch {
          if self.nemotron === manager { await self.recognitionFailed(error, generation: generation) }
          throw error
        }
      }
    }
  }

  private func startParakeet(generation: Int) async throws {
    emitDownloading()
    await LiveModelLoadGate.shared.acquire()
    let models: AsrModels
    let key = "parakeet-ultra"
    do {
      try ensureActive(generation)
      let directory = try await AsrModels.download(version: .ultra)
      try ensureActive(generation)
      // Only the CoreML load is guarded: a process ended while downloading is no crash of it.
      let units = LiveModelCrashGuard.shared.begin(key)
      models = try await AsrModels.load(
        from: directory,
        configuration: units.map { MLModelConfigurationUtils.defaultConfiguration(computeUnits: $0) },
        version: .ultra)
      LiveModelCrashGuard.shared.finished(key)
      await LiveModelLoadGate.shared.release()
    } catch {
      LiveModelCrashGuard.shared.finished(key)
      await LiveModelLoadGate.shared.release()
      throw error
    }
    try ensureActive(generation)
    // The default 11 s chunk plus 2 s lookahead leaves short test recordings blank.
    let manager = SlidingWindowAsrManager(config: SlidingWindowAsrConfig(
      chunkSeconds: 3.0, leftContextSeconds: 2.0, rightContextSeconds: 0.5))
    try await manager.loadModels(models)
    try await manager.startStreaming()
    try ensureActive(generation)
    parakeet = manager
    resultsTask = Task {
      for await _ in await manager.transcriptionUpdates {
        let confirmed = await manager.confirmedTranscript
        let volatile = await manager.volatileTranscript
        guard self.parakeet === manager else { return }
        let text = [confirmed, volatile].filter { !$0.isEmpty }.joined(separator: " ")
        self.emitSnapshot(text, final: false)
      }
      guard self.parakeet === manager else { return }
      do { try self.failIfStillRecording(generation) } catch {
        await self.recognitionFailed(error, generation: generation)
      }
    }
    try startMicrophone { reader in
      self.processingTask = Task {
        while let chunk = await reader.next() {
          guard self.parakeet === manager else { return }
          await manager.streamAudio(chunk.audio)
          self.relay?.confirm(through: chunk.end)
        }
      }
    }
  }

  private func startMicrophone(consume: (AudioRelay.Reader) throws -> Void) throws {
    if let relay {
      // Replacing a recognizer: the microphone never stopped.
      let reader = relay.makeReader()
      if keepMissingAudio(), !reportedOverflow {
        reportGap("Speech recognition could not process a part of the audio; some speech may be missing here.")
      }
      try consume(reader)
      return
    }
    let relay = AudioRelay(capacitySeconds: 120)
    self.relay = relay
    if let speakerModelTask, !speakerUnavailable {
      let (speakerStream, input) = AsyncStream<SpeakerAudio>.makeStream(
        bufferingPolicy: .bufferingNewest(512))
      speakerInput = input
      speakerTask = Task {
        guard let speakerProcessor = await speakerModelTask.value else { return }
        for await chunk in speakerStream {
          if speakerUnavailable { break }
          do {
            if let update = try await speakerProcessor.process(chunk) {
              guard self.speakerProcessor === speakerProcessor else { return }
              emitSpeakerSegments(update.finalized)
              emitTentativeSpeakers(update)
            }
          } catch {
            guard self.speakerProcessor === speakerProcessor else { return }
            speakerUnavailable = true
            speakerInput?.finish()
            emit?(["kind": "speaker-status", "state": "unavailable", "message": error.localizedDescription])
            break
          }
        }
      }
    }
    do {
      try consume(relay.makeReader())
      try rebuildMicrophone()
    } catch {
      relay.finish()
      self.relay = nil
      speakerInput?.finish()
      throw error
    }
  }

  /// Opens the current input with a new engine and connects it to the running recording.
  private func rebuildMicrophone() throws {
    guard let relay else { throw LiveSTTError.unavailable("The microphone is not recording.") }
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .measurement)
    try session.setActive(true)
    audioEngine?.inputNode.removeTap(onBus: 0)
    audioEngine?.stop()
    let engine = AVAudioEngine()
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    // Installing a tap without a usable input raises an Objective-C exception and ends the app.
    guard format.sampleRate > 0, format.channelCount > 0 else { throw LiveSTTError.audioFormat }
    let audioProgress = progress
    let safetyBuffer = dictationOwner == nil ? buffer : nil
    let speakerContinuation = speakerInput
    let captureGeneration = generation
    let reportLevel = dictationOwner != nil
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in
      guard let copy = buffer.copied() else { return }
      let audioStart = audioProgress.capture(frames: copy.frameLength, sampleRate: copy.format.sampleRate)
      safetyBuffer?.append(copy, at: audioStart)
      let capturedAt = Date().timeIntervalSince1970
      if reportLevel, let channel = copy.floatChannelData?.pointee, copy.frameLength > 0 {
        let samples = UnsafeBufferPointer(start: channel, count: Int(copy.frameLength))
        let rms = sqrt(samples.reduce(Float(0)) { $0 + $1 * $1 } / Float(copy.frameLength))
        let level = min(1, max(0, rms * 10))
        Task { @MainActor [weak self] in
          guard let self, self.generation == captureGeneration else { return }
          if !self.firstAudioReported {
            self.firstAudioReported = true
            self.reportDictationTiming("first-audio", capturedAt: capturedAt)
          }
          self.emit?(["kind": "level", "value": level])
        }
      }
      if let channel = copy.floatChannelData?.pointee, let speakerContinuation {
        let samples = Array(UnsafeBufferPointer(start: channel, count: Int(copy.frameLength)))
        if case .dropped = speakerContinuation.yield(
          SpeakerAudio(samples: samples, sampleRate: copy.format.sampleRate)) {
          speakerContinuation.finish()
          Task { @MainActor [weak self] in
            guard let self, self.generation == captureGeneration, !self.speakerUnavailable else { return }
            self.speakerUnavailable = true
            self.speakerModelTask?.cancel()
            self.emit?(["kind": "speaker-status", "state": "unavailable", "message": "Speaker recognition fell behind audio capture."])
          }
        }
      }
      let duration = Double(copy.frameLength) / copy.format.sampleRate
      if !relay.append(copy, start: audioStart, duration: duration) {
        Task { @MainActor [weak self] in self?.audioOverflowed(generation: captureGeneration) }
      }
    }
    do {
      try engine.start()
      audioEngine = engine
    } catch {
      input.removeTap(onBus: 0)
      throw error
    }
  }

  private func stopMicrophone() {
    audioEngine?.inputNode.removeTap(onBus: 0)
    audioEngine?.stop()
    cancelMicrophoneRecovery()
    relay?.finish()
    speakerInput?.finish()
    try? AVAudioSession.sharedInstance().setActive(false)
  }

  private func emitSpeakerSegments(_ segments: [DiarizerSegment]) {
    for segment in segments {
      guard segment.endTime > segment.startTime else { continue }
      emit?([
        "kind": "speaker", "speaker": segment.speakerIndex,
        "start": segment.startTime, "end": segment.endTime,
      ])
    }
  }

  private func emitTentativeSpeakers(_ update: SpeakerUpdate) {
    emit?([
      "kind": "speaker-tentative",
      "turns": update.tentative.filter { $0.endTime > $0.startTime }.map {
        ["speaker": $0.speakerIndex, "start": $0.startTime, "end": $0.endTime] as [String: Any]
      },
      "through": update.through,
    ])
  }

  private func emitWords(_ words: [WordTiming], includeLast: Bool) {
    let count = includeLast ? words.count : max(0, words.count - 1)
    if count < emittedWordCount { emittedWordCount = 0 }
    guard count > emittedWordCount else { return }
    let added = words[emittedWordCount..<count].map { word in
      ["text": word.word, "start": word.startTime + timeOffset, "end": word.endTime + timeOffset] as [String: Any]
    }
    emittedWordCount = count
    emit?(["kind": "words", "words": added])
  }

  private func failCapture(_ error: Error) async {
    defer { if activeEngine == nil { prepareNextDictation() } }
    generation += 1
    stopMicrophone()
    emit?(["kind": "status", "state": "failed", "message": error.localizedDescription])
    if captureReady, dictationOwner == nil {
      notifyInBackground(title: "Meeting recording stopped", body: error.localizedDescription)
    }
    let analyzer = analyzer
    let parakeet = parakeet
    resultsTask?.cancel()
    clear()
    await analyzer?.cancelAndFinishNow()
    await parakeet?.cancel()
  }

  private func ensureActive(_ expectedGeneration: Int) throws {
    guard activeEngine != nil && generation == expectedGeneration else {
      throw LiveSTTError.unavailable("The STT test was stopped while preparing the model.")
    }
  }
}
