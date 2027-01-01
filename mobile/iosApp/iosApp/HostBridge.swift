import Foundation
import UIKit
import WebKit
import AVKit
import AVFoundation
import Speech
import PDFKit
import UniformTypeIdentifiers
import ComposeApp

extension KotlinByteArray {
    func aviaryData() -> Data {
        let count = Int(size)
        var data = Data(count: count)
        for index in 0..<count {
            data[index] = UInt8(bitPattern: get(index: Int32(index)))
        }
        return data
    }
}

extension Data {
    func aviaryKotlinBytes() -> KotlinByteArray {
        let array = KotlinByteArray(size: Int32(count))
        for (index, byte) in enumerated() {
            array.set(index: Int32(index), value: Int8(bitPattern: byte))
        }
        return array
    }
}

private final class DocumentPickerDelegate: NSObject, UIDocumentPickerDelegate {
    private let completion: ([URL]) -> Void

    init(completion: @escaping ([URL]) -> Void) {
        self.completion = completion
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        completion(urls)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        completion([])
    }
}

private final class ArtifactScriptHandler: NSObject, WKScriptMessageHandler {
    private let onInput: (String) -> Void

    init(onInput: @escaping (String) -> Void) {
        self.onInput = onInput
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if let text = message.body as? String {
            onInput(text)
        } else if let object = message.body as? [String: Any],
                  let data = try? JSONSerialization.data(withJSONObject: object),
                  let text = String(data: data, encoding: .utf8) {
            onInput(text)
        }
    }
}

/// The UIKit/WebKit side of the native client: document picker, share sheet, and media views. The shared
/// Compose code owns the UI and state; this keeps platform interop in Swift where the OS APIs are native.
final class HostBridge: NSObject, IosHostBridge {
    private var pickDelegate: DocumentPickerDelegate?

    func timeZoneName() -> String {
        TimeZone.current.identifier
    }

    private static func topViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let windows = scenes.flatMap { $0.windows }
        guard let window = windows.first(where: { $0.isKeyWindow }) ?? windows.first else { return nil }
        var top = window.rootViewController
        while let presented = top?.presentedViewController {
            top = presented
        }
        return top
    }

    func pickFiles(callback: @escaping ([PickedFile]) -> Void) {
        DispatchQueue.main.async {
            guard let presenter = HostBridge.topViewController() else {
                callback([])
                return
            }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: true)
            let delegate = DocumentPickerDelegate { [weak self] urls in
                self?.pickDelegate = nil
                var files: [PickedFile] = []
                for url in urls.prefix(8) {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    guard let data = try? Data(contentsOf: url), data.count <= 8 * 1024 * 1024 else { continue }
                    let name = url.lastPathComponent.isEmpty ? "file" : url.lastPathComponent
                    let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                    files.append(PickedFile(name: name, mime: mime, bytes: data.aviaryKotlinBytes()))
                }
                callback(files)
            }
            picker.delegate = delegate
            self.pickDelegate = delegate
            presenter.present(picker, animated: true)
        }
    }

    func shareFile(name: String, mime: String, bytes: KotlinByteArray) {
        let data = bytes.aviaryData()
        DispatchQueue.main.async {
            guard let presenter = HostBridge.topViewController() else { return }
            let safe = name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent(safe.isEmpty ? "attachment.bin" : safe)
            try? data.write(to: url, options: .atomic)
            let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            if let popover = activity.popoverPresentationController {
                popover.sourceView = presenter.view
                popover.sourceRect = CGRect(
                    x: presenter.view.bounds.midX,
                    y: presenter.view.bounds.midY,
                    width: 0,
                    height: 0
                )
            }
            presenter.present(activity, animated: true)
        }
    }

    func createView(
        kind: String,
        bytes: KotlinByteArray,
        mime: String?,
        html: String,
        onInput: @escaping (String) -> Void
    ) -> UIView? {
        let data = bytes.aviaryData()
        switch kind {
        case "image":
            let view = UIImageView(image: UIImage(data: data))
            view.contentMode = .scaleAspectFit
            view.backgroundColor = .clear
            return view
        case "audio", "video":
            let ext = mime?.split(separator: "/").last.map(String.init) ?? "bin"
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("aviary-\(UUID().uuidString).\(ext)")
            try? data.write(to: url, options: .atomic)
            let player = AVPlayer(url: url)
            let controller = AVPlayerViewController()
            controller.player = player
            if kind == "video" {
                player.play()
            }
            return controller.view
        case "pdf":
            let view = PDFView()
            view.document = PDFDocument(data: data)
            view.autoScales = true
            view.backgroundColor = .clear
            return view
        case "html":
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = .nonPersistent()
            let handler = ArtifactScriptHandler(onInput: onInput)
            configuration.userContentController.add(handler, name: "aviaryInputBridge")
            configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
            let web = WKWebView(frame: .zero, configuration: configuration)
            web.isOpaque = false
            web.backgroundColor = .clear
            web.scrollView.backgroundColor = .clear
            web.loadHTMLString(html, baseURL: nil)
            return web
        default:
            return nil
        }
    }
}

