import Foundation
import CanvasKit

/// Loads a compiled design dylib and runs its install entry point. The dylib
/// links the same CanvasKit image the host embeds, so registration lands in
/// the shared registry. A loaded dylib is never unloaded; a new revision is a
/// new file, and its install replaces the registry entry.
enum DesignLoader {
    typealias InstallFunction = @convention(c) () -> Void

    static func load(dylibPath: String, revisionId: String) {
        guard FileManager.default.fileExists(atPath: dylibPath) else {
            NSLog("CanvasHost: no dylib at \(dylibPath)")
            return
        }
        guard let handle = dlopen(dylibPath, RTLD_NOW) else {
            NSLog("CanvasHost: dlopen failed: \(String(cString: dlerror()))")
            return
        }
        guard let symbol = dlsym(handle, "canvas_dylib_install") else {
            NSLog("CanvasHost: no canvas_dylib_install in \(dylibPath)")
            return
        }
        let install = unsafeBitCast(symbol, to: InstallFunction.self)
        install()
        let active = CanvasDesignRegistry.active?.revisionId ?? "nil"
        NSLog("CanvasHost: installed revision \(revisionId), registry now: \(active)")
    }
}
