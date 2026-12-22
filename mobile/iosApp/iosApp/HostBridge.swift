import Foundation
import UIKit
import WebKit
import AVKit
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
