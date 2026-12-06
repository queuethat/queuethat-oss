import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        let controller = CAPBridgeViewController()
        // Behind the inset web view (status bar, home indicator), matching the page in light and dark.
        let background = UIColor(named: "Background")
        controller.view.backgroundColor = background
        controller.webView?.isOpaque = false
        controller.webView?.backgroundColor = background
        controller.webView?.scrollView.backgroundColor = background
        return controller
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
