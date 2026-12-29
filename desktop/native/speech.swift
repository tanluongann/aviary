// Aviary Speech — macOS speech helper.
//
// One-shot mode (used by the push-to-talk dictation path):
//   aviary-speech --file <audio-file> [--lang en-US] [--out result.json]
//   stdout (or --out): one JSON line {"ok":true,"text":...,"onDevice":...,"locale":...}
//                      or {"ok":false,"error":...,"code":...}
//
// Session mode (used by read-aloud and hands-free barge-in):
//   aviary-speech --session <unix-socket> [--lang en-US]
//   The helper listens on the socket; the desktop main process connects and exchanges JSON lines:
//     -> {"cmd":"speak","id":"…","file":"/tmp/…mp3","captureFile":"/tmp/…wav","lang":"en-US"}
//     -> {"cmd":"stop"} / {"cmd":"shutdown"}
//     <- {"event":"started","id":…} / {"event":"finished","id":…}
//     streaming PCM: {"cmd":"speak_stream_start","id":…,"sampleRate":24000,"lang":"en-US"}
//                    {"cmd":"speak_stream_chunk","id":…,"pcm":"<base64 s16le mono>"}
//                    {"cmd":"speak_stream_end","id":…}
//     <- {"event":"barge_in","id":…} / {"event":"partial","id":…,"text":…}
//     <- {"event":"final","id":…,"text":…,"durationMs":…,"captureFile":…}
//     <- {"event":"stopped","id":…} / {"event":"cancelled","id":…}
//     <- {"event":"error","id":…,"error":…}
//
// Playback goes through an AVAudioEngine output node with voice processing enabled, so macOS's
// acoustic echo cancellation removes Aviary's own voice from the microphone. While speaking, the
// helper detects the human's speech (the system speech-activity event on macOS 14+, or a quiet energy
// VAD on 13), stops the reply at once, then streams the microphone into SFSpeechRecognizer until the
// human pauses. The captured PCM is also written as 16 kHz mono WAV for the chat's voice-note path.

import Foundation
import Speech
import AVFoundation
import Darwin

signal(SIGPIPE, SIG_IGN)

func logError(_ message: String) {
  FileHandle.standardError.write(("[aviary-speech] " + message + "\n").data(using: .utf8)!)
}

func emit(_ object: [String: Any], to outputPath: String) {
  guard let data = try? JSONSerialization.data(withJSONObject: object, options: []),
        let line = String(data: data, encoding: .utf8) else { return }
  if !outputPath.isEmpty {
    try? (line + "\n").write(toFile: outputPath, atomically: true, encoding: .utf8)
  } else {
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
  }
}

func fail(_ message: String, code: String, outputPath: String) -> Never {
  emit(["ok": false, "error": message, "code": code], to: outputPath)
  exit(1)
}

func waitForAuthorization(outputPath: String) -> SFSpeechRecognizerAuthorizationStatus {
  var authStatus: SFSpeechRecognizerAuthorizationStatus = .notDetermined
  var authDone = false
  SFSpeechRecognizer.requestAuthorization { status in
    authStatus = status
    authDone = true
  }
  let deadline = Date().addingTimeInterval(15)
  while !authDone && Date() < deadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
  }
  return authStatus
}

func authorizationMessage(_ status: SFSpeechRecognizerAuthorizationStatus) -> (String, String)? {
  switch status {
  case .authorized:
    return nil
  case .denied:
    return ("speech recognition permission was denied — enable Aviary in System Settings → Privacy & Security → Speech Recognition", "denied")
  case .restricted:
    return ("speech recognition is restricted on this Mac", "restricted")
  case .notDetermined:
    return ("speech recognition permission was not granted", "not-determined")
  @unknown default:
    return ("speech recognition permission is unavailable", "unknown")
  }
}

func normalizedLocale(_ language: String) -> String {
  let id = language.replacingOccurrences(of: "_", with: "-")
  return id.isEmpty ? "en-US" : id
}

// ---- one-shot clip transcription ---------------------------------------------------------------

func runClip(filePath: String, language: String, outputPath: String) -> Never {
  guard !filePath.isEmpty else { fail("no audio file was provided", code: "usage", outputPath: outputPath) }
  guard FileManager.default.fileExists(atPath: filePath) else { fail("audio file not found", code: "missing-file", outputPath: outputPath) }
  let localeId = normalizedLocale(language)
  let authStatus = waitForAuthorization(outputPath: outputPath)
  if let (message, code) = authorizationMessage(authStatus) { fail(message, code: code, outputPath: outputPath) }

  // macOS 26's SpeechAnalyzer works without Siri & Dictation enabled; prefer it when available.
  if #available(macOS 26.0, *), SpeechTranscriber.isAvailable {
    let url = URL(fileURLWithPath: filePath)
    let modern = runAsyncSync({ try await transcribeFileWithAnalyzer(url: url, localeId: localeId) }, timeout: 60)
    switch modern {
    case .success(let result):
      emit(["ok": true, "text": result.text, "onDevice": true, "locale": result.locale], to: outputPath)
      exit(0)
    case .failure(let error):
      logError("SpeechAnalyzer failed (\(error.localizedDescription)); trying SFSpeechRecognizer")
    }
  }

  guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else {
    fail("speech recognition is not available for \(localeId)", code: "unavailable", outputPath: outputPath)
  }
  let availableDeadline = Date().addingTimeInterval(3)
  while !recognizer.isAvailable && Date() < availableDeadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.1))
  }
  guard recognizer.isAvailable else {
    fail("speech recognition is unavailable right now — check Siri & Dictation settings", code: "unavailable", outputPath: outputPath)
  }

  let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: filePath))
  request.shouldReportPartialResults = false
  request.taskHint = .dictation
  let onDevice = recognizer.supportsOnDeviceRecognition
  if onDevice { request.requiresOnDeviceRecognition = true }

  var bestText = ""
  var failureMessage: String?
  var finished = false
  let task = recognizer.recognitionTask(with: request) { result, error in
    if let result = result {
      let text = result.bestTranscription.formattedString
      if !text.isEmpty { bestText = text }
      if result.isFinal { finished = true }
    }
    if let error = error {
      if bestText.isEmpty { failureMessage = error.localizedDescription }
      finished = true
    }
  }
  let deadline = Date().addingTimeInterval(55)
  while !finished && Date() < deadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
  }
  task.cancel()
  if let message = failureMessage { fail(message, code: "recognition-failed", outputPath: outputPath) }
  if !finished { fail("speech recognition timed out", code: "timeout", outputPath: outputPath) }
  let text = bestText.trimmingCharacters(in: .whitespacesAndNewlines)
  if text.isEmpty { fail("no speech was recognized", code: "empty", outputPath: outputPath) }
  emit(["ok": true, "text": text, "onDevice": onDevice, "locale": localeId], to: outputPath)
  exit(0)
}

// ---- session mode ------------------------------------------------------------------------------

