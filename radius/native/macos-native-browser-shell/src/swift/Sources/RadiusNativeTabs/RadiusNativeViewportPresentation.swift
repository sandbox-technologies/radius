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
  private var openingSpinner: NSProgressIndicator?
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
      openingSpinner != nil || url.queryItems?.contains(where: {
        $0.name == "radiusChatCreation" && $0.value?.isEmpty == false
      }) == true else {
      layer?.backgroundColor = NSColor.clear.cgColor
      clearSpinner()
      setAccessibilityLabel("Loading page")
      return
    }
    layer?.backgroundColor = NSColor(white: dark ? 0.063 : 0.984, alpha: 1).cgColor
    guard openingSpinner == nil else { return }
    setAccessibilityLabel("Opening chat…")
    let spinner = NSProgressIndicator()
    spinner.style = .spinning
    spinner.controlSize = .small
    spinner.sizeToFit()
    spinner.frame.origin = NSPoint(x: floor(bounds.midX - spinner.frame.width / 2),
      y: floor(bounds.midY - spinner.frame.height / 2))
    spinner.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
    spinner.setAccessibilityElement(false)
    spinner.isHidden = true
    addSubview(spinner)
    openingSpinner = spinner

    // Avoid flashing a spinner for fast opens. Layout updates keep the original deadline.
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(300)) { [weak self, weak spinner] in
      guard let spinner, self?.openingSpinner === spinner else { return }
      spinner.isHidden = false
      spinner.startAnimation(nil)
    }
  }

  override func viewDidMoveToSuperview() {
    super.viewDidMoveToSuperview()
    if superview == nil { clearSpinner() }
  }

  private func clearSpinner() {
    openingSpinner?.stopAnimation(nil)
    openingSpinner?.removeFromSuperview()
    openingSpinner = nil
  }
}
