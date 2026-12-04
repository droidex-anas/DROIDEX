import Foundation

/// One websocket back to the sidecar over the simulator's host loopback.
/// Binary frames go out, JSON command text comes in. Reconnects forever;
/// the host app is disposable and the sidecar owns all real state.
final class HostSocket: NSObject {
    var onCommand: ((HostCommand) -> Void)?
    private(set) var isReady = false

    private var task: URLSessionWebSocketTask?
    private var session: URLSession?
    private var reconnecting = false

    private var port: Int {
        if let value = ProcessInfo.processInfo.environment["CANVAS_HOST_PORT"], let port = Int(value) {
            return port
        }
        return 9779
    }

    private var deviceUdid: String {
        ProcessInfo.processInfo.environment["CANVAS_DEVICE_UDID"] ?? "unknown"
    }

    func connect() {
        task?.cancel()
        let session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
        self.session = session
        let url = URL(string: "ws://127.0.0.1:\(port)/host/\(deviceUdid)")!
        let task = session.webSocketTask(with: url)
        self.task = task
        task.resume()
        receive(task)
    }

    private func scheduleReconnect() {
        guard !reconnecting else { return }
        reconnecting = true
        isReady = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            self?.reconnecting = false
            self?.connect()
        }
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self, task === self.task else { return }
            switch result {
            case let .success(.string(text)):
                if let data = text.data(using: .utf8),
                   let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let command = HostCommand(json: json) {
                    self.onCommand?(command)
                }
                self.receive(task)
            case .success:
                self.receive(task)
            case let .failure(error):
                NSLog("CanvasHost: receive failed: \(error.localizedDescription)")
                self.scheduleReconnect()
            }
        }
    }

    func sendFrame(_ data: Data, size: CGSize) {
        guard isReady else { return }
        var payload = Data()
        var width = UInt16(size.width).bigEndian
        var height = UInt16(size.height).bigEndian
        payload.append(Data(bytes: &width, count: 2))
        payload.append(Data(bytes: &height, count: 2))
        payload.append(data)
        task?.send(.data(payload)) { _ in }
    }
}

extension HostSocket: URLSessionWebSocketDelegate {
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        NSLog("CanvasHost: socket open")
        isReady = true
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        NSLog("CanvasHost: socket closed")
        scheduleReconnect()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error {
            NSLog("CanvasHost: task error: \(error.localizedDescription)")
            scheduleReconnect()
        }
    }
}