func copyBuffer(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
  guard let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else { return nil }
  copy.frameLength = buffer.frameLength
  let channels = Int(buffer.format.channelCount)
  if buffer.format.commonFormat == .pcmFormatFloat32, !buffer.format.isInterleaved,
     let src = buffer.floatChannelData, let dst = copy.floatChannelData {
    for channel in 0..<channels {
      memcpy(dst[channel], src[channel], Int(buffer.frameLength) * MemoryLayout<Float>.size)
    }
    return copy
  }
  if buffer.format.commonFormat == .pcmFormatInt16, !buffer.format.isInterleaved,
     let src = buffer.int16ChannelData, let dst = copy.int16ChannelData {
    for channel in 0..<channels {
      memcpy(dst[channel], src[channel], Int(buffer.frameLength) * MemoryLayout<Int16>.size)
    }
    return copy
  }
  let srcList = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
  let dstList = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
  for (index, srcBuffer) in srcList.enumerated() where index < dstList.count {
    if let srcData = srcBuffer.mData, let dstData = dstList[index].mData {
      memcpy(dstData, srcData, Int(srcBuffer.mDataByteSize))
    }
  }
  return copy
}

func bufferDuration(_ buffers: [AVAudioPCMBuffer]) -> Double {
  guard let first = buffers.first else { return 0 }
  let rate = first.format.sampleRate
  guard rate > 0 else { return 0 }
  let frames = buffers.reduce(0) { $0 + Int($1.frameLength) }
  return Double(frames) / rate
}

func rms(_ buffer: AVAudioPCMBuffer) -> Float {
  let frames = Int(buffer.frameLength)
  guard frames > 0 else { return 0 }
  let format = buffer.format
  let channels = Int(format.channelCount)
  guard channels > 0 else { return 0 }
  func channelRMS(_ samples: UnsafePointer<Float>, count: Int, stride: Int = 1) -> Float {
    guard count > 0 else { return 0 }
    var sum: Double = 0
    var index = 0
    for _ in 0..<count {
      let value = Double(samples[index])
      sum += value * value
      index += stride
    }
    return Float(sqrt(sum / Double(count)))
  }
  func channelRMS16(_ samples: UnsafePointer<Int16>, count: Int, stride: Int = 1) -> Float {
    guard count > 0 else { return 0 }
    var sum: Double = 0
    var index = 0
    for _ in 0..<count {
      let value = Double(samples[index]) / 32768.0
      sum += value * value
      index += stride
    }
    return Float(sqrt(sum / Double(count)))
  }
  var best: Float = 0
  if format.commonFormat == .pcmFormatFloat32, let data = buffer.floatChannelData {
    if format.isInterleaved {
      for channel in 0..<channels {
        best = max(best, channelRMS(data[0].advanced(by: channel), count: frames, stride: channels))
      }
    } else {
      for channel in 0..<channels {
        best = max(best, channelRMS(data[channel], count: frames))
      }
    }
  } else if format.commonFormat == .pcmFormatInt16, let data = buffer.int16ChannelData {
    if format.isInterleaved {
      for channel in 0..<channels {
        best = max(best, channelRMS16(data[0].advanced(by: channel), count: frames, stride: channels))
      }
    } else {
      for channel in 0..<channels {
        best = max(best, channelRMS16(data[channel], count: frames))
      }
    }
  }
  return best
}

/** Convert collected input buffers (the tap format) to 16 kHz mono 16-bit WAV data. */
func wavFromBuffers(_ buffers: [AVAudioPCMBuffer]) -> Data? {
  guard let sourceFormat = buffers.first?.format,
        let targetFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
        let converter = AVAudioConverter(from: sourceFormat, to: targetFormat) else { return nil }
  let totalInput = buffers.reduce(0) { $0 + Int($1.frameLength) }
  guard totalInput > 0 else { return nil }
  var pcm = Data()

  func appendConverted(_ out: AVAudioPCMBuffer) {
    let list = UnsafeMutableAudioBufferListPointer(out.mutableAudioBufferList)
    guard let first = list.first, let data = first.mData, first.mDataByteSize > 0 else { return }
    pcm.append(data.assumingMemoryBound(to: UInt8.self), count: Int(first.mDataByteSize))
  }

  // The input node delivers non-interleaved Float32 on macOS; concatenate those buffers so the
  // resampler runs once over the whole utterance and keeps its filter state continuous.
  if sourceFormat.commonFormat == .pcmFormatFloat32, !sourceFormat.isInterleaved,
     let combined = AVAudioPCMBuffer(pcmFormat: sourceFormat, frameCapacity: AVAudioFrameCount(totalInput)) {
    combined.frameLength = AVAudioFrameCount(totalInput)
    let channels = Int(sourceFormat.channelCount)
    if let dst = combined.floatChannelData {
      for channel in 0..<channels {
        var offset = 0
        for buffer in buffers {
          guard let src = buffer.floatChannelData?[channel] else { continue }
          memcpy(dst[channel].advanced(by: offset), src, Int(buffer.frameLength) * MemoryLayout<Float>.size)
          offset += Int(buffer.frameLength)
        }
      }
      var consumed = false
      let ratio = targetFormat.sampleRate / sourceFormat.sampleRate
      let capacity = AVAudioFrameCount(Double(totalInput) * ratio) + 1024
      guard let out = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return nil }
      let inputBlock: AVAudioConverterInputBlock = { _, status in
        if consumed {
          status.pointee = .endOfStream
          return nil
        }
        consumed = true
        status.pointee = .haveData
        return combined
      }
      var error: NSError?
      let status = converter.convert(to: out, error: &error, withInputFrom: inputBlock)
      if status == .haveData || status == .endOfStream { appendConverted(out) }
    }
  } else {
    for buffer in buffers {
      let ratio = targetFormat.sampleRate / sourceFormat.sampleRate
      let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 256
      guard let out = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { continue }
      var consumed = false
      let inputBlock: AVAudioConverterInputBlock = { _, status in
        if consumed {
          status.pointee = .endOfStream
          return nil
        }
        consumed = true
        status.pointee = .haveData
        return buffer
      }
      var error: NSError?
      let status = converter.convert(to: out, error: &error, withInputFrom: inputBlock)
      if status == .haveData || status == .endOfStream { appendConverted(out) }
    }
  }
  guard !pcm.isEmpty else { return nil }
  let sampleRate: UInt32 = 16000
  let channels: UInt16 = 1
  let bits: UInt16 = 16
  let byteRate = sampleRate * UInt32(channels * bits / 8)
  let blockAlign = channels * bits / 8
  var wav = Data()
  wav.append("RIFF".data(using: .ascii)!)
  func appendUInt32(_ value: UInt32) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { wav.append(contentsOf: $0) }
  }
  func appendUInt16(_ value: UInt16) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { wav.append(contentsOf: $0) }
  }
  appendUInt32(UInt32(36 + pcm.count))
  wav.append("WAVE".data(using: .ascii)!)
  wav.append("fmt ".data(using: .ascii)!)
  appendUInt32(16)
  appendUInt16(1)
  appendUInt16(channels)
  appendUInt32(sampleRate)
  appendUInt32(byteRate)
  appendUInt16(blockAlign)
  appendUInt16(bits)
  wav.append("data".data(using: .ascii)!)
  appendUInt32(UInt32(pcm.count))
  wav.append(pcm)
  return wav
}


