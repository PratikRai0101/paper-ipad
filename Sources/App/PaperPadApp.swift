import SwiftUI

@main
struct PaperPadApp: App {
    var body: some Scene {
        WindowGroup {
            PaperCanvasHostView()
                .ignoresSafeArea(.all)
                .statusBarHidden(true)
        }
    }
}

struct PaperCanvasHostView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> CanvasViewController {
        CanvasViewController()
    }

    func updateUIViewController(_ uiViewController: CanvasViewController, context: Context) {}
}
