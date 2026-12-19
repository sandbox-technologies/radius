import AppKit
import CoreText

enum RadiusNativeOmniboxShortcutMetrics {
  static let height: CGFloat = 24
  static let horizontalPadding: CGFloat = 8

  static func width(for contentWidth: CGFloat) -> CGFloat {
    // A two-point grid avoids one-point width jitter from asymmetric side
    // bearings (notably [ and ]), with at most one extra point of side padding.
    max(height, ceil((contentWidth + horizontalPadding * 2) / 2) * 2)
  }
}

/// Passive keycap text. NSTextFieldCell's insets and ascender/descender box do
/// not describe the visible bounds of combinations such as ⌘W, ⇧⌘[ and ⌘,.
/// Shape with the system font, then size and center the actual glyph ink.
@MainActor
final class RadiusNativeOmniboxShortcutLabel: RadiusNativeTextField {
  struct TextLayout {
    let line: CTLine
    let ink: CGRect

    init(line: CTLine) {
      self.line = line
      let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
      ink = bounds.isNull || bounds.isInfinite ? .zero : bounds
    }

    func baseline(in bounds: CGRect, scale: CGFloat, rightAligned: Bool = false) -> CGPoint {
      let scale = max(1, scale)
      let x = rightAligned ? bounds.maxX - ink.maxX : bounds.midX - ink.midX
      return CGPoint(x: (x * scale).rounded() / scale,
        y: ((bounds.midY + ink.midY) * scale).rounded() / scale)
    }

    func renderedInk(in bounds: CGRect, scale: CGFloat) -> CGRect {
      let baseline = baseline(in: bounds, scale: scale)
      return CGRect(x: baseline.x + ink.minX, y: baseline.y - ink.maxY,
        width: ink.width, height: ink.height)
    }
  }

  private var textLayout: TextLayout?
  private var attributes: [NSAttributedString.Key: Any] = [:]
  var contentWidth: CGFloat { ceil(textLayout?.ink.width ?? 0) }
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { false }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  static func measuredWidth(_ text: String, font: NSFont) -> CGFloat {
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text,
      attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font]))
    return ceil(TextLayout(line: line).ink.width)
  }

  func update(text: String, color: NSColor) {
    stringValue = text
    textColor = color
    attributes = [
      NSAttributedString.Key(kCTFontAttributeName as String): font ?? .systemFont(ofSize: 13),
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): color.cgColor,
    ]
    textLayout = TextLayout(line: CTLineCreateWithAttributedString(
      NSAttributedString(string: text, attributes: attributes)))
    needsDisplay = true
  }

  func visibleLayout(in bounds: CGRect) -> TextLayout? {
    let available = max(0, bounds.width - RadiusNativeOmniboxShortcutMetrics.horizontalPadding * 2)
    guard let layout = textLayout, !stringValue.isEmpty, available > 0 else { return nil }
    if layout.ink.width <= available { return layout }
    let ellipsis = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attributes))
    guard TextLayout(line: ellipsis).ink.width <= available else { return nil }
    // Truncation accepts typographic advances, while the chip uses ink bounds.
    // Account for side bearings, then check the resulting ink against the cap.
    var width = available + max(0, CTLineGetTypographicBounds(layout.line, nil, nil, nil) - layout.ink.width)
    for _ in 0..<2 {
      guard let line = CTLineCreateTruncatedLine(layout.line, width, .end, ellipsis) else { return nil }
      let fitted = TextLayout(line: line)
      if fitted.ink.width <= available { return fitted }
      width -= fitted.ink.width - available + 0.5
    }
    return nil
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let layout = visibleLayout(in: bounds),
      let context = NSGraphicsContext.current?.cgContext else { return }
    let baseline = layout.baseline(in: bounds, scale: window?.backingScaleFactor ?? 1, rightAligned: alignment == .right)
    context.saveGState()
    defer { context.restoreGState() }
    context.clip(to: bounds)
    context.translateBy(x: 0, y: bounds.minY + bounds.maxY)
    context.scaleBy(x: 1, y: -1)
    context.textMatrix = .identity
    context.textPosition = CGPoint(x: baseline.x, y: bounds.minY + bounds.maxY - baseline.y)
    CTLineDraw(layout.line, context)
  }
}