// MARK: - Voice capture (dictation, voice notes and both)

final class IosVoiceSession: NSObject, VoiceSession {
    private let stopAction: () -> Void
    private let cancelAction: () -> Void

    init(stop: @escaping () -> Void, cancel: @escaping () -> Void) {
        self.stopAction = stop
        self.cancelAction = cancel
    }

    func stop() {
        stopAction()
    }

    func cancel() {
        cancelAction()
    }
}

private final class DictationSession {
    private let onPartial: (String) -> Void
    private let onFinal: (String) -> Void
    private let onError: (String) -> Void
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var latest = ""
    private var finished = false
    private var stopping = false
    private var tapInstalled = false
    private var fallback: Timer?

    init(
        onPartial: @escaping (String) -> Void,
        onFinal: @escaping (String) -> Void,
        onError: @escaping (String) -> Void
    ) {
        self.onPartial = onPartial
        self.onFinal = onFinal
        self.onError = onError
    }

    func start() {
        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                guard let self = self else { return }
                guard status == .authorized else {
                    self.fail("speech recognition permission is required for dictation")
                    return
                }
                AVAudioSession.sharedInstance().requestRecordPermission { granted in
                    DispatchQueue.main.async {
                        guard granted else {
                            self.fail("microphone permission is required for dictation")
                            return
                        }
                        self.begin()
                    }
                }
            }
        }
    }

    private func begin() {
        guard !finished else { return }
        guard let recognizer = SFSpeechRecognizer(locale: Locale.current), recognizer.isAvailable else {
            fail("speech recognition is not available")
            return
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        self.request = request
        let engine = AVAudioEngine()
        self.engine = engine
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                self?.request?.append(buffer)
            }
            tapInstalled = true
            engine.prepare()
            try engine.start()
            task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let result = result {
                        self.latest = result.bestTranscription.formattedString
                        if !self.stopping && !result.isFinal {
                            self.onPartial(self.latest)
                        }
                        if result.isFinal {
                            self.finish(self.latest)
                            return
                        }
                    }
                    if error != nil {
                        if self.stopping {
                            self.finish(self.latest)
                        } else {
                            self.fail("speech recognition failed")
                        }
                    }
                }
            }
        } catch {
            fail("could not start dictation")
        }
    }

    func stop() {
        if finished { return }
        stopping = true
        teardownAudio()
        request?.endAudio()
        fallback = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self = self, !self.finished else { return }
                self.finish(self.latest)
            }
        }
    }

    func cancel() {
        if finished { return }
        finished = true
        fallback?.invalidate()
        fallback = nil
        teardownAudio()
        task?.cancel()
        task = nil
        request = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func teardownAudio() {
        fallback?.invalidate()
        fallback = nil
        if let engine = engine {
            engine.stop()
            if tapInstalled {
                engine.inputNode.removeTap(onBus: 0)
                tapInstalled = false
            }
        }
        engine = nil
    }

    private func finish(_ text: String) {
        if finished { return }
        finished = true
        fallback?.invalidate()
        fallback = nil
        teardownAudio()
        task?.finish()
        task = nil
        request = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        onFinal(text)
    }

    private func fail(_ message: String) {
        if finished { return }
        finished = true
        fallback?.invalidate()
        fallback = nil
        teardownAudio()
        task?.cancel()
        task = nil
        request = nil
        onError(message)
    }
}