// ---- macOS 26 SpeechAnalyzer path -------------------------------------------------------------
// SFSpeechRecognizer depends on the system Siri & Dictation switch and fails with "Siri and
// Dictation are disabled" when that switch is off. SpeechAnalyzer/SpeechTranscriber is the on-device
// successor on macOS 26 and does not depend on that switch, so it is preferred there; the legacy
// recognizer stays as the fallback for older systems.

final class AsyncBox<T>: @unchecked Sendable {
  var value: Result<T, Error>?
}

func runAsyncSync<T>(_ work: @escaping () async throws -> T, timeout: TimeInterval) -> Result<T, Error> {
  let box = AsyncBox<T>()
  let done = DispatchSemaphore(value: 0)
  let task = Task {
    do {
      box.value = .success(try await work())
    } catch {
      box.value = .failure(error)
    }
    done.signal()
  }
  let deadline = Date().addingTimeInterval(timeout)
  while done.wait(timeout: .now()) == .timedOut {
    if Date() >= deadline {
      task.cancel()
      return .failure(NSError(
        domain: "AviarySpeech",
        code: 3,
        userInfo: [NSLocalizedDescriptionKey: "speech recognition timed out"]
      ))
    }
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
  }
  return box.value ?? .failure(NSError(
    domain: "AviarySpeech",
    code: 4,
    userInfo: [NSLocalizedDescriptionKey: "speech recognition returned no result"]
  ))
}

@available(macOS 26.0, *)
func transcribeFileWithAnalyzer(url: URL, localeId: String) async throws -> (text: String, locale: String) {
  guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: localeId)) else {
    throw NSError(
      domain: "AviarySpeech",
      code: 1,
      userInfo: [NSLocalizedDescriptionKey: "speech transcription is not available for \(localeId)"]
    )
  }
  let transcriber = SpeechTranscriber(locale: supported, preset: .transcription)
  if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
    try await request.downloadAndInstall()
  }
  let analyzer = SpeechAnalyzer(modules: [transcriber])
  let collector = Task { () throws -> String in
    var text = ""
    for try await result in transcriber.results where result.isFinal {
      text += String(result.text.characters)
    }
    return text
  }
  let file = try AVAudioFile(forReading: url)
  do {
    if let last = try await analyzer.analyzeSequence(from: file) {
      try await analyzer.finalizeAndFinish(through: last)
    } else {
      await analyzer.cancelAndFinishNow()
      throw NSError(
        domain: "AviarySpeech",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "no speech was recognized"]
      )
    }
    let text = try await collector.value.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty {
      throw NSError(
        domain: "AviarySpeech",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "no speech was recognized"]
      )
    }
    return (text, supported.identifier.replacingOccurrences(of: "_", with: "-"))
  } catch {
    await analyzer.cancelAndFinishNow()
    throw error
  }
}

@available(macOS 26.0, *)
final class AnalyzerStreamSession: @unchecked Sendable {
  private let localeId: String
  private let sourceFormat: AVAudioFormat
  private let queue: DispatchQueue
  private let onPartial: (String) -> Void
  private let onFinal: (String) -> Void
  private let onError: (String) -> Void

  private var transcriber: SpeechTranscriber?
  private var analyzer: SpeechAnalyzer?
  private var continuation: AsyncStream<AnalyzerInput>.Continuation?
  private var analysisTask: Task<Void, Error>?
  private var collectorTask: Task<Void, Error>?
  private var converter: AVAudioConverter?
  private var targetFormat: AVAudioFormat?
  private var pending: [AVAudioPCMBuffer] = []
  private var ready = false
  private var finishRequested = false
  private var finishing = false
  private var cancelling = false
  private var done = false
  private var finalizedText = ""
  private var volatileText = ""

  init(
    localeId: String,
    sourceFormat: AVAudioFormat,
    queue: DispatchQueue,
    onPartial: @escaping (String) -> Void,
    onFinal: @escaping (String) -> Void,
    onError: @escaping (String) -> Void
  ) {
    self.localeId = localeId
    self.sourceFormat = sourceFormat
    self.queue = queue
    self.onPartial = onPartial
    self.onFinal = onFinal
    self.onError = onError
  }

  func start() {
    let localeId = self.localeId
    let sourceFormat = self.sourceFormat
    Task { [weak self] in
      guard let self = self else { return }
      do {
        guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: localeId)) else {
          throw NSError(
            domain: "AviarySpeech",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: "speech transcription is not available for \(localeId)"]
          )
        }
        let transcriber = SpeechTranscriber(locale: supported, preset: .progressiveTranscription)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
          try await request.downloadAndInstall()
        }
        guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
          throw NSError(
            domain: "AviarySpeech",
            code: 5,
            userInfo: [NSLocalizedDescriptionKey: "speech transcription audio format is unavailable"]
          )
        }
        guard let converter = AVAudioConverter(from: sourceFormat, to: target) else {
          throw NSError(
            domain: "AviarySpeech",
            code: 6,
            userInfo: [NSLocalizedDescriptionKey: "speech transcription could not convert microphone audio"]
          )
        }
        let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        self.queue.async {
          if self.cancelling || self.done {
            continuation.finish()
            return
          }
          self.transcriber = transcriber
          self.analyzer = analyzer
          self.continuation = continuation
          self.converter = converter
          self.targetFormat = target

          let collector = Task { [weak self] () throws -> Void in
            do {
              for try await result in transcriber.results {
                self?.queue.async { self?.handleResult(result) }
              }
            } catch {
              self?.queue.async { self?.fail(error) }
            }
          }
          self.collectorTask = collector

          Task { [weak self] in
            guard let self = self else { return }
            do {
              try await analyzer.prepareToAnalyze(in: target)
              let analysis = Task { try await analyzer.start(inputSequence: stream) }
              self.queue.async {
                self.analysisTask = analysis
                if self.cancelling || self.done {
                  analysis.cancel()
                  continuation.finish()
                  return
                }
                self.ready = true
                self.flushPending()
                if self.finishRequested { self.finishNow() }
              }
            } catch {
              self.queue.async { self.fail(error) }
            }
          }
        }
      } catch {
        self.queue.async { self.fail(error) }
      }
    }
  }

  func append(_ buffer: AVAudioPCMBuffer) {
    if cancelling || done || finishing || finishRequested { return }
    if !ready {
      if let copy = copyBuffer(buffer) { pending.append(copy) }
      return
    }
    convertAndYield(buffer, end: false)
  }

  private func flushPending() {
    let buffers = pending
    pending = []
    for buffer in buffers { convertAndYield(buffer, end: false) }
  }

  private func convertAndYield(_ input: AVAudioPCMBuffer?, end: Bool) {
    guard let converter = converter, let target = targetFormat, let continuation = continuation else { return }
    let capacity = AVAudioFrameCount(Double(input?.frameLength ?? 1024) * target.sampleRate / sourceFormat.sampleRate) + 1024
    guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
    var consumed = false
    var error: NSError?
    _ = converter.convert(to: output, error: &error) { _, status in
      if let input = input {
        if consumed {
          status.pointee = end ? .endOfStream : .noDataNow
          return nil
        }
        consumed = true
        status.pointee = .haveData
        return input
      }
      status.pointee = .endOfStream
      return nil
    }
    if output.frameLength > 0 {
      continuation.yield(AnalyzerInput(buffer: output))
    }
    if let error = error {
      fail(error)
    }
  }

  private func handleResult(_ result: SpeechTranscriber.Result) {
    guard !cancelling, !done else { return }
    let text = String(result.text.characters)
    if result.isFinal {
      finalizedText += text
      volatileText = ""
    } else {
      volatileText = text
    }
    onPartial(combinedText())
  }

  private func combinedText() -> String {
    (finalizedText + volatileText).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  func finish() {
    if cancelling || done || finishing { return }
    if !ready {
      finishRequested = true
      return
    }
    finishNow()
  }

  private func finishNow() {
    guard !finishing, !cancelling, !done else { return }
    finishing = true
    convertAndYield(nil, end: true)
    continuation?.finish()
    let analysis = analysisTask
    let collector = collectorTask
    let analyzer = self.analyzer
    Task { [weak self] in
      do {
        try await analysis?.value
        try await analyzer?.finalizeAndFinishThroughEndOfInput()
        try await collector?.value
        self?.queue.async {
          guard let self = self, !self.cancelling, !self.done else { return }
          self.done = true
          self.finishing = false
          self.onFinal(self.combinedText())
        }
      } catch {
        self?.queue.async { self?.fail(error) }
      }
    }
  }

  private func fail(_ error: Error) {
    guard !cancelling, !done else { return }
    cancelling = true
    done = true
    continuation?.finish()
    analysisTask?.cancel()
    collectorTask?.cancel()
    if let analyzer = analyzer {
      Task { await analyzer.cancelAndFinishNow() }
    }
    onError(error.localizedDescription)
  }

  func cancel() {
    if done || cancelling { return }
    cancelling = true
    done = true
    continuation?.finish()
    analysisTask?.cancel()
    collectorTask?.cancel()
    if let analyzer = analyzer {
      Task { await analyzer.cancelAndFinishNow() }
    }
  }
}

