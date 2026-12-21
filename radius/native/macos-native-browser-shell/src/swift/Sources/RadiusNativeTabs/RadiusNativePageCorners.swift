import CoreGraphics
import ElectronBrowser

/// One shape for the native page card and its engine-owned content surface.
/// A split's toolbar supplies the top corners; the inset guest supplies the
/// bottom corners, so there is no curved seam between toolbar and webpage.
enum RadiusNativePageCorners {
  static var radius: CGFloat { radius(lowGraphics: RadiusNativeLowGraphics.enabled) }

  static func radius(lowGraphics: Bool) -> CGFloat { lowGraphics ? 0 : 10 }

  static func viewport(
    fullscreen: Bool,
    split: Bool,
    hasToolbar: Bool,
    lowGraphics: Bool = RadiusNativeLowGraphics.enabled
  ) -> NativeBrowserViewportCorners {
    guard !fullscreen, !lowGraphics else { return .square }
    let bottom: UInt32 = split ? 9 : 10 // Split content sits inside a one-point border.
    let top: UInt32 = hasToolbar || split ? 0 : bottom
    return .init(topLeft: top, topRight: top, bottomRight: bottom, bottomLeft: bottom)
  }
}

@_cdecl("RadiusNativeTabsIsLowGraphicsMode")
public func RadiusNativeTabsIsLowGraphicsMode() -> Bool {
  RadiusNativeLowGraphics.enabled
}
