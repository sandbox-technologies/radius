import AppKit

/// Compact scope pills return to the window command palette.
@MainActor
final class RadiusNativeOmniboxActionsBadge: NSButton {
  static let height: CGFloat = 24
  // NSTextFieldCell adds four more points on each side of the glyphs.
  static let horizontalPadding: CGFloat = 6
  private var compact = false
  private var padding: CGFloat { compact ? 2 : Self.horizontalPadding }
  private let label = RadiusNativeTextField(labelWithString: "Actions")

  override var isFlipped: Bool { true }
  override var intrinsicContentSize: NSSize {
    // The field's intrinsic width can be rounded down or cached at its current
    // clipped width. The cell measures the complete title, including its insets.
    NSSize(width: ceil(label.cell?.cellSize.width ?? label.intrinsicContentSize.width)
      + padding * 2, height: compact ? 18 : Self.height)
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    title = ""
    isBordered = false
    setButtonType(.momentaryChange)
    wantsLayer = true
    clipsToBounds = false
    layer?.masksToBounds = false
    layer?.cornerRadius = Self.height / 2
    label.font = .systemFont(ofSize: 13, weight: .semibold)
    label.alignment = .center
    label.lineBreakMode = .byTruncatingTail
    label.drawsBackground = false
    label.setAccessibilityElement(false)
    addSubview(label)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel("Actions mode")
    setAccessibilityIdentifier("radius.omnibar.actions-badge")
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func update(title: String, accent: RadiusNativeRGBA,
    accessibility: RadiusNativeOmniboxAccessibilityAppearance, compact: Bool = false, backToSearch: Bool = false) {
    self.compact = compact
    label.font = compact ? .systemFont(ofSize: 11, weight: .medium) : .systemFont(ofSize: 13, weight: .semibold)
    label.stringValue = title
    setAccessibilityRole(compact ? .button : .staticText)
    let backTitle = backToSearch ? "Back to Search" : "Back to Command Palette"
    setAccessibilityLabel(compact ? "\(title), \(backTitle.lowercased())" : "\(title) mode")
    toolTip = compact ? backTitle : nil
    let fill = RadiusNativeActionColor.resolve(accent,
      increasedContrast: accessibility.increasedContrast)
    label.textColor = compact ? .labelColor : .white
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer?.backgroundColor = compact ? NSColor(cgColor: fill.chromeCGColor)?.withAlphaComponent(accessibility.increasedContrast ? 0.25 : 0.13).cgColor : fill.chromeCGColor
    layer?.shadowColor = fill.chromeCGColor
    layer?.shadowOpacity = compact || accessibility.reduceTransparency || accessibility.increasedContrast ? 0 : 0.20
    layer?.shadowRadius = 7
    layer?.shadowOffset = CGSize(width: 0, height: 2)
    CATransaction.commit()
    invalidateIntrinsicContentSize()
    needsLayout = true
  }

  override func layout() {
    super.layout()
    let height = min(bounds.height, ceil(label.intrinsicContentSize.height))
    label.frame = CGRect(x: padding, y: floor((bounds.height - height) / 2),
      width: max(0, bounds.width - padding * 2), height: height)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer?.cornerRadius = compact ? 4 : bounds.height / 2
    layer?.shadowPath = CGPath(roundedRect: bounds, cornerWidth: bounds.height / 2,
      cornerHeight: bounds.height / 2, transform: nil)
    CATransaction.commit()
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    compact && super.hitTest(point) != nil ? self : nil
  }

  override func resetCursorRects() {
    super.resetCursorRects()
    if compact { addCursorRect(bounds, cursor: .pointingHand) }
  }
}
