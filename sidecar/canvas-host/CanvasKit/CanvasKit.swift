// The contract between the host app and a compiled design dylib. Both link
// this one framework image, so the registry is genuinely shared state inside
// the host process. The design dylib registers its root view at install time;
// the host reads it on every refresh cycle.

import SwiftUI

public enum CanvasDesignRegistry {
    public struct Registration {
        public let revisionId: String
        public let makeRoot: () -> AnyView
    }

    private static var current: Registration?

    public static func install(revisionId: String, makeRoot: @escaping () -> AnyView) {
        current = Registration(revisionId: revisionId, makeRoot: makeRoot)
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .canvasDesignInstalled, object: nil)
        }
    }

    public static var active: Registration? { current }
}

public extension Notification.Name {
    static let canvasDesignInstalled = Notification.Name("CanvasDesignInstalled")
}