private final class BothVoiceSession {
    private let onPartial: (String) -> Void
    private let onFinished: (AudioCapture, String) -> Void
    private let onError: (String) -> Void
    private let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("aviary-voice-\(UUID().uuidString).m4a")
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var file: AVAudioFile?
    private var latest = ""
    private var finished = false
    private var stopping = false
    private var tapInstalled = false
    private var fallback: Timer?
    private var startedAt = Date()

    init(
        onPartial: @escaping (String) -> Void,
        onFinished: @escaping (AudioCapture, String) -> Void,
        onError: @escaping (String) -> Void
    ) {
        self.onPartial = onPartial
        self.onFinished = onFinished
        self.onError = onError
    }

    func start() {
        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                guard let self = self else { return }
                guard status == .authorized else {
                    self.fail("speech recognition permission is required for voice capture")
                    return
                }
                AVAudioSession.sharedInstance().requestRecordPermission { granted in
                    DispatchQueue.main.async {
                        guard granted else {
                            self.fail("microphone permission is required for voice capture")
                            return
                        }
                        self.begin()
                    }
                }
            }
        }
    }

    private func begin() {
        guard !finished else { return }
        guard let recognizer = SFSpeechRecognizer(locale: Locale.current), recognizer.isAvailable else {
            fail("speech recognition is not available")
            return
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        self.request = request
        let engine = AVAudioEngine()
        self.engine = engine
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            let audioFile = try AVAudioFile(forWriting: url, settings: format.settings)
            self.file = audioFile
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                self?.request?.append(buffer)
                try? self?.file?.write(from: buffer)
            }
            tapInstalled = true
            engine.prepare()
            try engine.start()
            startedAt = Date()
            task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let result = result {
                        self.latest = result.bestTranscription.formattedString
                        if !self.stopping && !result.isFinal {
                            self.onPartial(self.latest)
                        }
                        if result.isFinal {
                            self.finish(self.latest)
                            return
                        }
                    }
                    if error != nil {
                        if self.stopping {
                            self.finish(self.latest)
                        } else {
                            self.fail("voice capture failed")
                        }
                    }
                }
            }
        } catch {
            fail("could not start voice capture")
        }
    }

    func stop() {
        if finished { return }
        stopping = true
        teardownAudio()
        request?.endAudio()
        fallback = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self = self, !self.finished else { return }
                self.finish(self.latest)
            }
        }
    }

    func cancel() {
        if finished { return }
        finished = true
        fallback?.invalidate()
        fallback = nil
        teardownAudio()
        task?.cancel()
        task = nil
        request = nil
        file = nil
        try? FileManager.default.removeItem(at: url)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func teardownAudio() {
        fallback?.invalidate()
        fallback = nil
        if let engine = engine {
            engine.stop()
            if tapInstalled {
                engine.inputNode.removeTap(onBus: 0)
                tapInstalled = false
            }
        }
        engine = nil
    }

    private func finish(_ text: String) {
        if finished { return }
        finished = true
        fallback?.invalidate()
        fallback = nil
        teardownAudio()
        task?.finish()
        task = nil
        request = nil
        file = nil
        let durationMs = Int64(max(0, Date().timeIntervalSince(startedAt) * 1000))
        let data = (try? Data(contentsOf: url)) ?? Data()
        try? FileManager.default.removeItem(at: url)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        if data.isEmpty {
            onError("the recording was empty")
        } else {
            onFinished(
                AudioCapture(bytes: data.aviaryKotlinBytes(), mime: "audio/mp4", durationMs: durationMs),
                text
            )
        }
    }

    private func fail(_ message: String) {
        if finished { return }
        finished = true
        fallback?.invalidate()
        fallback = nil
        teardownAudio()
        task?.cancel()
        task = nil
        request = nil
        file = nil
        try? FileManager.default.removeItem(at: url)
        onError(message)
    }
}

