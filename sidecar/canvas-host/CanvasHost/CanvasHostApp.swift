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
    }
}