/** Collapse a multichannel device's input to the loudest mono channel. Voice-processing I/O on some
    audio interfaces exposes many channels (7 on the laptop's current input device); sending all of them
    to the recogniser dilutes the signal and can route the microphone to the wrong downmix. */
func normalizeInputBuffer(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer {
  let format = buffer.format
  if format.channelCount == 1, format.commonFormat == .pcmFormatFloat32, !format.isInterleaved {
    return buffer
  }
  guard format.commonFormat == .pcmFormatFloat32,
        let data = buffer.floatChannelData,
        let monoFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false),
        let mono = AVAudioPCMBuffer(pcmFormat: monoFormat, frameCapacity: buffer.frameLength),
        let dst = mono.floatChannelData?[0] else {
    return buffer
  }
  let frames = Int(buffer.frameLength)
  mono.frameLength = buffer.frameLength
  let channels = Int(format.channelCount)
  var best = 0
  var bestEnergy: Double = -1
  if format.isInterleaved {
    let base = data[0]
    for channel in 0..<channels {
      var sum = 0.0
      var index = channel
      for _ in 0..<frames {
        let value = Double(base[index])
        sum += value * value
        index += channels
      }
      if sum > bestEnergy {
        bestEnergy = sum
        best = channel
      }
    }
    var index = best
    for frame in 0..<frames {
      dst[frame] = base[index]
      index += channels
    }
  } else {
    for channel in 0..<channels {
      let values = data[channel]
      var sum = 0.0
      for frame in 0..<frames {
        let value = Double(values[frame])
        sum += value * value
      }
      if sum > bestEnergy {
        bestEnergy = sum
        best = channel
      }
    }
    memcpy(dst, data[best], frames * MemoryLayout<Float>.size)
  }
  return mono
}

final class VoiceSession {
  let socketPath: String
  private var serverFD: Int32 = -1
  private var clientFD: Int32 = -1
  private let writeLock = NSLock()
  private let queue = DispatchQueue(label: "net.aviary.speech.session")

  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()
  private var playerAttached = false
  private var connectedFormat: AVAudioFormat?
  private var tapInstalled = false
  private var tapFormat: AVAudioFormat?
  private var voiceProcessingEnabled = false
  private var voiceProcessingTried = false
  private var mutedActivityListener = false
  private var micPromptRequested = false

  private var playingId: String?
  private var playingStartedAt = Date()
  private var pendingLanguage = "en-US"
  private var playSerial = 0
  private var pendingCaptureFile: String?
  private var playingCaptureFile: String?
  private var streamFormat: AVAudioFormat?
  private var streamEnded = false
  private var streamPending = 0
  private var streamHadAudio = false

  private var listeningId: String?
  private var recognizer: SFSpeechRecognizer?
  private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
  private var recognitionTask: SFSpeechRecognitionTask?
  private var recognitionEnding = false
  private var listeningStartedAt = Date()
  private var lastVoiceAt = Date()
  private var latestPartial = ""
  private var modernAnalyzer: AnyObject?
  private var callActive = false
  private var callListening = false
  private var callCaptureDir: String?
  private var callPendingId: String?
  private var callUtteranceSeq = 0
  private var silenceTimer: DispatchSourceTimer?
  private var endFallback: DispatchWorkItem?
  private var capturedBuffers: [AVAudioPCMBuffer] = []
  private var preRoll: [AVAudioPCMBuffer] = []
  private var vadRun = 0
  private let preRollLimit = 24

  init(socketPath: String, language: String) {
    self.socketPath = socketPath
    self.pendingLanguage = language
  }

