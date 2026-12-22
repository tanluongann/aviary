import SwiftUI
import UIKit
import ComposeApp

struct ComposeView: UIViewControllerRepresentable {
    let bridge: HostBridge

    func makeUIViewController(context: Context) -> UIViewController {
        MainViewControllerKt.MainViewController(hostBridge: bridge)
    }

    func updateUIViewController(_ uiViewController: UIViewController, context: Context) {}
}

struct ContentView: View {
    private static let bridge = HostBridge()

    var body: some View {
        ComposeView(bridge: Self.bridge)
            .ignoresSafeArea(.all)
    }
}
