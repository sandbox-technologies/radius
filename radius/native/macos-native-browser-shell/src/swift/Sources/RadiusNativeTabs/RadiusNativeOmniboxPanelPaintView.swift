import AppKit
import QuartzCore

/// A finite, whole-palette pulse. The card center stays fixed, including when
/// its container has asymmetric shadow gutters or AppKit changes its layer anchor.
enum RadiusNativeOmniboxActionsMotion {
  static let key = "radius.omnibox.actions-entry"
  // Deliberately slower than the standard 80 ms interaction, at the user's
  // request: switching modes needs time for the bounce and halo to bloom/settle.
  static let duration: CFTimeInterval = 0.22

  static func animation(card: CGRect, bounds: CGRect, anchorPoint: CGPoint,
    entering: Bool = true, initialScale: CGFloat = 1) -> CAKeyframeAnimation {
    let anchor = CGPoint(x: bounds.minX + bounds.width * anchorPoint.x,
      y: bounds.minY + bounds.height * anchorPoint.y)
    let animation = CAKeyframeAnimation(keyPath: "transform")
    let scales = entering ? [initialScale, 0.997, 1.008, 1.0] : [initialScale, 1.004, 0.997, 1.0]
    animation.values = scales.map { scale in
      var transform = CATransform3DMakeScale(scale, scale, 1)
      transform.m41 = (1 - scale) * (card.midX - anchor.x)
      transform.m42 = (1 - scale) * (card.midY - anchor.y)
      return NSValue(caTransform3D: transform)
    }
    animation.keyTimes = [0, 0.2, 0.55, 1]
    animation.timingFunctions = [.init(name: .easeOut), .init(name: .easeInEaseOut), .init(name: .easeOut)]
    animation.duration = duration
    return animation
  }
}

struct RadiusNativeOmniboxActionsTransition {
  let wasActions: Bool
  let scale: CGFloat
  let glow: RadiusNativeOmniboxGlowState
}

/// Host-owned paint. Mode transitions scale the shared palette container so the
/// background and its sibling controls (including the live field editor) move together.
final class RadiusNativeOmniboxPanelPaintView: NSView {
  weak var actionsMotionHost: NSView?
  private let shadowView = RadiusNativeOmniboxShadowView(frame: .zero)
  private let glowView = RadiusNativeOmniboxGlowView(frame: .zero)
  private let glassView = RadiusNativeGlassEffectView(placement: .overlay)
  private let cardLayer = CAShapeLayer()
  private var card: CGRect = .zero
  private var theme = RadiusNativeOmniboxPanelTheme(dark: false)
  private var contrast = false
  private var reduceTransparency = false
  private var configured = false
  private var revealFence = RadiusNativeOmniboxRevealFence()

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true; addSubview(shadowView); addSubview(glowView); addSubview(glassView); layer?.addSublayer(cardLayer)
    if #available(macOS 14.0, *) { clipsToBounds = false }
    glassView.isHidden = true
    glassView.setAccessibilityIdentifier("radius.omnibar.glass")
    cardLayer.zPosition = 1
    setAccessibilityElement(false); setAccessibilityHidden(true)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func update(card: CGRect, theme: RadiusNativeOmniboxPanelTheme, increasedContrast: Bool,
    reduceTransparency: Bool = false) {
    guard !configured || self.card != card || self.theme != theme || contrast != increasedContrast
      || self.reduceTransparency != reduceTransparency else { return }
    configured = true; self.card = card; self.theme = theme; contrast = increasedContrast
    self.reduceTransparency = reduceTransparency
    settle()
    let glass = !theme.headerSearch && !reduceTransparency && !increasedContrast
      && (theme.commandPalette || glassView.usesLiquidGlass)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    glassView.frame = card
    glassView.isHidden = !glass
    glassView.appearance = NSAppearance(named: theme.dark ? .darkAqua : .aqua)
    glassView.setCornerRadius(theme.cornerRadius)
    glassView.setTintColor(theme.commandPalette ? nil : theme.glassTint.omniboxNSColor)
    glassView.applyEnvironment(reduceTransparency: reduceTransparency, increaseContrast: increasedContrast)
    cardLayer.frame = bounds; cardLayer.contentsScale = window?.backingScaleFactor ?? 2
    cardLayer.path = RadiusNativeOmniboxPanelPath.rounded(card, radius: theme.cornerRadius)
    cardLayer.fillColor = (glass ? (glassView.usesLiquidGlass ? .clear : theme.glassTint) : theme.surface).chromeCGColor
    // Native glass owns its edge; accessible opaque mode retains a clear rim.
    cardLayer.lineWidth = increasedContrast ? 1.5 : theme.headerSearch ? 0.5 : 0
    cardLayer.strokeColor = glass
      ? NSColor.white.withAlphaComponent(theme.dark ? 0.20 : 0.65).cgColor
      : theme.primary.withAlpha(increasedContrast ? 0.8 : 0.22).chromeCGColor
    CATransaction.commit()
    shadowView.frame = bounds
    shadowView.update(card: card, theme: theme, usesGlass: glass)
    glowView.frame = card.insetBy(dx: -RadiusNativeOmniboxGlowView.gutter,
      dy: -RadiusNativeOmniboxGlowView.gutter)
    glowView.update(card: card.offsetBy(dx: -glowView.frame.minX, dy: -glowView.frame.minY), theme: theme)
  }