  private func requestSessionPermissions() {
    DispatchQueue.main.async { [weak self] in
      if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
        self?.queue.async { self?.requestMicrophoneAccess() }
      }
      if SFSpeechRecognizer.authorizationStatus() == .notDetermined {
        SFSpeechRecognizer.requestAuthorization { status in
          logError("speech recognition authorization \(status.rawValue)")
        }
      }
      if #available(macOS 26.0, *), SpeechTranscriber.isAvailable {
        Task {
          if let supported = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: self?.pendingLanguage ?? "en-US")) {
            let transcriber = SpeechTranscriber(locale: supported, preset: .progressiveTranscription)
            if let request = try? await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
              try? await request.downloadAndInstall()
            }
          }
        }
      }
    }
  }

  func run() -> Never {
    requestSessionPermissions()
    unlink(socketPath)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
      logError("socket() failed")
      exit(1)
    }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(socketPath.utf8)
    let pathCapacity = MemoryLayout.size(ofValue: address.sun_path)
    let maxLength = pathCapacity - 1
    guard pathBytes.count <= maxLength else {
      logError("socket path is too long")
      exit(1)
    }
    withUnsafeMutablePointer(to: &address.sun_path) { pointer in
      pointer.withMemoryRebound(to: UInt8.self, capacity: pathCapacity) { raw in
        for index in 0..<pathCapacity { raw[index] = 0 }
        for (index, byte) in pathBytes.enumerated() { raw[index] = byte }
      }
    }
    let length = socklen_t(MemoryLayout<sockaddr_un>.size)
    let bound = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, length) }
    }
    guard bound == 0 else {
      logError("bind() failed: \(String(cString: strerror(errno)))")
      exit(1)
    }
    chmod(socketPath, 0o600)
    guard listen(fd, 1) == 0 else {
      logError("listen() failed")
      exit(1)
    }
    serverFD = fd

    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let client = accept(fd, nil, nil)
      guard let self = self else { exit(0) }
      if client < 0 { exit(1) }
      self.serverFD = -1
      close(fd)
      unlink(self.socketPath)
      self.clientFD = client
      self.readLoop(fd: client)
    }
    RunLoop.main.run()
    exit(0)
  }

  private func readLoop(fd: Int32) -> Never {
    var buffer = Data()
    var chunk = [UInt8](repeating: 0, count: 4096)
    while true {
      let count = read(fd, &chunk, chunk.count)
      if count <= 0 { break }
      buffer.append(chunk, count: count)
      while let newline = buffer.firstIndex(of: 0x0A) {
        let line = buffer.subdata(in: buffer.startIndex..<newline)
        buffer.removeSubrange(buffer.startIndex...newline)
        if let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] {
          queue.async { [weak self] in self?.handle(object) }
        }
      }
    }
    queue.async { [weak self] in self?.clientClosed() }
    // Give the queued cleanup a moment, then end the helper; closing the socket ends the session.
    usleep(150_000)
    exit(0)
  }

  private func send(_ event: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: event, options: []) else { return }
    var line = data
    line.append(0x0A)
    writeLock.lock()
    defer { writeLock.unlock() }
    let fd = clientFD
    guard fd >= 0 else { return }
    line.withUnsafeBytes { raw in
      guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return }
      var offset = 0
      while offset < raw.count {
        let written = write(fd, base.advanced(by: offset), raw.count - offset)
        if written <= 0 { break }
        offset += written
      }
    }
  }

  private func handle(_ command: [String: Any]) {
    switch command["cmd"] as? String {
    case "speak":
      startSpeak(command)
    case "speak_stream_start":
      startSpeakStream(command)
    case "speak_stream_chunk":
      appendSpeakStreamChunk(command)
    case "speak_stream_end":
      endSpeakStream(command)
    case "stop":
      stopEverything(emitStopped: true)
    case "call_start":
      startCall(command)
    case "call_stop":
      stopCall()
    case "call_listen":
      if callActive { startCallListening() }
    case "shutdown":
      stopEverything(emitStopped: false)
      send(["event": "bye"])
      close(clientFD)
      clientFD = -1
      exit(0)
    default:
      break
    }
  }

  private func clientClosed() {
    stopEverything(emitStopped: false)
    close(clientFD)
    clientFD = -1
    exit(0)
  }

  // ---- engine + audio graph ----

  private func prepareEngine(format: AVAudioFormat) throws {
    if !playerAttached {
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: format)
      playerAttached = true
      connectedFormat = format
    } else if connectedFormat?.sampleRate != format.sampleRate || connectedFormat?.channelCount != format.channelCount {
      engine.stop()
      engine.disconnectNodeOutput(player)
      engine.connect(player, to: engine.mainMixerNode, format: format)
      connectedFormat = format
    }
    if !voiceProcessingEnabled && !voiceProcessingTried {
      let permission = AVCaptureDevice.authorizationStatus(for: .audio)
      if permission == .notDetermined {
        // Ask once, asynchronously; playback still starts on the plain output path while the prompt
        // is pending, and a later reply uses voice processing once the person allows the microphone.
        requestMicrophoneAccess()
      } else if permission == .authorized {
        voiceProcessingTried = true
        do {
          try engine.inputNode.setVoiceProcessingEnabled(true)
          voiceProcessingEnabled = engine.inputNode.isVoiceProcessingEnabled
          if voiceProcessingEnabled {
            installTap()
            logError("voice processing enabled (echo-cancelled tap VAD)")
          }
        } catch {
          logError("voice processing unavailable: \(error.localizedDescription)")
          voiceProcessingEnabled = false
        }
      }
    }
  }

  private func installTap() {
    guard !tapInstalled else { return }
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.channelCount > 0, format.sampleRate > 0 else {
      logError("input node has no usable format")
      return
    }
    let monoFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false)
    tapFormat = monoFormat ?? format
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
      guard let copy = copyBuffer(buffer) else { return }
      self?.queue.async { self?.handleInputBuffer(copy) }
    }
    tapInstalled = true
    logError("input tap format: \(format.sampleRate) Hz, \(format.channelCount) ch, \(format.commonFormat.rawValue) -> mono analysis")
  }

  private func startEngine() throws {
    if engine.isRunning { return }
    engine.prepare()
    do {
      try engine.start()
    } catch {
      // A denied microphone or an unsupported voice-processing route must not silence the reply.
      if voiceProcessingEnabled {
        logError("voice-processing engine failed (\(error.localizedDescription)); falling back to playback only")
        engine.stop()
        if tapInstalled {
          engine.inputNode.removeTap(onBus: 0)
          tapInstalled = false
        }
        try? engine.inputNode.setVoiceProcessingEnabled(false)
        voiceProcessingEnabled = false
        mutedActivityListener = false
        engine.prepare()
        try engine.start()
      } else {
        throw error
      }
    }
  }

  private func stopEngine() {
    endFallback?.cancel()
    endFallback = nil
    silenceTimer?.cancel()
    silenceTimer = nil
    if engine.isRunning { engine.stop() }
    player.stop()
    if voiceProcessingEnabled {
      engine.inputNode.isVoiceProcessingInputMuted = false
    }
    preRoll = []
    vadRun = 0
  }

  // ---- speech playback ----

  private func startSpeak(_ command: [String: Any]) {
    guard let id = command["id"] as? String, let file = command["file"] as? String else {
      send(["event": "error", "error": "speak needs id and file"])
      return
    }
    let lang = normalizedLocale(command["lang"] as? String ?? pendingLanguage)
    pendingLanguage = lang
    // A new reply supersedes any old playback, idle call listening and any still-listening barge-in.
    callListening = false
    callPendingId = nil
    if let previous = playingId {
      send(["event": "stopped", "id": previous])
    }
    cancelListening(emitCancelled: true)
    playSerial += 1
    let serial = playSerial
    playingId = nil
    streamFormat = nil
    streamEnded = false
    streamPending = 0
    streamHadAudio = false
    player.stop()
    if engine.isRunning { engine.stop() }

    do {
      let audioFile = try AVAudioFile(forReading: URL(fileURLWithPath: file))
      let frames = AVAudioFrameCount(audioFile.length)
      guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: audioFile.processingFormat, frameCapacity: frames) else {
        send(["event": "error", "id": id, "error": "the audio file is empty"])
        return
      }
      try audioFile.read(into: buffer)
      try prepareEngine(format: buffer.format)
      try startEngine()
      playingId = id
      playingStartedAt = Date()
      pendingCaptureFile = command["captureFile"] as? String
      playingCaptureFile = pendingCaptureFile
      preRoll = []
      vadRun = 0
      if voiceProcessingEnabled {
        engine.inputNode.isVoiceProcessingInputMuted = false
      }
      player.scheduleBuffer(buffer, at: nil, options: [], completionCallbackType: .dataPlayedBack) { [weak self] _ in
        self?.queue.async { self?.playbackFinished(serial: serial, id: id) }
      }
      player.play()
      send(["event": "started", "id": id])
    } catch {
      send(["event": "error", "id": id, "error": error.localizedDescription])
      stopEverything(emitStopped: false)
    }
  }

  private func playbackFinished(serial: Int, id: String) {
    guard serial == playSerial, playingId == id else { return }
    playingId = nil
    playingCaptureFile = nil
    streamFormat = nil
    streamEnded = false
    streamPending = 0
    streamHadAudio = false
    if callActive {
      if voiceProcessingEnabled { engine.inputNode.isVoiceProcessingInputMuted = false }
      preRoll = []
      vadRun = 0
      send(["event": "finished", "id": id])
      startCallListening()
      return
    }
    stopEngine()
    send(["event": "finished", "id": id])
  }

  // ---- streaming PCM playback ----

  private func startSpeakStream(_ command: [String: Any]) {
    guard let id = command["id"] as? String,
          let rate = (command["sampleRate"] as? NSNumber)?.doubleValue,
          rate >= 8000, rate <= 96000,
          let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false)
    else {
      send(["event": "error", "error": "speak_stream_start needs id and a valid sampleRate"])
      return
    }
    let channels = (command["channels"] as? NSNumber)?.intValue ?? 1
    guard channels == 1 else {
      send(["event": "error", "error": "speak_stream_start supports mono PCM only"])
      return
    }
    let lang = normalizedLocale(command["lang"] as? String ?? pendingLanguage)
    pendingLanguage = lang
    callListening = false
    callPendingId = nil
    if let previous = playingId {
      send(["event": "stopped", "id": previous])
    }
    cancelListening(emitCancelled: true)
    playSerial += 1
    playingId = nil
    streamFormat = format
    streamEnded = false
    streamPending = 0
    streamHadAudio = false
    player.stop()
    if engine.isRunning { engine.stop() }
    do {
      try prepareEngine(format: format)
      try startEngine()
      playingId = id
      playingStartedAt = Date()
      pendingCaptureFile = command["captureFile"] as? String
      playingCaptureFile = pendingCaptureFile
      preRoll = []
      vadRun = 0
      if voiceProcessingEnabled {
        engine.inputNode.isVoiceProcessingInputMuted = false
      }
      player.play()
      send(["event": "started", "id": id])
    } catch {
      streamFormat = nil
      send(["event": "error", "id": id, "error": error.localizedDescription])
      stopEverything(emitStopped: false)
    }
  }

  private func appendSpeakStreamChunk(_ command: [String: Any]) {
    let serial = playSerial
    guard let id = command["id"] as? String,
          id == playingId,
          !streamEnded,
          let format = streamFormat,
          let encoded = command["pcm"] as? String,
          let data = Data(base64Encoded: encoded),
          data.count >= 2
    else { return }
    let frames = data.count / 2
    guard frames > 0, frames <= 240_000,
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames))
    else { return }
    buffer.frameLength = AVAudioFrameCount(frames)
    guard let channel = buffer.floatChannelData?[0] else { return }
    data.withUnsafeBytes { raw in
      for index in 0..<frames {
        let low = UInt16(raw[index * 2])
        let high = UInt16(raw[index * 2 + 1]) << 8
        let value = Int16(bitPattern: low | high)
        channel[index] = Float(value) / 32768.0
      }
    }
    streamPending += 1
    streamHadAudio = true
    player.scheduleBuffer(buffer, at: nil, options: [], completionCallbackType: .dataPlayedBack) { [weak self] _ in
      self?.queue.async { self?.streamChunkPlayed(serial: serial, id: id) }
    }
  }

  private func streamChunkPlayed(serial: Int, id: String) {
    guard serial == playSerial, playingId == id else { return }
    streamPending = max(0, streamPending - 1)
    if streamEnded && streamPending == 0 {
      playbackFinished(serial: serial, id: id)
    }
  }

  private func endSpeakStream(_ command: [String: Any]) {
    guard let id = command["id"] as? String, id == playingId, !streamEnded else { return }
    streamEnded = true
    let serial = playSerial
    if streamPending == 0 {
      if streamHadAudio {
        playbackFinished(serial: serial, id: id)
      } else {
        send(["event": "error", "id": id, "error": "the speech stream had no audio"])
        stopEverything(emitStopped: false)
      }
    }
  }

  // ---- voice call mode: idle listening and automatic turn capture ----

  private func startCall(_ command: [String: Any]) {
    let lang = normalizedLocale(command["lang"] as? String ?? pendingLanguage)
    pendingLanguage = lang
    if callActive || playingId != nil || listeningId != nil || callListening {
      callActive = false
      callListening = false
      stopEverything(emitStopped: false)
    }
    callCaptureDir = command["captureDir"] as? String
    callUtteranceSeq = 0
    callPendingId = nil
    callActive = true
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized:
      startCallListening()
    case .notDetermined:
      send(["event": "call_permission"])
      requestMicrophoneAccess()
    default:
      send(["event": "call_error", "error": "microphone permission is required for a voice call — allow Aviary Speech in System Settings → Privacy & Security → Microphone"])
    }
  }

  private func stopCall() {
    if playingId != nil || listeningId != nil || callListening {
      stopEverything(emitStopped: true)
    }
    callActive = false
    callListening = false
    callPendingId = nil
    callCaptureDir = nil
    stopEngine()
    send(["event": "call_stopped"])
  }

  private func startCallListening() {
    guard callActive, playingId == nil, listeningId == nil, !callListening else { return }
    guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
      if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
        send(["event": "call_permission"])
        requestMicrophoneAccess()
      } else {
        send(["event": "call_error", "error": "microphone permission is required for a voice call — allow Aviary Speech in System Settings → Privacy & Security → Microphone"])
      }
      return
    }
    guard let defaultFormat = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 1) else { return }
    do {
      try prepareEngine(format: defaultFormat)
      try startEngine()
    } catch {
      send(["event": "call_error", "error": error.localizedDescription])
      return
    }
    guard voiceProcessingEnabled, tapFormat != nil else {
      send(["event": "call_error", "error": "voice call needs microphone access for Aviary Speech"])
      return
    }
    callUtteranceSeq += 1
    callPendingId = "utt-\(callUtteranceSeq)"
    callListening = true
    capturedBuffers = []
    preRoll = []
    vadRun = 0
    // Keep the echo-cancelled input unmuted and start a turn from the channel-max energy VAD.
    engine.inputNode.isVoiceProcessingInputMuted = false
    logError("call listening started; tapFormat=\(tapFormat?.sampleRate ?? 0)Hz \(tapFormat?.channelCount ?? 0)ch voiceProcessing=\(voiceProcessingEnabled)")
    send(["event": "listening", "id": callPendingId ?? ""])
  }

  private func handleSpeechActivity() {
    if playingId != nil {
      speechDetected(source: "activity")
    } else if callActive, callListening, listeningId == nil {
      beginCallUtterance()
    }
  }

  private func beginCallUtterance() {
    guard callActive, callListening, playingId == nil, listeningId == nil, let id = callPendingId else { return }
    callListening = false
    capturedBuffers = []
    listeningId = id
    if voiceProcessingEnabled { engine.inputNode.isVoiceProcessingInputMuted = false }
    logError("call utterance started: \(id)")
    send(["event": "hearing", "id": id])
    let capture: String? = callCaptureDir.map {
      ($0 as NSString).appendingPathComponent("capture-\(id).wav")
    }
    playingCaptureFile = capture
    startRecognition(id: id, captureFile: capture)
  }

  private func requestMicrophoneAccess() {
    guard !micPromptRequested, AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined else { return }
    micPromptRequested = true
    DispatchQueue.main.async { [weak self] in
      AVCaptureDevice.requestAccess(for: .audio) { granted in
        self?.queue.async {
          logError("microphone permission \(granted ? "granted" : "denied")")
          if granted {
            self?.voiceProcessingTried = false
            self?.micPromptRequested = false
            if self?.callActive == true { self?.startCallListening() }
          } else if self?.callActive == true {
            self?.send(["event": "call_error", "error": "microphone permission was denied — enable Aviary Speech in System Settings"])
          }
        }
      }
    }
  }

  private func stopEverything(emitStopped: Bool) {
    let wasPlaying = playingId
    callListening = false
    callPendingId = nil
    playSerial += 1
    playingId = nil
    playingCaptureFile = nil
    streamFormat = nil
    streamEnded = false
    streamPending = 0
    streamHadAudio = false
    player.stop()
    cancelListening(emitCancelled: true)
    stopEngine()
    if emitStopped, let id = wasPlaying {
      send(["event": "stopped", "id": id])
    }
  }

  // ---- speech detection + barge-in ----

  private func handleInputBuffer(_ rawBuffer: AVAudioPCMBuffer) {
    let buffer = normalizeInputBuffer(rawBuffer)
    if callListening && playingId == nil && listeningId == nil {
      preRoll.append(buffer)
      if preRoll.count > preRollLimit { preRoll.removeFirst(preRoll.count - preRollLimit) }
      let level = rms(buffer)
      if level > 0.012 {
        vadRun += 1
        if vadRun >= 2 { beginCallUtterance() }
      } else {
        vadRun = 0
      }
      return
    }
    if listeningId != nil {
      capturedBuffers.append(buffer)
      if #available(macOS 26.0, *), let modern = modernAnalyzer as? AnalyzerStreamSession {
        modern.append(buffer)
      } else {
        recognitionRequest?.append(buffer)
      }
      let level = rms(buffer)
      if level > 0.012 {
        lastVoiceAt = Date()
      }
      return
    }
    guard playingId != nil else { return }
    // Keep ~0.5 s of recent audio in case the OS activity event fires just after the onset.
    preRoll.append(buffer)
    if preRoll.count > preRollLimit { preRoll.removeFirst(preRoll.count - preRollLimit) }
    if Date().timeIntervalSince(playingStartedAt) < 0.25 { return }
    if rms(buffer) > 0.02 {
      vadRun += 1
      if vadRun >= 3 {
        speechedDetectedFromTap()
      }
    } else {
      vadRun = 0
    }
  }

  private func speechedDetectedFromTap() {
    speechDetected(source: "vad")
  }

  private func speechDetected(source: String) {
    guard let id = playingId, listeningId == nil else { return }
    // ignore a pop in the first quarter second while the echo canceller settles
    guard Date().timeIntervalSince(playingStartedAt) >= 0.2 else { return }
    playSerial += 1
    playingId = nil
    streamFormat = nil
    streamEnded = false
    streamPending = 0
    streamHadAudio = false
    player.stop()
    listeningId = id
    playingCaptureFile = pendingCaptureFile
    if voiceProcessingEnabled {
      engine.inputNode.isVoiceProcessingInputMuted = false
    }
    logError("barge-in detected (\(source)) for \(id)")
    send(["event": "barge_in", "id": id])
    startRecognition(id: id, captureFile: playingCaptureFile)
  }

  private func startRecognition(id: String, captureFile: String?) {
    if #available(macOS 26.0, *), SpeechTranscriber.isAvailable, let format = tapFormat {
      logError("recognition: modern analyser")
      if startModernRecognition(id: id, captureFile: captureFile, format: format) { return }
    }
    logError("recognition: legacy recognizer")
    startLegacyRecognition(id: id, captureFile: captureFile)
  }

  @available(macOS 26.0, *)
  private func startModernRecognition(id: String, captureFile: String?, format: AVAudioFormat) -> Bool {
    let lang = pendingLanguage
    let controller = AnalyzerStreamSession(
      localeId: lang,
      sourceFormat: format,
      queue: queue,
      onPartial: { [weak self] text in
        guard let self = self, self.listeningId == id else { return }
        let changed = !text.isEmpty && text != self.latestPartial
        if !text.isEmpty { self.latestPartial = text }
        if changed, !self.recognitionEnding {
          self.send(["event": "partial", "id": id, "text": text])
        }
      },
      onFinal: { [weak self] text in
        guard let self = self, self.listeningId == id else { return }
        logError("final: \(text)")
        self.latestPartial = text
        self.finishRecognition(id: id, text: text, captureFile: captureFile)
      },
      onError: { [weak self] message in
        guard let self = self, self.listeningId == id else { return }
        logError("modern error: \(message)")
        self.modernAnalyzer = nil
        if !self.recognitionEnding, self.latestPartial.isEmpty {
          logError("SpeechAnalyzer streaming failed (\(message)); trying SFSpeechRecognizer")
          self.startLegacyRecognition(id: id, captureFile: captureFile)
        } else {
          self.failListening(id: id, message: message)
        }
      }
    )
    recognitionEnding = false
    latestPartial = ""
    listeningStartedAt = Date()
    lastVoiceAt = Date()
    if capturedBuffers.isEmpty { capturedBuffers = preRoll }
    preRoll = []
    for buffer in capturedBuffers { controller.append(buffer) }
    modernAnalyzer = controller
    controller.start()
    startSilenceTimer(id: id)
    return true
  }

  private func startLegacyRecognition(id: String, captureFile: String?) {
    let lang = pendingLanguage
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: lang)) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) else {
      failListening(id: id, message: "speech recognition is not available")
      return
    }
    self.recognizer = recognizer
    let status = SFSpeechRecognizer.authorizationStatus()
    if status == .authorized {
      beginRecognition(id: id, recognizer: recognizer, captureFile: captureFile)
      return
    }
    if status == .notDetermined {
      DispatchQueue.main.async { [weak self] in
        SFSpeechRecognizer.requestAuthorization { next in
          self?.queue.async {
            guard let self = self, self.listeningId == id else { return }
            if let (message, _) = authorizationMessage(next) {
              self.failListening(id: id, message: message)
              return
            }
            self.beginRecognition(id: id, recognizer: recognizer, captureFile: captureFile)
          }
        }
      }
      return
    }
    if let (message, _) = authorizationMessage(status) {
      failListening(id: id, message: message)
    }
  }

  private func beginRecognition(id: String, recognizer: SFSpeechRecognizer, captureFile: String?) {
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    request.taskHint = .dictation
    if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
    recognitionRequest = request
    recognitionEnding = false
    latestPartial = ""
    listeningStartedAt = Date()
    lastVoiceAt = Date()
    if capturedBuffers.isEmpty { capturedBuffers = preRoll }
    preRoll = []
    for buffer in capturedBuffers { request.append(buffer) }
    recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
      self?.queue.async {
        guard let self = self, self.listeningId == id else { return }
        if let result = result {
          let text = result.bestTranscription.formattedString
          if !text.isEmpty, text != self.latestPartial {
            self.latestPartial = text
            self.send(["event": "partial", "id": id, "text": text])
          }
          if result.isFinal {
            self.finishRecognition(id: id, text: text, captureFile: captureFile)
            return
          }
        }
        if error != nil {
          if self.recognitionEnding {
            self.finishRecognition(id: id, text: self.latestPartial, captureFile: captureFile)
          } else if !self.latestPartial.isEmpty {
            self.finishRecognition(id: id, text: self.latestPartial, captureFile: captureFile)
          } else {
            self.failListening(id: id, message: error?.localizedDescription ?? "speech recognition failed")
          }
        }
      }
    }
    startSilenceTimer(id: id)
  }

  private func startSilenceTimer(id: String) {
    silenceTimer?.cancel()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 0.3, repeating: .milliseconds(300))
    timer.setEventHandler { [weak self] in
      guard let self = self, self.listeningId == id, !self.recognitionEnding else { return }
      let now = Date()
      if now.timeIntervalSince(self.lastVoiceAt) > 1.35 || now.timeIntervalSince(self.listeningStartedAt) > 30 {
        self.endRecognitionAudio(id: id)
      }
    }
    silenceTimer = timer
    timer.resume()
  }

  private func endRecognitionAudio(id: String) {
    guard listeningId == id, !recognitionEnding else { return }
    recognitionEnding = true
    let work = DispatchWorkItem { [weak self] in
      guard let self = self, self.listeningId == id else { return }
      self.finishRecognition(id: id, text: self.latestPartial, captureFile: self.playingCaptureFile)
    }
    if #available(macOS 26.0, *), let modern = modernAnalyzer as? AnalyzerStreamSession {
      modern.finish()
      endFallback = work
      queue.asyncAfter(deadline: .now() + 4.0, execute: work)
      return
    }
    recognitionRequest?.endAudio()
    endFallback = work
    queue.asyncAfter(deadline: .now() + 2.0, execute: work)
  }

  private func finishRecognition(id: String, text: String, captureFile: String?) {
    guard listeningId == id else { return }
    cancelModernRecognition()
    silenceTimer?.cancel()
    silenceTimer = nil
    endFallback?.cancel()
    endFallback = nil
    recognitionRequest?.endAudio()
    recognitionTask?.cancel()
    recognitionRequest = nil
    recognitionTask = nil
    recognizer = nil
    listeningId = nil
    recognitionEnding = false
    let durationMs = Int(bufferDuration(capturedBuffers) * 1000)

    var writtenCapture: String?
    if let path = captureFile, !capturedBuffers.isEmpty, let wav = wavFromBuffers(capturedBuffers) {
      do {
        try wav.write(to: URL(fileURLWithPath: path), options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
        writtenCapture = path
      } catch {
        logError("could not write captured audio: \(error.localizedDescription)")
      }
    }
    let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
    capturedBuffers = []
    preRoll = []
    stopEngine()
    playingCaptureFile = nil
    send([
      "event": "final",
      "id": id,
      "text": cleaned,
      "durationMs": durationMs,
      "captureFile": writtenCapture ?? "",
    ])
  }

  private func failListening(id: String, message: String) {
    guard listeningId == id else { return }
    cancelModernRecognition()
    silenceTimer?.cancel()
    silenceTimer = nil
    endFallback?.cancel()
    endFallback = nil
    recognitionRequest?.endAudio()
    recognitionTask?.cancel()
    recognitionRequest = nil
    recognitionTask = nil
    recognizer = nil
    listeningId = nil
    recognitionEnding = false
    capturedBuffers = []
    preRoll = []
    playingCaptureFile = nil
    stopEngine()
    send(["event": "recognition_error", "id": id, "error": message])
  }

  private func cancelModernRecognition() {
    if #available(macOS 26.0, *), let modern = modernAnalyzer as? AnalyzerStreamSession {
      modern.cancel()
    }
    modernAnalyzer = nil
  }

  private func cancelListening(emitCancelled: Bool) {
    if let id = listeningId {
      cancelModernRecognition()
      silenceTimer?.cancel()
      silenceTimer = nil
      endFallback?.cancel()
      endFallback = nil
      recognitionRequest?.endAudio()
      recognitionTask?.cancel()
      recognitionRequest = nil
      recognitionTask = nil
      recognizer = nil
      listeningId = nil
      recognitionEnding = false
      capturedBuffers = []
      if emitCancelled { send(["event": "cancelled", "id": id]) }
    }
    callListening = false
    callPendingId = nil
    playingCaptureFile = nil
  }

}

// ---- arguments + entry ------------------------------------------------------------------------

var filePath = ""
var language = "en-US"
var outputPath = ""
var sessionPath = ""
let arguments = CommandLine.arguments
var index = 1
while index < arguments.count {
  switch arguments[index] {
  case "--file":
    index += 1
    if index < arguments.count { filePath = arguments[index] }
  case "--lang":
    index += 1
    if index < arguments.count { language = arguments[index] }
  case "--out":
    index += 1
    if index < arguments.count { outputPath = arguments[index] }
  case "--session":
    index += 1
    if index < arguments.count { sessionPath = arguments[index] }
  case "--help", "-h":
    print("usage: aviary-speech --file <audio-file> [--lang en-US] [--out result.json]")
    print("       aviary-speech --session <unix-socket> [--lang en-US]")
    exit(0)
  default:
    break
  }
  index += 1
}

if !sessionPath.isEmpty {
  let session = VoiceSession(socketPath: sessionPath, language: normalizedLocale(language))
  session.run()
}

runClip(filePath: filePath, language: language, outputPath: outputPath)
