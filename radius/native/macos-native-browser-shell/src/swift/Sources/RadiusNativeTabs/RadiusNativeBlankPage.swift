import AppKit

struct RadiusNativeBlankPagePlan: Equatable {
  let id: String
  let frame: CGRect
  let emptyWindow: Bool
  var tabID: Int? = nil

  static func make(state: RadiusNativeBrowserShellState, geometry: RadiusNativeBrowserGeometryLayout,
    splitViewports: [RadiusNativeBrowserSplitViewportGeometry]) -> [Self] {
    guard !state.contentFullscreen, !state.browserContentHidden else { return [] }
    if RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state), let frame = geometry.browserCardFrame {
      return [.init(id: "empty-window", frame: frame, emptyWindow: true)]
    }
    // Never mistake a loading, hidden, or unattached real page for a blank.
    let blankIDs = Set(state.tabs.filter { $0.url == "about:blank" && !$0.loading }.map(\.tabId))
    if !splitViewports.isEmpty {
      return splitViewports.compactMap { pane in
        guard pane.tabId == pane.targetWebContentsId, blankIDs.contains(pane.tabId) else { return nil }
        return .init(id: pane.cellId, frame: pane.viewportRect.cgRect, emptyWindow: false, tabID: pane.tabId)
      }
    }
    guard let active = state.activeTabId, blankIDs.contains(active), state.singlePaneLayout.enabled,
      state.singlePaneLayout.targetWebContentsId == active, let frame = geometry.viewportRect else { return [] }
    return [.init(id: "tab-\(active)", frame: frame, emptyWindow: false, tabID: active)]
  }
}

/// Content, not chrome: a quiet opaque canvas surrounded by the glass shell.
/// Passive by design; native page/palette focus and split hit testing stay intact.
@MainActor
final class RadiusNativeBlankPageView: NSView {
  private let artwork = RadiusNativeBlankPageArtworkView(frame: .zero)
  private let title = RadiusNativeTextField(labelWithString: "Room for something new")
  private let hint = RadiusNativeBlankPageHintView(frame: .zero)
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.cornerRadius = 10
    layer?.masksToBounds = true
    title.font = .systemFont(ofSize: 21, weight: .medium)
    title.alignment = .center
    title.lineBreakMode = .byTruncatingTail
    for view in [artwork, title, hint] { addSubview(view) }
    setAccessibilityIdentifier("radius.native-shell.blank-page")
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    needsLayout = true
  }

  func update(dark: Bool, emptyWindow: Bool) {
    appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    layer?.backgroundColor = NSColor(srgbRed: dark ? 0.133 : 0.988, green: dark ? 0.149 : 0.988, blue: dark ? 0.149 : 0.988, alpha: 1).cgColor
    title.textColor = dark ? NSColor(srgbRed: 0.937, green: 0.941, blue: 0.922, alpha: 1)
      : NSColor(srgbRed: 0.212, green: 0.220, blue: 0.227, alpha: 1)
    hint.update(dark: dark, shortcut: emptyWindow ? "⌘T" : "⌘L")
    needsLayout = true
  }

  override func layout() {
    super.layout()
    let width = max(0, min(380, bounds.width - 40))
    let x = (bounds.width - width) / 2
    // Keep the same generous illustration-to-copy spacing as the playground.
    // In short panes collapse the artwork first, keeping the shortcut readable.
    let showArtwork = bounds.height >= 300 && bounds.width >= 180
    let hintHeight: CGFloat = width < 340 ? 58 : 22
    let footerHeight = 43 + hintHeight
    let artworkWidth = min(350, max(0, bounds.width - 40), max(0, bounds.height - footerHeight - 24) * 4 / 3)
    let artworkHeight = showArtwork ? artworkWidth * 0.75 : 0
    let contentHeight = artworkHeight + footerHeight
    let y = max(12, (bounds.height - contentHeight) / 2)
    // Keep the artwork's backing bitmap on physical pixel boundaries. A
    // fractional layer origin resamples even directly drawn vector edges.
    artwork.frame = backingAlignedRect(.init(x: (bounds.width - artworkWidth) / 2, y: y,
      width: artworkWidth, height: artworkHeight), options: .alignAllEdgesNearest)
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .center
    title.attributedStringValue = NSAttributedString(string: "Room for something new", attributes: [
      .font: NSFont.systemFont(ofSize: bounds.width < 320 ? 18 : 21, weight: .medium),
      .kern: -0.35, .paragraphStyle: paragraph, .foregroundColor: title.textColor ?? NSColor.labelColor])
    title.frame = .init(x: x, y: y + artworkHeight + 5, width: width, height: 30)
    hint.frame = .init(x: x, y: y + artworkHeight + 43, width: width, height: hintHeight)
    artwork.isHidden = !showArtwork
    title.isHidden = bounds.height < 120
    hint.isHidden = bounds.height < 120
  }
}