  func captureActionsTransition() -> RadiusNativeOmniboxActionsTransition {
    .init(wasActions: theme.actionsAccent != nil,
      scale: actionsMotionHost?.layer?.presentation()?.transform.m11 ?? 1, glow: glowView.capture())
  }

  func animateActionsTransition(from previous: RadiusNativeOmniboxActionsTransition, reducedMotion: Bool) {
    settle()
    let entering = theme.actionsAccent != nil
    guard configured, previous.wasActions != entering, !reducedMotion, window != nil,
      let host = actionsMotionHost, let layer = host.layer else { return }
    // Animate the common ancestor once, not the paint alone or each child.
    // Native layout and responder ownership stay intact; rapid toggles resume
    // from the container's presentation scale and settle at its identity model.
    layer.add(RadiusNativeOmniboxActionsMotion.animation(card: host.convert(card, from: self), bounds: host.bounds,
      anchorPoint: layer.anchorPoint, entering: entering, initialScale: previous.scale),
      forKey: RadiusNativeOmniboxActionsMotion.key)
    glowView.animate(from: previous.glow, entering: entering)
  }

  func reveal(reducedMotion: Bool) {
    settle()
    guard configured, !reducedMotion, window != nil else { return }
    let token = revealFence.begin()
    shadowView.isHidden = true
    if theme.commandPalette || glassView.usesLiquidGlass {
      let fade = CABasicAnimation(keyPath: "opacity")
      fade.fromValue = 0; fade.toValue = 1; fade.duration = RadiusNativeOmniboxPanelTheme.revealDuration
      glassView.layer?.add(fade, forKey: "radius.omnibox.reveal")
      cardLayer.add(fade, forKey: "radius.omnibox.reveal")
      shadowView.isHidden = theme.actionsAccent != nil
      return
    }
    let compact = CGRect(x: card.minX, y: card.minY+14, width: card.width, height: 31)
    let animation = CABasicAnimation(keyPath: "path")
    animation.fromValue = RadiusNativeOmniboxPanelPath.rounded(compact, radius: RadiusNativeOmniboxPanelTheme.compactRadius)
    animation.toValue = cardLayer.path
    animation.duration = RadiusNativeOmniboxPanelTheme.revealDuration
    animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
    CATransaction.begin()
    CATransaction.setCompletionBlock { [weak self] in
      // Completion is queued after the committed animation, never inferred from
      // a timer. A replaced/dismissed presentation cannot publish its old shadow.
      Task { @MainActor [weak self] in
        guard let self, self.revealFence.complete(token) else { return }
        self.shadowView.isHidden = self.theme.actionsAccent != nil
      }
    }
    cardLayer.add(animation, forKey: "radius.omnibox.reveal")
    CATransaction.commit()
  }

  func settle() {
    actionsMotionHost?.layer?.removeAnimation(forKey: RadiusNativeOmniboxActionsMotion.key)
    glowView.settle()
    revealFence.cancel(); cardLayer.removeAnimation(forKey: "radius.omnibox.reveal")
    glassView.layer?.removeAnimation(forKey: "radius.omnibox.reveal")
    shadowView.isHidden = theme.actionsAccent != nil
  }
  func reset() { settle(); glowView.reset(); configured = false; glassView.isHidden = true }
  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    settle()
    cardLayer.contentsScale = window?.backingScaleFactor ?? 2
    shadowView.needsDisplay = true
  }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow == nil { settle() }
    super.viewWillMove(toWindow: newWindow)
  }
}

private final class RadiusNativeOmniboxShadowView: NSView {
  private var card = CGRect.zero
  private var theme = RadiusNativeOmniboxPanelTheme(dark: false)
  private var usesGlass = false
  private var path = NSBezierPath()
  override var isFlipped: Bool { true }
  override var isOpaque: Bool { false }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  func update(card: CGRect, theme: RadiusNativeOmniboxPanelTheme, usesGlass: Bool) {
    guard self.card != card || self.theme != theme || self.usesGlass != usesGlass else { return }
    self.card = card; self.theme = theme; self.usesGlass = usesGlass
    path = NSBezierPath(roundedRect: card, xRadius: theme.cornerRadius,
      yRadius: theme.cornerRadius)
    needsDisplay = true
  }
  override func draw(_ dirtyRect: NSRect) {
    guard !card.isEmpty else { return }
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    if usesGlass {
      // Paint shadow outside the card only. An opaque shadow-casting fill
      // inside the card would hide all content from the within-window blur.
      let outside = NSBezierPath(rect: bounds)
      outside.append(path)
      outside.windingRule = .evenOdd
      outside.addClip()
    }
    let shadow = NSShadow()
    shadow.shadowOffset = theme.actionsAccent == nil ? RadiusNativeOmniboxPanelTheme.shadowOffset : .zero
    shadow.shadowBlurRadius = RadiusNativeOmniboxPanelTheme.shadowBlur
    if theme.headerSearch {
      shadow.shadowBlurRadius = 8
      shadow.shadowOffset = CGSize(width: 0, height: -4)
    }
    shadow.shadowColor = theme.shadow.omniboxNSColor
    shadow.set(); theme.surface.omniboxNSColor.setFill(); path.fill()
  }
}

extension RadiusNativeRGBA {
  var omniboxNSColor: NSColor { NSColor(srgbRed: red, green: green, blue: blue, alpha: alpha) }
}
