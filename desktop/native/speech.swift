// Aviary Speech — one-shot macOS dictation helper around SFSpeechRecognizer.
//
// usage: aviary-speech --file <audio-file> [--lang en-US] [--out result.json]
// stdout (or --out): one JSON line {"ok":true,"text":...,"onDevice":...,"locale":...}
//                    or {"ok":false,"error":...,"code":...}

import Foundation
import Speech

var outputPath = ""

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: []),
          let line = String(data: data, encoding: .utf8) else { return }
    if !outputPath.isEmpty {
        try? (line + "\n").write(toFile: outputPath, atomically: true, encoding: .utf8)
    } else {
        FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
    }
}

func fail(_ message: String, code: String) -> Never {
    emit(["ok": false, "error": message, "code": code])
    exit(1)
}

var filePath = ""
var language = "en-US"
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
    case "--help", "-h":
        print("usage: aviary-speech --file <audio-file> [--lang en-US] [--out result.json]")
        exit(0)
    default:
        break
    }
    index += 1
}

guard !filePath.isEmpty else { fail("no audio file was provided", code: "usage") }
guard FileManager.default.fileExists(atPath: filePath) else { fail("audio file not found", code: "missing-file") }

let localeId = language.replacingOccurrences(of: "_", with: "-")
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else {
    fail("speech recognition is not available for \(localeId)", code: "unavailable")
}

// Request permission. The callback may arrive on the main queue, so pump the run loop in this CLI.
var authStatus: SFSpeechRecognizerAuthorizationStatus = .notDetermined
var authDone = false
SFSpeechRecognizer.requestAuthorization { status in
    authStatus = status
    authDone = true
}
let authDeadline = Date().addingTimeInterval(15)
while !authDone && Date() < authDeadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
}
switch authStatus {
case .authorized:
    break
case .denied:
    fail("speech recognition permission was denied — enable Aviary in System Settings → Privacy & Security → Speech Recognition", code: "denied")
case .restricted:
    fail("speech recognition is restricted on this Mac", code: "restricted")
case .notDetermined:
    fail("speech recognition permission was not granted", code: "not-determined")
@unknown default:
    fail("speech recognition permission is unavailable", code: "unknown")
}

// Give the recognizer a moment to come up after authorization/first-run setup.
let availableDeadline = Date().addingTimeInterval(3)
while !recognizer.isAvailable && Date() < availableDeadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.1))
}
guard recognizer.isAvailable else {
    fail("speech recognition is unavailable right now — check Siri & Dictation settings", code: "unavailable")
}

let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: filePath))
request.shouldReportPartialResults = false
request.taskHint = .dictation
let onDevice = recognizer.supportsOnDeviceRecognition
if onDevice {
    request.requiresOnDeviceRecognition = true
}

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
        if bestText.isEmpty {
            failureMessage = error.localizedDescription
        }
        finished = true
    }
}

let deadline = Date().addingTimeInterval(55)
while !finished && Date() < deadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
}
task.cancel()

if let message = failureMessage {
    fail(message, code: "recognition-failed")
}
if !finished {
    fail("speech recognition timed out", code: "timeout")
}
let text = bestText.trimmingCharacters(in: .whitespacesAndNewlines)
if text.isEmpty {
    fail("no speech was recognized", code: "empty")
}
emit(["ok": true, "text": text, "onDevice": onDevice, "locale": localeId])
