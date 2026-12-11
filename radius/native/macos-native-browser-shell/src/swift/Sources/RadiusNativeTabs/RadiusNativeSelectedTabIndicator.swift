import AppKit
import CoreImage
import QuartzCore

enum RadiusNativeSelectedTabDirection: String {
  case up, down

  static func resolve(row: CGRect, viewport: CGRect) -> Self? {
    guard !row.isEmpty, !viewport.isEmpty else { return nil }
    if row.maxY <= viewport.minY { return .up }
    if row.minY >= viewport.maxY { return .down }
    return nil
  }
}

/// A fixed sidebar affordance, outside the scrolling document. Only its
/// presentation animates; the full button accepts input from the first frame.
@MainActor
final class RadiusNativeSelectedTabIndicator: NSView {
  static let size = CGSize(width: 50, height: 28)
  private static let cornerRadius: CGFloat = 10
  let button = RadiusNativeSidebarActionButton(frame: .zero)
  private let glass = RadiusNativeGlassEffectView(placement: .overlay)
  private let favicon = NSImageView()
  private let arrow = NSImageView()
  private let images = RadiusNativeTabFaviconImageCache()
  private let blur = CIFilter(name: "CIGaussianBlur")
  private let clock: RadiusRowAnimationClock
  private var fromProgress: CGFloat = 0
  private var elapsed: Double = 0
  private(set) var progress: CGFloat = 0
  private(set) var direction: RadiusNativeSelectedTabDirection?
  var onReveal: (() -> Void)?
  override var isFlipped: Bool { true }

  init(clock: RadiusRowAnimationClock? = nil) {
    self.clock = clock ?? RadiusRowAnimationClock()
    super.init(frame: .zero)
    wantsLayer = true
    clipsToBounds = false
    isHidden = true
    identifier = .init("radius.native-shell.selected-tab-indicator")
    glass.identifier = .init("radius.native-shell.selected-tab-glass")
    glass.clipsToBounds = false
    glass.layer?.masksToBounds = false
    glass.layer?.shadowColor = NSColor.black.cgColor
    glass.layer?.shadowOffset = CGSize(width: 0, height: 2)
    glass.layer?.shadowRadius = 6
    addSubview(glass)
    button.title = ""
    button.setButtonType(.momentaryPushIn)
    button.target = self
    button.action = #selector(reveal)
    button.setAccessibilityIdentifier("radius.native-shell.reveal-selected-tab")
    addSubview(button)
    for image in [favicon, arrow] {
      image.imageScaling = .scaleProportionallyDown
      image.setAccessibilityElement(false)
      button.addSubview(image)
    }
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layout() {
    super.layout()
    button.frame = bounds
    button.layer?.cornerRadius = Self.cornerRadius
    glass.frame = bounds
    glass.setCornerRadius(Self.cornerRadius)
    glass.layer?.shadowPath = CGPath(roundedRect: glass.bounds,
      cornerWidth: Self.cornerRadius, cornerHeight: Self.cornerRadius, transform: nil)
    favicon.frame = CGRect(x: 10, y: 6, width: 16, height: 16)
    arrow.frame = CGRect(x: 30, y: 7.5, width: 13, height: 13)
    paint()
  }

  func updateContent(title: String, favicon source: String?, dark: Bool,
    appearance: RadiusNativeTabAppearance, reducedMotion: Bool) {
    self.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    glass.updateControlAppearance(dark: dark)
    // A floating locator needs a denser frost than the quiet toolbar glass:
    // keep its full-strength material and tint above busy tab titles/icons.
    glass.effectView.alphaValue = 1
    glass.setTintColor(NSColor(calibratedWhite: dark ? 0.17 : 1, alpha: 0.8))
    glass.layer?.shadowOpacity = dark ? 0.28 : 0.18
    button.interactionReducedMotion = reducedMotion
    button.update(dark: dark, surface: .toolbar)
    favicon.image = images.image(fromDataURI: source) ?? images.fallbackImage(
      RadiusNativeFaviconFallbackResolver.resolve(active: true, dark: dark,
        containerSize: 16, appearance: appearance))
    arrow.contentTintColor = .secondaryLabelColor
    let label = "Show selected tab: \(title)"
    RadiusNativeTooltip.install(on: button, title: label)
    button.setAccessibilityLabel(label)
  }

  func present(_ direction: RadiusNativeSelectedTabDirection?, reducedMotion: Bool) {
    let previousDirection = self.direction
    let wasVisible = self.direction != nil
    self.direction = direction
    if let direction, direction != previousDirection {
      arrow.image = NSImage(systemSymbolName: "arrow.\(direction.rawValue)", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 13, weight: .medium))
      button.setAccessibilityHelp("Scroll \(direction.rawValue) to the selected tab")
    }
    let visible = direction != nil
    setAccessibilityHidden(!visible)
    button.setAccessibilityHidden(!visible)
    if reducedMotion {
      clock.stop(self)
      progress = visible ? 1 : 0
      paint()
      return
    }
    guard wasVisible != visible else { return }
    fromProgress = progress
    elapsed = 0
    isHidden = false
    guard clock.start(self, view: self, tick: { [weak self] delta in self?.advance(by: delta) }) else {
      progress = visible ? 1 : 0
      paint()
      return
    }
    paint()
  }

  private func advance(by delta: Double) {
    elapsed += delta
    let t = min(1, elapsed / (RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000))
    let target: CGFloat = direction == nil ? 0 : 1
    progress = fromProgress + (target - fromProgress) * CGFloat(1 - pow(1 - t, 3))
    if t >= 1 - 0.000000001 { clock.stop(self); progress = target }
    paint()
  }

  private func paint() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    alphaValue = progress
    isHidden = direction == nil && progress == 0
    let scale = 0.82 + 0.18 * progress
    var transform = CATransform3DMakeTranslation(bounds.midX, bounds.midY + 6 * (1 - progress), 0)
    transform = CATransform3DScale(transform, scale, scale, 1)
    layer?.sublayerTransform = CATransform3DTranslate(transform, -bounds.midX, -bounds.midY, 0)
    if progress > 0 && progress < 1, let blur {
      blur.setValue(3 * (1 - progress), forKey: kCIInputRadiusKey)
      layer?.filters = [blur]
    } else {
      layer?.filters = nil
    }
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard direction != nil, !isHiddenOrHasHiddenAncestor,
      bounds.contains(convert(point, from: superview)) else { return nil }
    return button
  }

  @objc private func reveal() {
    guard direction != nil else { return }
    onReveal?()
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow == nil { reset() }
    super.viewWillMove(toWindow: newWindow)
  }

  func reset() {
    clock.stop(self)
    direction = nil
    progress = 0
    setAccessibilityHidden(true)
    button.setAccessibilityHidden(true)
    paint()
  }
}
