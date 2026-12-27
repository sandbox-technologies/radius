import AppKit
import ElectronBrowser

/// A newly visible guest needs a presentation receipt. A continuously visible
/// guest keeps Chromium's retained frame during resize, navigation and reflow.
struct RadiusNativeViewportPresentationGate {
  struct Pane: Equatable {
    let tabID: Int
    let frame: CGRect
    var corners: NativeBrowserViewportCorners = .square
  }
  private(set) var sequence = -1
  private(set) var panes: [Pane] = []
  private(set) var presented: Set<Int> = []

  mutating func prepare(sequence: Int, panes: [Pane]) {
    presented.formIntersection(panes.map(\.tabID))
    self.sequence = sequence
    self.panes = panes
  }

  mutating func acknowledge(sequence: Int, tabID: Int) -> Bool {
    guard sequence == self.sequence, panes.contains(where: { $0.tabID == tabID }) else { return false }
    presented.insert(tabID)
    return true
  }

  var pending: [Pane] { panes.filter { !presented.contains($0.tabID) } }
}

/// Electron covers newly installed surfaces. The exception is a seeded chat:
/// main deliberately holds the previous viewport *before* installing the new
/// one. Use the existing input gate to identify the destination in that gap.
@MainActor
final class RadiusNativeViewportLoadingView: NSView {
  private let shape = CAShapeLayer()
  private var coversNewChat = false
  override var isFlipped: Bool { true }
  // Covered pages must not receive a click before their pixels are exposed.
  override func hitTest(_ point: NSPoint) -> NSView? {
    bounds.contains(convert(point, from: superview)) ? self : nil
  }
  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.masksToBounds = true
    layer?.mask = shape
    setAccessibilityElement(true)
    setAccessibilityLabel("Loading page")
    setAccessibilityIdentifier("radius.native-shell.viewport-loading")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  func update(corners: NativeBrowserViewportCorners, destination: String?, dark: Bool) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    shape.frame = bounds
    shape.path = RadiusNativeBrowserCardContentClip(frame: bounds, corners: corners).path(in: bounds)
    // The document may strip its one-shot seed before the first presentation.
    // The controller removes this view on receipt, hide, or target replacement.
    guard let destination, destination.hasPrefix("radius://chat/"),
      let url = URLComponents(string: destination), url.host == "chat",
      coversNewChat || url.queryItems?.contains(where: {
        $0.name == "radiusChatCreation" && $0.value?.isEmpty == false
      }) == true else {
      layer?.backgroundColor = NSColor.clear.cgColor
      coversNewChat = false
      setAccessibilityLabel("Loading page")
      return
    }
    // Match chat/index.html while the old page is still behind the input gate.
    coversNewChat = true
    let white: CGFloat = dark ? 27.0 / 255 : 250.0 / 255
    layer?.backgroundColor = NSColor(srgbRed: white, green: white, blue: white, alpha: 1).cgColor
    setAccessibilityLabel("Opening chat…")
  }
}
