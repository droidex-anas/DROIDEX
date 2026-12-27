// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "simulator-trace",
    platforms: [.macOS(.v14)],
    dependencies: [.package(url: "https://github.com/swiftlang/swift-syntax", exact: "604.0.0")],
    targets: [
        .target(
            name: "Rewriter",
            dependencies: [
                .product(name: "SwiftSyntax", package: "swift-syntax"),
                .product(name: "SwiftParser", package: "swift-syntax"),
            ]
        ),
        .executableTarget(
            name: "simulator-trace",
            dependencies: ["Rewriter"],
            resources: [.embedInCode("Support.swift.txt")]
        ),
        .testTarget(name: "RewriterTests", dependencies: ["Rewriter"]),
    ]
)
