// swift-tools-version: 6.0
// Core logic for the Conspectus iOS app (ADR 0040): server configuration, API errors and, from I1 on, the
// API client and models. No UI, so it builds and tests on macOS with `swift test` (no simulator needed).
import PackageDescription

let package = Package(
    name: "ConspectusKit",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [.library(name: "ConspectusKit", targets: ["ConspectusKit"])],
    targets: [
        .target(name: "ConspectusKit"),
        .testTarget(name: "ConspectusKitTests", dependencies: ["ConspectusKit"]),
    ]
)