private final class RecordingVoiceSession {
    private let onFinished: (AudioCapture) -> Void
    private let onError: (String) -> Void
    private let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("aviary-voice-\(UUID().uuidString).m4a")
    private var recorder: AVAudioRecorder?
    private var startedAt = Date()
    private var finished = false
    private var autoStop: DispatchWorkItem?

    init(onFinished: @escaping (AudioCapture) -> Void, onError: @escaping (String) -> Void) {
        self.onFinished = onFinished
        self.onError = onError
    }

    func start() {
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
            DispatchQueue.main.async {
                guard let self = self else { return }
                guard granted else {
                    self.fail("microphone permission is required for voice notes")
                    return
                }
                self.begin()
            }
        }
    }

    private func begin() {
        guard !finished else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let settings: [String: Any] = [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 44_100.0,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
            ]
            let recorder = try AVAudioRecorder(url: url, settings: settings)
            self.recorder = recorder
            startedAt = Date()
            recorder.record()
            let work = DispatchWorkItem { [weak self] in self?.stop() }
            autoStop = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 120, execute: work)
        } catch {
            fail("could not start voice recording")
        }
    }

    func stop() {
        if finished { return }
        finished = true
        autoStop?.cancel()
        autoStop = nil
        let durationMs = Int64(max(0, Date().timeIntervalSince(startedAt) * 1000))
        recorder?.stop()
        recorder = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        let data = (try? Data(contentsOf: url)) ?? Data()
        try? FileManager.default.removeItem(at: url)
        if data.isEmpty {
            onError("the recording was empty")
        } else {
            onFinished(AudioCapture(bytes: data.aviaryKotlinBytes(), mime: "audio/mp4", durationMs: durationMs))
        }
    }

    func cancel() {
        if finished { return }
        finished = true
        autoStop?.cancel()
        autoStop = nil
        recorder?.stop()
        recorder = nil
        try? FileManager.default.removeItem(at: url)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func fail(_ message: String) {
        if finished { return }
        finished = true
        autoStop?.cancel()
        autoStop = nil
        try? FileManager.default.removeItem(at: url)
        onError(message)
    }
}

extension HostBridge {
    func startDictation(
        onPartial: @escaping (String) -> Void,
        onFinal: @escaping (String) -> Void,
        onError: @escaping (String) -> Void
    ) -> VoiceSession? {
        let session = DictationSession(onPartial: onPartial, onFinal: onFinal, onError: onError)
        session.start()
        var ended = false
        return IosVoiceSession(
            stop: {
                if ended { return }
                ended = true
                session.stop()
            },
            cancel: {
                if ended { return }
                ended = true
                session.cancel()
            }
        )
    }

    func startRecording(
        onFinished: @escaping (AudioCapture) -> Void,
        onError: @escaping (String) -> Void
    ) -> VoiceSession? {
        let session = RecordingVoiceSession(onFinished: onFinished, onError: onError)
        session.start()
        var ended = false
        return IosVoiceSession(
            stop: {
                if ended { return }
                ended = true
                session.stop()
            },
            cancel: {
                if ended { return }
                ended = true
                session.cancel()
            }
        )
    }

    func startVoiceBoth(
        onPartial: @escaping (String) -> Void,
        onFinished: @escaping (AudioCapture, String) -> Void,
        onError: @escaping (String) -> Void
    ) -> VoiceSession? {
        let session = BothVoiceSession(onPartial: onPartial, onFinished: onFinished, onError: onError)
        session.start()
        var ended = false
        return IosVoiceSession(
            stop: {
                if ended { return }
                ended = true
                session.stop()
            },
            cancel: {
                if ended { return }
                ended = true
                session.cancel()
            }
        )
    }
}
