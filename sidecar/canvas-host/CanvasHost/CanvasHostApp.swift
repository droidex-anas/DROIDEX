import SwiftUI
import CanvasKit

@main
struct CanvasHostApp: App {
    @StateObject private var runtime = HostRuntime()

    var body: some Scene {
        WindowGroup {
            DesignRootContainer()
                .environmentObject(runtime)
                .onAppear { runtime.start() }
        }
    }
}

/// The container the host owns: whatever the latest installed design renders,
/// swapped live when a new dylib registers itself. State belongs to the design
/// and resets when its revision changes, matching the canvas contract.
struct DesignRootContainer: View {
    @EnvironmentObject private var runtime: HostRuntime

    var body: some View {
        Group {
            if let registration = CanvasDesignRegistry.active {
                registration.makeRoot()
                    .id(registration.revisionId)
            } else {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("Waiting for design…")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(.systemBackground))
            }
        }
        .id(runtime.designGeneration)
        .overlay(alignment: .top) { CanvasStatusBar() }
        .overlay(alignment: .bottom) { CanvasHomeIndicator() }
    }
}

/// The system status bar is drawn outside the app's window, so the streamed
/// picture would miss it; this replica renders what the simulator shows —
/// the real time, signal, wifi and battery — inside the window instead.
struct CanvasStatusBar: View {
    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            HStack {
                Text(context.date, format: .dateTime.hour().minute())
                    .font(.system(size: 17, weight: .semibold))
                Spacer()
                HStack(spacing: 7) {
                    Image(systemName: "cellularbars")
                    Image(systemName: "wifi")
                    Image(systemName: "battery.100")
                }
                .font(.system(size: 16, weight: .medium))
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 32)
            .frame(height: 54)
        }
    }
}

/// The home indicator replica, matching what the system draws on the screen.
struct CanvasHomeIndicator: View {
    var body: some View {
        Capsule()
            .fill(Color.primary)
            .frame(width: 134, height: 5)
            .padding(.bottom, 8)
    }
}
