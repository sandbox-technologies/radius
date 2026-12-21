import CoreGraphics
import ElectronBrowser

/// The same rounded guest shape sent to the native viewport bridge. A bounding
/// rectangle is too broad: it erases card/focus-ring ink in transparent corners.
struct RadiusNativeBrowserCardContentClip: Equatable, Sendable {
  let frame: CGRect
  let corners: NativeBrowserViewportCorners

  var hostedFrame: CGRect {
    CGRect(x: frame.minX.rounded(), y: frame.minY.rounded(),
      width: max(0, frame.maxX.rounded() - frame.minX.rounded()),
      height: max(0, frame.maxY.rounded() - frame.minY.rounded()))
  }

  /// Counter-wound relative to CGPath.addRect so the exact curves form holes
  /// in the chrome mask without boolean operations or overlapping XOR holes.
  func path(in rect: CGRect) -> CGPath {
    guard !rect.isEmpty else { return CGMutablePath() }
    let tl = CGFloat(corners.topLeft), tr = CGFloat(corners.topRight)
    let br = CGFloat(corners.bottomRight), bl = CGFloat(corners.bottomLeft)
    // Scale all radii together when a very small viewport cannot fit them.
    let scale = min(1, rect.width / max(1, tl + tr), rect.width / max(1, bl + br),
      rect.height / max(1, tl + bl), rect.height / max(1, tr + br))
    let path = CGMutablePath()
    path.move(to: CGPoint(x: rect.minX + tl * scale, y: rect.minY))
    if tl > 0 {
      path.addArc(center: CGPoint(x: rect.minX + tl * scale, y: rect.minY + tl * scale),
        radius: tl * scale, startAngle: -.pi / 2, endAngle: -.pi, clockwise: true)
    }
    path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY - bl * scale))
    if bl > 0 {
      path.addArc(center: CGPoint(x: rect.minX + bl * scale, y: rect.maxY - bl * scale),
        radius: bl * scale, startAngle: .pi, endAngle: .pi / 2, clockwise: true)
    }
    path.addLine(to: CGPoint(x: rect.maxX - br * scale, y: rect.maxY))
    if br > 0 {
      path.addArc(center: CGPoint(x: rect.maxX - br * scale, y: rect.maxY - br * scale),
        radius: br * scale, startAngle: .pi / 2, endAngle: 0, clockwise: true)
    }
    path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + tr * scale))
    if tr > 0 {
      path.addArc(center: CGPoint(x: rect.maxX - tr * scale, y: rect.minY + tr * scale),
        radius: tr * scale, startAngle: 0, endAngle: -.pi / 2, clockwise: true)
    }
    path.closeSubpath()
    return path
  }
}
