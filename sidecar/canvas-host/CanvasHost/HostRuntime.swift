import UIKit
import Combine

/// The host's runtime: one websocket back to the sidecar carrying frames out
/// and input/load commands in, plus the capture loop producing those frames.
@MainActor
final class HostRuntime: ObservableObject {
    @Published var designGeneration = 0
    private let socket = HostSocket()
    private var captureTimer: Timer?
    private var lastFrameData: Data?

    func start() {
        socket.onCommand = { [weak self] command in
            self?.handle(command)
        }
        socket.connect()
        startCapture()
    }

    private func startCapture() {
        captureTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 12.0, repeats: true) { [weak self] _ in
            guard let self else { return }
            Task { @MainActor in self.captureAndSend() }
        }
    }

    private func captureAndSend() {
        guard socket.isReady, let window = Self.keyWindow(), !window.bounds.isEmpty else { return }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.0
        let renderer = UIGraphicsImageRenderer(bounds: window.bounds, format: format)
        let image = renderer.image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        guard let data = image.jpegData(compressionQuality: 0.55) else { return }
        socket.sendFrame(data, size: window.bounds.size)
    }

    static func keyWindow() -> UIWindow? {
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            if let key = windowScene.windows.first(where: { $0.isKeyWindow }) { return key }
            if let first = windowScene.windows.first { return first }
        }
        return nil
    }

    private func handle(_ command: HostCommand) {
        switch command {
        case let .tap(x, y):
            CanvasTouchInjection.tapAt(x: x, y: y)
        case let .touchDown(id, x, y):
            CanvasTouchInjection.touchDown(id, x: x, y: y)
        case let .touchMove(id, x, y):
            CanvasTouchInjection.touchMove(id, x: x, y: y)
        case let .touchUp(id, x, y):
            CanvasTouchInjection.touchUp(id, x: x, y: y)
        case let .insertText(text):
            insertText(text)
        case .deleteBackward:
            deleteBackward()
        case let .loadDesign(path, revisionId):
            DesignLoader.load(dylibPath: path, revisionId: revisionId)
            designGeneration += 1
        }
    }

    private func insertText(_ text: String) {
        guard let responder = Self.firstResponder() else { return }
        for scalar in text {
            if let input = responder as? UIKeyInput {
                input.insertText(String(scalar))
            }
        }
    }

    private func deleteBackward() {
        guard let responder = Self.firstResponder() as? UIKeyInput else { return }
        responder.deleteBackward()
    }

    static func firstResponder() -> UIResponder? {
        guard let window = keyWindow() else { return nil }
        return findFirstResponder(in: window)
    }

    private static func findFirstResponder(in responder: UIResponder) -> UIResponder? {
        if responder.isFirstResponder { return responder }
        guard let view = responder as? UIView else { return nil }
        for subview in view.subviews {
            if let found = findFirstResponder(in: subview) { return found }
        }
        return nil
    }
}

enum HostCommand {
    case tap(x: Double, y: Double)
    case touchDown(id: Int, x: Double, y: Double)
    case touchMove(id: Int, x: Double, y: Double)
    case touchUp(id: Int, x: Double, y: Double)
    case insertText(String)
    case deleteBackward
    case loadDesign(path: String, revisionId: String)

    init?(json: [String: Any]) {
        guard let type = json["type"] as? String else { return nil }
        func num(_ key: String) -> Double? { (json[key] as? NSNumber)?.doubleValue }
        switch type {
        case "tap":
            guard let x = num("x"), let y = num("y") else { return nil }
            self = .tap(x: x, y: y)
        case "down":
            guard let id = num("id"), let x = num("x"), let y = num("y") else { return nil }
            self = .touchDown(id: Int(id), x: x, y: y)
        case "move":
            guard let id = num("id"), let x = num("x"), let y = num("y") else { return nil }
            self = .touchMove(id: Int(id), x: x, y: y)
        case "up":
            guard let id = num("id"), let x = num("x"), let y = num("y") else { return nil }
            self = .touchUp(id: Int(id), x: x, y: y)
        case "text":
            guard let text = json["text"] as? String else { return nil }
            self = .insertText(text)
        case "deleteBackward":
            self = .deleteBackward
        case "load":
            guard let path = json["path"] as? String, let revision = json["revision"] as? String else { return nil }
            self = .loadDesign(path: path, revisionId: revision)
        default:
            return nil
        }
    }
}
