import SwiftUI

/// Routes incoming paper:// links from iOS to the live CanvasViewController, buffering one that arrives before it is ready.
final class DeepLinkRouter {
    static let shared = DeepLinkRouter()
    private var handler: ((URL) -> Void)?
    private var pending: URL?

    func attach(_ handler: @escaping (URL) -> Void) {
        self.handler = handler
        if let pending {
            self.pending = nil
            handler(pending)
        }
    }

    func handle(_ url: URL) {
        if let handler {
            handler(url)
        } else {
            pending = url
        }
    }
}

@main
struct PaperPadApp: App {
    var body: some Scene {
        WindowGroup {
            PaperCanvasHostView()
                .ignoresSafeArea(.all)
                .statusBarHidden(true)
                .onOpenURL { url in
                    DeepLinkRouter.shared.handle(url)
                }
        }
    }
}

struct PaperCanvasHostView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> CanvasViewController {
        CanvasViewController()
    }

    func updateUIViewController(_ uiViewController: CanvasViewController, context: Context) {}
}
