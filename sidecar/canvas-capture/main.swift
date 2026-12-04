// canvas-capture: streams the real Simulator window of one device into the
// canvas relay. Unlike the host app's self-capture this is the actual device
// render — bezel, buttons, Dynamic Island — exactly as Simulator.app draws
// it. The macOS titlebar is cropped off; what remains is the device body.
//
// Frames carry a 16-byte big-endian header before the JPEG:
//   image width/height, screen rect x/y/w/h within the image, and the
//   logical screen size in points — everything a viewer needs to map a
//   click back into screen coordinates without knowing the device.

import ScreenCaptureKit
import CoreImage
import AppKit

struct Args {
  var udid = ""
  var deviceName = ""
  var port = 0
  var pointsWide = 0
  var pointsHigh = 0
}

func parseArgs() -> Args {
  var args = Args()
  var it = CommandLine.arguments.dropFirst().makeIterator()
  while let flag = it.next() {
    switch flag {
    case "--udid": args.udid = it.next() ?? ""
    case "--device-name": args.deviceName = it.next() ?? ""
    case "--port": args.port = Int(it.next() ?? "") ?? 0
    case "--points": let raw = it.next() ?? "0x0"
      let parts = raw.split(separator: "x")
      args.pointsWide = Int(parts.first ?? "0") ?? 0
      args.pointsHigh = Int(parts.last ?? "0") ?? 0
    default: break
    }
  }
  return args
}

// The simulator renders the device proportionally, so the screen's position
// inside the bezel is constant across window sizes once the fixed macOS
// titlebar is cropped away. Measured on the rendered window: side bezels
// 5.92% of width each, top bezel 1.3% of body height, screen height 95%.
let titlebarPoints: Double = 52
let screenXRatio = 0.0592
let screenWRatio = 0.8816
let screenYRatio = 0.0130
let screenHRatio = 0.9500

final class CaptureSocket: NSObject {
  private var task: URLSessionWebSocketTask?
  private(set) var ready = false
  let url: URL
  // The latest frame, resent on reconnect and on a slow timer: capture is
  // damage-driven, so a static device produces no new frames and a viewer
  // that missed the first one would stare at black without this.
  private var pending: Data?

  init(url: URL) {
    self.url = url
    super.init()
    connect()
    Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
      guard let self, self.ready, let pending = self.pending else { return }
      self.task?.send(.data(pending)) { _ in }
    }
  }

  func connect() {
    let session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
    task?.cancel()
    task = session.webSocketTask(with: url)
    task?.resume()
  }

  func sendFrame(jpeg: Data, imageWidth: Int, imageHeight: Int, screen: CGRect, pointsWide: Int, pointsHigh: Int) {
    var payload = Data()
    for value in [imageWidth, imageHeight, Int(screen.minX), Int(screen.minY), Int(screen.width), Int(screen.height), pointsWide, pointsHigh] {
      var field = UInt16(max(0, min(65535, value))).bigEndian
      payload.append(Data(bytes: &field, count: 2))
    }
    payload.append(jpeg)
    pending = payload
    guard ready else { return }
    task?.send(.data(payload)) { _ in }
  }

  private func reconnect() {
    ready = false
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.connect() }
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    ready = true
    if let pending { task?.send(.data(pending)) { _ in } }
  }
  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    reconnect()
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if error != nil { reconnect() }
  }
}

extension CaptureSocket: URLSessionWebSocketDelegate {}

final class Grabber: NSObject, SCStreamOutput {
  let socket: CaptureSocket
  let pointsWide: Int
  let pointsHigh: Int
  let context = CIContext()

  init(socket: CaptureSocket, pointsWide: Int, pointsHigh: Int) {
    self.socket = socket
    self.pointsWide = pointsWide
    self.pointsHigh = pointsHigh
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, let pixels = buffer.imageBuffer else { return }
    let full = CIImage(cvPixelBuffer: pixels)
    // Crop the macOS titlebar: it is fixed chrome, not part of the device.
    let titlePixels = titlebarPoints
    // CIImage space is y-up, so the visual top of the frame sits at high y:
    // keeping y 0..height-title drops the titlebar and keeps the device.
    let body = full.cropped(to: CGRect(x: 0, y: 0, width: full.extent.width, height: full.extent.height - titlePixels))
    let width = Int(body.extent.width)
    let height = Int(body.extent.height)
    guard width > 0, height > 0 else { return }
    let screen = CGRect(
      x: screenXRatio * Double(width),
      y: screenYRatio * Double(height),
      width: screenWRatio * Double(width),
      height: screenHRatio * Double(height)
    )
    guard let cg = context.createCGImage(body, from: body.extent) else { return }
    let rep = NSBitmapImageRep(cgImage: cg)
    guard let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.6]) else { return }
    socket.sendFrame(jpeg: jpeg, imageWidth: width, imageHeight: height, screen: screen, pointsWide: pointsWide, pointsHigh: pointsHigh)
  }
}

_ = NSApplication.shared
let args = parseArgs()
guard !args.udid.isEmpty, args.port > 0 else {
  FileHandle.standardError.write("usage: canvas-capture --udid X --device-name Y --port P --points WxH\n".data(using: .utf8)!)
  exit(2)
}

func log(_ message: String) {
  FileHandle.standardError.write(("canvas-capture: \(message)\n").data(using: .utf8)!)
}

let socket = CaptureSocket(url: URL(string: "ws://127.0.0.1:\(args.port)/capture/\(args.udid)")!)
var stream: SCStream?
var grabbers: [Grabber] = []

func startCapture() async {
  do {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    let windows = content.windows.filter {
      ["Simulator", "Device Hub", "DeviceHub"].contains($0.owningApplication?.applicationName ?? "")
        && ($0.title ?? "").contains(args.deviceName)
        && $0.frame.width > 200
    }
    guard let window = windows.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else {
      log("no simulator window for \(args.deviceName) yet")
      try? await Task.sleep(nanoseconds: 1_000_000_000)
      return await startCapture()
    }
    log("capturing window \(window.windowID) \(window.frame.width)x\(window.frame.height)")
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let config = SCStreamConfiguration()
    config.width = Int(window.frame.width)
    config.height = Int(window.frame.height)
    config.minimumFrameInterval = CMTime(value: 1, timescale: 10)
    config.showsCursor = false
    // The grabber must outlive startCapture: as a local it was released when
    // the function returned, and the stream quietly stopped delivering frames.
    let grabber = Grabber(socket: socket, pointsWide: args.pointsWide, pointsHigh: args.pointsHigh)
    grabbers.append(grabber)
    let capture = SCStream(filter: filter, configuration: config, delegate: nil)
    try capture.addStreamOutput(grabber, type: .screen, sampleHandlerQueue: DispatchQueue(label: "capture"))
    try await capture.startCapture()
    stream = capture
  } catch {
    log("capture error: \(error.localizedDescription) — screen recording permission may be missing")
    try? await Task.sleep(nanoseconds: 3_000_000_000)
    await startCapture()
  }
}

Task { await startCapture() }
dispatchMain()