/// One text layout owns the sentence, line wrapping and inline keycap baseline.
@MainActor
final class RadiusNativeBlankPageHintView: NSView {
  private let label = RadiusNativeTextField(wrappingLabelWithString: "")
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override init(frame: NSRect) {
    super.init(frame: frame)
    label.maximumNumberOfLines = 3
    label.setAccessibilityHidden(true)
    addSubview(label)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func update(dark: Bool, shortcut: String) {
    let font = NSFont.systemFont(ofSize: 12)
    let muted = dark ? NSColor(srgbRed: 0.6, green: 0.624, blue: 0.6, alpha: 1)
      : NSColor(srgbRed: 0.522, green: 0.529, blue: 0.502, alpha: 1)
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .center
    paragraph.lineBreakMode = .byWordWrapping
    paragraph.lineSpacing = 3
    let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: muted, .paragraphStyle: paragraph]
    let text = NSMutableAttributedString(string: "Press\u{00a0}", attributes: attributes)
    let attachment = NSTextAttachment()
    let size = CGSize(width: 26, height: 19)
    attachment.image = Self.keycap(shortcut, dark: dark, size: size)
    // Center the keycap on the sentence's cap-height, rather than pinning its
    // top to a label frame. AppKit keeps it attached to the line's baseline.
    attachment.bounds = CGRect(x: 0, y: (font.capHeight - size.height) / 2, width: size.width, height: size.height)
    text.append(NSAttributedString(attachment: attachment))
    let action = shortcut == "⌘T" ? " to start a new chat." : " to open the control panel."
    text.append(NSAttributedString(string: action, attributes: attributes))
    text.addAttributes(attributes, range: NSRange(location: 0, length: text.length))
    label.attributedStringValue = text
    setAccessibilityLabel("Press \(shortcut)\(action)")
    needsLayout = true
  }

  private static func keycap(_ shortcut: String, dark: Bool, size: CGSize) -> NSImage {
    // A drawing representation regenerates at the display resolution; no
    // bitmap is stretched when this inline attachment moves between screens.
    NSImage(size: size, flipped: false) { rect in
      let path = NSBezierPath(roundedRect: rect.insetBy(dx: 0.5, dy: 0.5), xRadius: 3, yRadius: 3)
      (dark ? NSColor(white: 0.19, alpha: 1) : .white).setFill(); path.fill()
      NSColor(white: dark ? 0.3 : 0.88, alpha: 1).setStroke(); path.lineWidth = 1; path.stroke()
      let attributes: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: 10),
        .foregroundColor: NSColor(white: dark ? 0.9 : 0.22, alpha: 1)]
      let text = shortcut as NSString
      let textSize = text.size(withAttributes: attributes)
      text.draw(at: CGPoint(x: rect.midX - textSize.width / 2, y: rect.midY - textSize.height / 2), withAttributes: attributes)
      return true
    }
  }

  override func layout() {
    super.layout()
    label.frame = bounds
  }
}
