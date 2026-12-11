import AppKit
import QuartzCore

/// Compact desktop proportions shared by the card layout and its row painter.
/// Keep the original Radius 49×36 quick tiles; site settings must not enlarge them.
enum RadiusNativePageControlMetrics {
  static let cardWidth: CGFloat = 244
  static let inset: CGFloat = 12
  static let tileGap: CGFloat = 8
  static let rowHeight: CGFloat = 36
  static let iconDiameter: CGFloat = 24
  static let glyphSize: CGFloat = 12
  static let rowPadding: CGFloat = 6
  static let iconTextGap: CGFloat = 8
  static let textLeading = rowPadding + iconDiameter + iconTextGap
  static let titleFont = NSFont.systemFont(ofSize: 12, weight: .regular)
  static let detailFont = NSFont.systemFont(ofSize: 11)
  static let lineHeight: CGFloat = 14
}

/// One native hit/keyboard/AX target; the two text lines and icon are decorative.
final class RadiusNativeSiteControlButton: RadiusNativeSidebarActionButton {
  let rowTitle: String
  let symbol: String
  let selectedSymbol: String
  private(set) var detail = "Loading…"
  private var value: Bool?
  private let offIcon = CALayer()
  private let onIcon = CALayer()
  private static let transitionKey = "radius.site-control.icon-opacity"

  init(title: String, symbol: String, selectedSymbol: String) {
    rowTitle = title; self.symbol = symbol; self.selectedSymbol = selectedSymbol
    super.init(frame: .zero)
    self.title = ""
    // The Radius layer owns feedback; don't overlay AppKit's button highlight.
    (cell as? NSButtonCell)?.highlightsBy = []
    focusRingType = .exterior
    setAccessibilityLabel(title)
    setAccessibilityValue(detail)
    isEnabled = false
    offIcon.name = "radius.site-control.off-icon"
    onIcon.name = "radius.site-control.on-icon"
    layer?.addSublayer(offIcon); layer?.addSublayer(onIcon)
    updateIconArtwork()
    presentIcon(animated: false)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func configure(value: Bool?, host: String? = nil) {
    let changed = self.value != nil && value != nil && self.value != value
    self.value = value
    detail = value.map { ($0 ? "On" : "Off") + (host.map { " for \($0)" } ?? "") } ?? "Unavailable"
    isEnabled = value != nil
    setAccessibilityValue(detail)
    RadiusNativeTooltip.install(on: self, title: "\(rowTitle): \(detail)")
    needsDisplay = true
    // Initial loading, refreshes and unavailable states must not look like a toggle.
    if changed || value == nil { presentIcon(animated: changed) }
    else if onIcon.opacity != (value == true ? 1 : 0) || interactionReducedMotion ||
      NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { presentIcon(animated: false) }
  }

  override var interactionReducedMotion: Bool {
    didSet { if interactionReducedMotion { presentIcon(animated: false) } }
  }

  override func layout() {
    super.layout()
    let diameter = RadiusNativePageControlMetrics.iconDiameter
    let circle = CGRect(x: RadiusNativePageControlMetrics.rowPadding,
      y: (bounds.height - diameter) / 2, width: diameter, height: diameter)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    offIcon.frame = circle; onIcon.frame = circle
    CATransaction.commit()
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    updateIconArtwork()
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    updateIconArtwork()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    updateIconArtwork()
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow == nil { presentIcon(animated: false) }
    super.viewWillMove(toWindow: newWindow)
  }

  private func updateIconArtwork() {
    let diameter = RadiusNativePageControlMetrics.iconDiameter
    let scale = window?.backingScaleFactor ?? 2
    effectiveAppearance.performAsCurrentDrawingAppearance {
      CATransaction.begin(); CATransaction.setDisableActions(true)
      for (icon, on) in [(offIcon, false), (onIcon, true)] {
        let name = on ? selectedSymbol : symbol
        let plate = on ? NSColor.labelColor : NSColor.quaternaryLabelColor
        let ink = on ? NSColor.controlBackgroundColor : NSColor.secondaryLabelColor
        let glyph = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
          .withSymbolConfiguration(.init(pointSize: RadiusNativePageControlMetrics.glyphSize, weight: .regular)
            .applying(.init(paletteColors: [ink])))
        let image = NSImage(size: CGSize(width: diameter * scale, height: diameter * scale), flipped: false) { _ in
          let transform = NSAffineTransform(); transform.scale(by: scale); transform.concat()
          let circle = CGRect(x: 0, y: 0, width: diameter, height: diameter)
          plate.setFill(); NSBezierPath(ovalIn: circle).fill()
          let inset = (diameter - RadiusNativePageControlMetrics.glyphSize) / 2
          glyph?.draw(in: circle.insetBy(dx: inset, dy: inset), from: .zero,
            operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
          return true
        }
        icon.contentsScale = scale
        icon.contents = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
      }
      CATransaction.commit()
    }
  }

  private func presentIcon(animated: Bool) {
    let animate = animated && window != nil && !interactionReducedMotion &&
      !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    for (icon, on) in [(offIcon, false), (onIcon, true)] {
      let target: Float = (value == true) == on ? 1 : 0
      // Retarget from the rendered blend, not the last logical endpoint.
      let from = icon.presentation()?.opacity ?? icon.opacity
      icon.removeAnimation(forKey: Self.transitionKey)
      CATransaction.begin(); CATransaction.setDisableActions(true)
      icon.opacity = target
      CATransaction.commit()
      if animate && from != target {
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = from; fade.toValue = target
        fade.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
        fade.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        icon.add(fade, forKey: Self.transitionKey)
      }
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingTail
    let lineHeight = RadiusNativePageControlMetrics.lineHeight
    let leading = RadiusNativePageControlMetrics.textLeading
    let titleY = isFlipped ? bounds.midY - lineHeight : bounds.midY
    let detailY = isFlipped ? bounds.midY : bounds.midY - lineHeight
    let textWidth = max(0, bounds.width - leading - RadiusNativePageControlMetrics.rowPadding)
    (rowTitle as NSString).draw(in: CGRect(x: leading, y: titleY, width: textWidth, height: lineHeight),
      withAttributes: [.font: RadiusNativePageControlMetrics.titleFont,
        .foregroundColor: NSColor.labelColor, .paragraphStyle: paragraph])
    (detail as NSString).draw(in: CGRect(x: leading, y: detailY, width: textWidth, height: lineHeight),
      withAttributes: [.font: RadiusNativePageControlMetrics.detailFont,
        .foregroundColor: NSColor.secondaryLabelColor, .paragraphStyle: paragraph])
  }
}
