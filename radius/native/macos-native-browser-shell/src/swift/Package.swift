// swift-tools-version: 6.2

import PackageDescription

let browser = Target.Dependency.product(name: "ElectronBrowser", package: "electron-browser")
let browserABI = Target.Dependency.product(name: "CElectronNativeBrowser", package: "electron-browser")

let package = Package(
  name: "RadiusNativeTabs",
  platforms: [
    .macOS(.v13),
  ],
  products: [
    .library(
      name: "RadiusNativeTabs",
      type: .dynamic,
      targets: ["RadiusNativeTabs"]
    ),
  ],
  dependencies: [
    .package(path: "../../../../node_modules/electron/electron-browser"),
    .package(path: "../../../pane-kit"),
    .package(
      url: "https://github.com/b3ll/Motion.git",
      revision: "c9a57f9d2b9d0a1e1b905753175e75a422d381d5"
    ),
  ],
  targets: [
    .target(name: "CRadiusPanePreview", cxxSettings: [.unsafeFlags(["-fobjc-arc"])], linkerSettings: [
      .linkedFramework("AppKit"), .linkedFramework("QuartzCore")
    ]),
    .target(name: "RadiusSessionPersistence", dependencies: [browser],
            swiftSettings: [.swiftLanguageMode(.v6)]),
    .target(name: "RadiusBrowserWindow", dependencies: [browser, "RadiusSessionPersistence"],
            swiftSettings: [.swiftLanguageMode(.v6)]),
    .target(
      name: "RadiusNativeTabs",
      dependencies: ["Motion", browser, browserABI, "RadiusBrowserWindow", "RadiusSessionPersistence", "CRadiusPanePreview",
                     .product(name: "RadiusPaneKit", package: "pane-kit")]
    ),
    .testTarget(name: "RadiusBrowserBridgeTests", dependencies: [browser, "RadiusBrowserWindow", "RadiusNativeTabs", "RadiusSessionPersistence", browserABI]),
    .testTarget(name: "RadiusSessionPersistenceTests", dependencies: ["RadiusSessionPersistence", browser, browserABI],
                resources: [.copy("Fixtures")]),
    .testTarget(
      name: "RadiusNativeTabsTests",
      dependencies: ["RadiusNativeTabs", browser, browserABI],
      resources: [.copy("Fixtures")]
    ),
  ],
  swiftLanguageModes: [.v5]
)
