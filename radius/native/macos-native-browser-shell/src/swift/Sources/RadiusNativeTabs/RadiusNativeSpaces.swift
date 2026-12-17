import AppKit
import QuartzCore
import CoreImage

public struct RadiusNativeSpace: Codable, Equatable, Sendable {
  static let maximumCount = 100
  public let id: String
  public let name: String
  public let icon: String?
  public let shortcut: String?
  public let color: String
  public let active: Bool

  public init(id: String, name: String, color: String, active: Bool, icon: String? = nil, shortcut: String? = nil) {
    self.id = id; self.name = name; self.color = color; self.active = active; self.icon = icon; self.shortcut = shortcut
  }

  static func normalized(_ values: [Self]) -> [Self] {
    var seen = Set<String>()
    return values.prefix(maximumCount).filter { !$0.id.isEmpty && $0.id.count <= 256 && seen.insert($0.id).inserted }
      .map { .init(id: $0.id, name: String($0.name.prefix(160)), color: String($0.color.prefix(32)), active: $0.active, icon: $0.icon.map { String($0.prefix(64)) }, shortcut: $0.shortcut.map { String($0.prefix(64)) }) }
  }
}

enum RadiusNativeSpacesLayout {
  static let targetWidth: CGFloat = 28
  static let minimumTargetWidth: CGFloat = 12
  static let minimumIconTargetWidth: CGFloat = 20
  static let height: CGFloat = 32
  static let dotDiameter: CGFloat = 6
  static let minimumDotDiameter: CGFloat = 4
  static let selectedDotDiameter: CGFloat = 8
  // The update and creation controls share a baseline with the Space switcher.
  static let edgeInset: CGFloat = 8
  static let utilityWidth: CGFloat = height
  static let utilityControlSize: CGFloat = 24
  static func utilityControlFrame(in slot: CGRect, size: CGFloat = utilityControlSize) -> CGRect {
    let diameter = max(0, min(size, min(slot.width, slot.height)))
    return CGRect(x: slot.midX - diameter / 2, y: slot.midY - diameter / 2,
      width: diameter, height: diameter)
  }
  static let bottomInset: CGFloat = edgeInset
  static let utilityGap: CGFloat = 4

  struct Footer {
    let addSpace: CGRect
    let update: CGRect
    let downloads: CGRect
    let spaces: CGRect
  }

  static func footer(width: CGFloat, height footerHeight: CGFloat,
    addSpaceVisible: Bool = false, remoteHostVisible: Bool = false, updateVisible: Bool = false, downloadsVisible: Bool = false) -> Footer {
    let y = max(88, footerHeight - height - bottomInset)
    let addSpaceWidth: CGFloat = addSpaceVisible ? utilityWidth : 0
    let updateX = edgeInset
    let updateWidth: CGFloat = updateVisible ? utilityWidth : 0
    let addSpaceX = width - edgeInset - utilityWidth
    let downloadWidth: CGFloat = downloadsVisible ? utilityWidth : 0
    let hostSlot = remoteHostVisible && addSpaceVisible ? RadiusNativeNavigationChromeGeometry.buttonSize + RadiusNativeNavigationChromeGeometry.gap : 0
    let downloadX = addSpaceX - hostSlot - (downloadsVisible ? utilityGap + utilityWidth : 0)
    let reserved = max(edgeInset + utilityWidth, updateX + updateWidth, width - downloadX)
    // Keep the dots centered while there is room for at least one Space target.
    let leading = min(reserved, max(updateX + updateWidth, width - reserved - targetWidth))
    return Footer(
      addSpace: CGRect(x: addSpaceX, y: y, width: addSpaceWidth, height: height),
      update: CGRect(x: updateX, y: y, width: updateWidth, height: height),
      downloads: CGRect(x: downloadX, y: y, width: downloadWidth, height: height),
      spaces: CGRect(x: leading, y: y, width: max(0, width - reserved - leading), height: height))
  }

  struct Density {
    let targetWidth: CGFloat
    let dotDiameter: CGFloat
  }

  /// Compress the row before scrolling, with the same density for every Space.
  /// Keep a readable minimum and a full-height hit target; the selected dot
  /// remains a larger landmark. Selection never changes spacing or scrolls.
  static func density(count: Int, availableWidth: CGFloat) -> Density {
    guard count > 0 else { return Density(targetWidth: targetWidth, dotDiameter: dotDiameter) }
    let width = min(targetWidth, max(minimumTargetWidth, availableWidth / CGFloat(count)))
    let fraction = (width - minimumTargetWidth) / (targetWidth - minimumTargetWidth)
    return Density(targetWidth: width,
      dotDiameter: minimumDotDiameter + fraction * (dotDiameter - minimumDotDiameter))
  }

  /// Creation belongs to the separate trailing plus, never an extra dot.
  static func dotCount(_ count: Int) -> Int { max(0, count) }
}

@MainActor
class RadiusNativeFooterButton: RadiusNativeSidebarActionButton {
  // The system button cell nudges the symbol by half a point and reapplies
  // baseline offsets when pressed. Share the section controls' centered paint.
  override class var cellClass: AnyClass? {
    get { RadiusNativeCenteredSidebarImageCell.self }
    set { }
  }
  override var alignmentRectInsets: NSEdgeInsets { NSEdgeInsets() }

  override init(frame: NSRect) {
    super.init(frame: frame)
    title = ""
    imagePosition = .imageOnly
    imageScaling = .scaleProportionallyDown
    setButtonType(.momentaryPushIn)
    layer?.cornerRadius = RadiusNativeNavigationChromeGeometry.controlCornerRadius
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func configure(svg: String, id: String, label: String) {
    image = NSImage(data: Data(svg.utf8))
    image?.size = NSSize(width: 18, height: 18)
    image?.isTemplate = true
    (cell as? RadiusNativeCenteredSidebarImageCell)?.drawsTemplateMask = true
    setAccessibilityIdentifier(id)
    setAccessibilityLabel(label)
    RadiusNativeTooltip.install(on: self, title: label, above: true)
  }
}

@MainActor
final class RadiusNativeAddSpaceButton: RadiusNativeFooterButton {
  private static let artwork = """
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M7 6V5a2 2 0 0 1 2-2h9.5a2 2 0 0 1 2 2v6"/>
      <path d="M12.5 20.5H5a2.5 2.5 0 0 1-2.5-2.5v-7A2.5 2.5 0 0 1 5 8.5h10a2.5 2.5 0 0 1 2.5 2.5v2"/>
      <path d="M18 15v7m-3.5-3.5h7"/>
    </svg>
    """

  override init(frame: NSRect) {
    super.init(frame: frame)
    configure(svg: Self.artwork, id: "radius.native-shell.add-space", label: "New Space")
    setAccessibilityHelp("Open a temporary Space. Nothing is saved until you choose Create Space.")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func update(dark: Bool, creatingSpace: Bool, accent: NSColor, enabled: Bool) {
    isEnabled = enabled
    super.update(dark: dark, surface: .toolbar)
    contentTintColor = !enabled ? .disabledControlTextColor
      : creatingSpace ? accent : (dark ? NSColor.white : NSColor.black).withAlphaComponent(0.55)
    setAccessibilityValue(creatingSpace ? "Creating a Space" : nil)
  }
}

@MainActor
final class RadiusNativeCommandPaletteButton: RadiusNativeFooterButton {
  override init(frame: NSRect) {
    super.init(frame: frame)
    configure(svg: ##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 8.5H6a2.5 2.5 0 1 1 2.5-2.5v12a2.5 2.5 0 1 1-2.5-2.5h12a2.5 2.5 0 1 1-2.5 2.5V6A2.5 2.5 0 1 1 18 8.5Z"/></svg>"##,
      id: "radius.native-shell.command-palette", label: "Command Palette")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
}

@MainActor
final class RadiusNativeRemoteHostButton: RadiusNativeFooterButton {
  private static let artwork = """
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M5.25 7V6a2.5 2.5 0 0 1 2.5-2.5H19A2.5 2.5 0 0 1 21.5 6v8.5A2.5 2.5 0 0 1 19 17H7.75a2.5 2.5 0 0 1-2.5-2.5V14"/>
      <path d="M2 10.5h10m-3.25-3.25L12 10.5l-3.25 3.25M13.5 17v3.5m-3.5 0h7"/>
    </svg>
    """

  override init(frame: NSRect) {
    super.init(frame: frame)
    configure(svg: Self.artwork, id: "radius.native-shell.connect-remote-host", label: "Connect Remote Host")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
}

@MainActor
final class RadiusNativeSpaceButton: NSButton, RadiusNativeSidebarPointerTarget {
  private static let monochromeEmoji = NSCache<NSString, NSImage>()
  private static let emojiImageContext = CIContext(options: [.useSoftwareRenderer: false])

  private static func grayscaleEmoji(_ icon: String) -> NSImage? {
    if let cached = monochromeEmoji.object(forKey: icon as NSString) { return cached }
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 48, pixelsHigh: 48,
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
    NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = context
    context.cgContext.scaleBy(x: 2, y: 2)
    let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 15)]
    let size = (icon as NSString).size(withAttributes: attrs)
    (icon as NSString).draw(at: CGPoint(x: (24-size.width)/2, y: (24-size.height)/2), withAttributes: attrs)
    NSGraphicsContext.restoreGraphicsState()
    guard let cg = bitmap.cgImage else { return nil }
    let gray = CIImage(cgImage: cg).applyingFilter("CIColorControls", parameters: [kCIInputSaturationKey: 0])
    guard let output = emojiImageContext.createCGImage(gray, from: gray.extent) else { return nil }
    let image = NSImage(cgImage: output, size: NSSize(width: 24, height: 24))
    monochromeEmoji.countLimit = 128; monochromeEmoji.setObject(image, forKey: icon as NSString)
    return image
  }

  var onIconReveal: ((RadiusNativeSpaceButton, Bool) -> Void)?
  var compactIcon = false { didSet { if oldValue != compactIcon { refreshDot(); needsDisplay = true } } }
  var revealsCompactIcon: Bool { compactIcon && (hovered || keyboardFocused) && space?.icon?.isEmpty == false }
  var hasIcon: Bool { space?.icon?.isEmpty == false }
  var onDragStart: ((NSPoint) -> Bool)?
  var onDragMove: ((NSPoint) -> Void)?
  var onDragEnd: ((Bool) -> Void)?
  private var pressOrigin: NSPoint?
  private var reordering = false
  var onStep: ((Int) -> Void)?
  var onManage: (() -> Void)?
  let dot = CALayer()
  var backgroundColor: (() -> NSColor)?
  private var lastBackgroundColor: NSColor?
  private var tracking: NSTrackingArea?
  private var hovered = false { didSet { RadiusNativeSidebarPointer.record(self, hovered: hovered) } }
  private var pressed = false
  private var keyboardFocused = false
  private var dark = false
  private var pending = false
  private var highContrast = false
  private var selectionWeight: CGFloat?
  private var restingDotDiameter = RadiusNativeSpacesLayout.dotDiameter
  private(set) var space: RadiusNativeSpace?

  override init(frame: NSRect) {
    super.init(frame: frame)
    title = ""
    wantsLayer = true
    isBordered = false
    focusRingType = .none
    setButtonType(.momentaryChange)
    (cell as? NSButtonCell)?.highlightsBy = []
    (cell as? NSButtonCell)?.showsStateBy = []
    setAccessibilityRole(.radioButton)
    layer?.addSublayer(dot)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { isEnabled }
  override var isEnabled: Bool { didSet { refreshDot() } }
  override var mouseDownCanMoveWindow: Bool { false }
  var interactionBackgroundColor: NSColor {
    guard isEnabled && (hovered || pressed || keyboardFocused) else { return .clear }
    return (dark ? NSColor.white : NSColor.black)
      .withAlphaComponent(dark ? (pressed ? 0.12 : 0.08) : (pressed ? 0.10 : 0.06))
  }

  private func drawInteractionBackground(in bounds: NSRect) {
    let side = max(0, min(24, bounds.width - 2, bounds.height - 2))
    let plate = CGRect(x: bounds.midX - side / 2, y: bounds.midY - side / 2, width: side, height: side)
    interactionBackgroundColor.setFill()
    NSBezierPath(roundedRect: plate, xRadius: 6, yRadius: 6).fill()
  }

  override func draw(_ dirtyRect: NSRect) {
    if compactIcon || !hasIcon { drawInteractionBackground(in: bounds) }
    else { drawIcon(in: bounds) }
  }

  func drawIcon(in bounds: NSRect) {
    guard let icon = space?.icon, !icon.isEmpty else { return }
    drawInteractionBackground(in: bounds)
    let weight = presentedSelectionWeight
    let showPending = showsPendingFeedback
    if weight > 0 || keyboardFocused || showPending {
      let side = min(24, bounds.width-2)
      let plate = CGRect(x: bounds.midX-side/2, y: bounds.midY-12, width: side, height: 24)
      NSColor.radiusHex(space?.color ?? "", fallback: .controlAccentColor)
        .withAlphaComponent(showPending ? 0.08 : 0.08 + weight*0.12 + (pressed ? 0.06 : 0)).setFill()
      NSBezierPath(roundedRect: plate, xRadius: 6, yRadius: 6).fill()
      // Pending switches use the plate fill; only keyboard focus needs an outline.
      if keyboardFocused {
        NSColor.controlAccentColor.withAlphaComponent(0.65).setStroke()
        let outline = NSBezierPath(roundedRect: plate.insetBy(dx: 0.5, dy: 0.5), xRadius: 6, yRadius: 6)
        outline.lineWidth = 1; outline.stroke()
      }
    }
    let rect = CGRect(x: bounds.midX-9, y: bounds.midY-9, width: 18, height: 18)
    if icon.hasPrefix("symbol:") {
      // Pale custom themes still need a readable glyph; the plate carries the
      // unmodified theme color while the symbol blends toward the current ink.
      let accent = NSColor.radiusHex(space?.color ?? "", fallback: .secondaryLabelColor)
      let ink = space?.active == true
        ? accent.blended(withFraction: 0.55, of: dark ? .white : .black) ?? accent
        : (dark ? NSColor.white : NSColor.black)
      let image = NSImage(systemSymbolName: String(icon.dropFirst(7)), accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(paletteColors: [ink]))
      image?.isTemplate = false
      image?.draw(in: rect, from: .zero, operation: .sourceOver,
        fraction: space?.active == true ? 1 : 0.45, respectFlipped: true, hints: nil)
    } else if space?.active != true, let image = Self.grayscaleEmoji(icon) {
      image.draw(in: CGRect(x: bounds.midX-12, y: bounds.midY-12, width: 24, height: 24),
        from: .zero, operation: .sourceOver, fraction: 0.55, respectFlipped: true, hints: nil)
    } else {
      let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 15)]
      let size = (icon as NSString).size(withAttributes: attrs)
      (icon as NSString).draw(at: CGPoint(x: bounds.midX-size.width/2, y: bounds.midY-size.height/2), withAttributes: attrs)
    }
  }

  func configure(_ space: RadiusNativeSpace, dark: Bool, pending: Bool = false, increasedContrast: Bool? = nil) {
    let contrast = increasedContrast ?? NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    guard self.space != space || self.dark != dark || self.pending != pending || highContrast != contrast else {
      // The theme/gradient may change without changing any Space metadata.
      refreshBackgroundColor()
      return
    }
    self.space = space; needsDisplay = true; self.dark = dark; self.pending = pending; highContrast = contrast
    RadiusNativeTooltip.install(on: self, title: space.name, shortcut: space.shortcut, above: true)
    setAccessibilityLabel(space.name)
    setAccessibilityHelp(pending ? "Opening this Space. Your current Space stays available until it is ready."
      : "Use Left and Right to switch Spaces. Use the plus button to create a Space.")
    setAccessibilityValue(space.active ? 1 : 0)
    setAccessibilityIdentifier("radius.native-shell.space.\(space.id)")
    refreshDot()
    needsLayout = true
  }

  /// Presentation only: the pager owns this value until it settles. Keep
  /// selection, accessibility and button hit targets tied to committed state.
  func setSelectionWeight(_ weight: CGFloat?) {
    guard selectionWeight != weight else { return }
    selectionWeight = weight
    refreshDot(animated: false)
    layoutDot()
  }

  // A swipe owns the selection appearance through settlement. A late command
  // acknowledgement must not put an already-selected tile back into loading.
  private var showsPendingFeedback: Bool {
    pending && selectionWeight == nil && space?.active != true
  }

  private var presentedSelectionWeight: CGFloat { selectionWeight ?? (space?.active == true ? 1 : 0) }

  func setRestingDotDiameter(_ diameter: CGFloat) {
    guard restingDotDiameter != diameter else { return }
    restingDotDiameter = diameter
    needsLayout = true
  }

  func refreshBackgroundColor(animated: Bool = true) {
    guard resolvedBackgroundColor != lastBackgroundColor else { return }
    refreshDot(animated: animated)
  }

  private var resolvedBackgroundColor: NSColor {
    backgroundColor?() ?? RadiusNativeSpaceLook.groundColor(dark: dark)
  }

  private func refreshDot(animated: Bool = true) {
    guard let space else { return }
    dot.isHidden = hasIcon && !compactIcon
    needsDisplay = true
    onIconReveal?(self, revealsCompactIcon)
    let previous = dot.presentation()?.backgroundColor ?? dot.backgroundColor
    let highContrast = self.highContrast
    let active = isEnabled && (hovered || pressed || keyboardFocused)
    let neutral = NSColor(calibratedWhite: dark ? (highContrast ? 0.88 : 0.68) : (highContrast ? 0.25 : 0.48), alpha: 1)
    let accent = NSColor.radiusHex(space.color, fallback: .controlAccentColor)
    let weight = presentedSelectionWeight
    let base = weight == 0 ? neutral : weight == 1 ? accent
      : neutral.blended(withFraction: weight, of: accent) ?? accent
    let proposed = active ? base.blended(withFraction: pressed ? 0.28 : 0.18, of: .black) ?? base : base
    let chrome = resolvedBackgroundColor
    lastBackgroundColor = chrome
    let plate = interactionBackgroundColor
    let background = RadiusNativeSpaceDotColor.mix(chrome, plate, fraction: plate.alphaComponent)
    let color = RadiusNativeSpaceDotColor.resolve(proposed, on: background, increasedContrast: highContrast)
    let next = color.withAlphaComponent(isEnabled ? 1 : 0.4).cgColor
    let changed = dot.backgroundColor != next
    // Pending feedback must not replace the finger-driven fill at release.
    let showPending = showsPendingFeedback
    CATransaction.begin(); CATransaction.setDisableActions(true)
    dot.backgroundColor = showPending ? NSColor.clear.cgColor : next
    dot.borderWidth = showPending ? 1.5 : 0
    dot.borderColor = showPending
      ? RadiusNativeSpaceDotColor.resolve(accent, on: background, increasedContrast: highContrast).cgColor : accent.cgColor
    CATransaction.commit()
    if !animated || showPending || selectionWeight != nil || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { dot.removeAnimation(forKey: "fill") }
    else if changed {
      dot.removeAnimation(forKey: "fill")
      guard let previous, window != nil else { return }
      let animation = CABasicAnimation(keyPath: "backgroundColor")
      animation.fromValue = previous; animation.toValue = next
      animation.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
      animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
      dot.add(animation, forKey: "fill")
    }
  }
  override func layout() {
    super.layout()
    layoutDot()
  }

  private func layoutDot() {
    let diameter = restingDotDiameter + presentedSelectionWeight
      * (RadiusNativeSpacesLayout.selectedDotDiameter - restingDotDiameter)
    let scale = window?.backingScaleFactor ?? 2
    let centerX = (bounds.midX * scale).rounded() / scale
    let centerY = (bounds.midY * scale).rounded() / scale
    CATransaction.begin(); CATransaction.setDisableActions(true)
    dot.frame = CGRect(x: centerX - diameter / 2, y: centerY - diameter / 2, width: diameter, height: diameter)
    dot.cornerRadius = diameter / 2
    CATransaction.commit()
  }

  func reconcileSidebarPointerHover(at point: NSPoint?) {
    let next = RadiusNativeSidebarPointer.contains(point, in: self)
    guard next != hovered else { return }
    hovered = next
    refreshDot()
  }
  override func updateTrackingAreas() {
    if let tracking { removeTrackingArea(tracking) }
    let next = NSTrackingArea(rect: RadiusNativeSidebarPointer.hoverRect(for: self), options: [.mouseEnteredAndExited, .activeAlways], owner: self, userInfo: nil)
    addTrackingArea(next); tracking = next
    super.updateTrackingAreas()
    hovered = RadiusNativeSidebarPointer.contains(window?.mouseLocationOutsideOfEventStream, in: self)
    refreshDot()
  }
  override func mouseEntered(with event: NSEvent) { hovered = !RadiusNativeSidebarPointer.hoverRect(for: self).isEmpty; refreshDot() }
  override func mouseExited(with event: NSEvent) { hovered = false; refreshDot() }
  override func highlight(_ flag: Bool) { super.highlight(flag); pressed = flag; refreshDot() }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    hovered = false; pressed = false; keyboardFocused = false
    refreshDot(animated: false)
    super.viewWillMove(toWindow: newWindow)
  }
  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted { keyboardFocused = true; refreshDot() }
    return accepted
  }
  override func resignFirstResponder() -> Bool {
    let accepted = super.resignFirstResponder()
    if accepted { keyboardFocused = false; refreshDot() }
    return accepted
  }
  override func mouseDown(with event: NSEvent) {
    guard isEnabled else { return }
    if event.modifierFlags.contains(.control) { _ = accessibilityPerformShowMenu(); return }
    pressOrigin = event.locationInWindow
    reordering = false
    highlight(true)
  }
  override func mouseDragged(with event: NSEvent) {
    guard let origin = pressOrigin else { return }
    if !reordering && hypot(event.locationInWindow.x-origin.x, event.locationInWindow.y-origin.y) >= 4 {
      reordering = onDragStart?(origin) == true
    }
    if reordering { onDragMove?(event.locationInWindow) }
  }
  override func mouseUp(with event: NSEvent) {
    guard pressOrigin != nil else { return }
    pressOrigin = nil
    highlight(false)
    if reordering {
      reordering = false
      onDragMove?(event.locationInWindow)
      onDragEnd?(false)
    } else if bounds.contains(convert(event.locationInWindow, from: nil)) {
      _ = sendAction(action, to: target)
    }
  }
  func cancelReorderTracking() {
    pressOrigin = nil; reordering = false; highlight(false)
  }
  override func rightMouseDown(with event: NSEvent) { _ = accessibilityPerformShowMenu() }
  override func isAccessibilitySelected() -> Bool { space?.active == true }
  override func accessibilityPerformShowMenu() -> Bool {
    guard isEnabled, let onManage else { return false }
    onManage(); return true
  }
  override func keyDown(with event: NSEvent) {
    if reordering {
      if event.keyCode == 53 { cancelReorderTracking(); onDragEnd?(true) }
      return
    }
    if event.keyCode == 123 { onStep?(-1) }
    else if event.keyCode == 124 { onStep?(1) }
    else if event.keyCode == 125 { _ = accessibilityPerformShowMenu() }
    else if RadiusNativeTabKeyboardInteraction.activates(keyCode: event.keyCode, charactersIgnoringModifiers: event.charactersIgnoringModifiers) { performClick(nil) }
    else { super.keyDown(with: event) }
  }
}

@MainActor
final class RadiusNativeSpacesView: NSView {
  var backgroundColorAtPoint: ((CGPoint) -> NSColor)?
  private final class Strip: NSView { override var isFlipped: Bool { true } }
  // This single overlay paints over the compact strip without changing hit
  // targets. Pointer events still reach the dot underneath, including neighbors.
  private final class IconReveal: NSView {
    weak var source: RadiusNativeSpaceButton?
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func draw(_ dirtyRect: NSRect) {
      NSColor.windowBackgroundColor.setFill()
      NSBezierPath(roundedRect: bounds.insetBy(dx: 0, dy: 4), xRadius: 7, yRadius: 7).fill()
      source?.drawIcon(in: bounds)
    }
  }
  private final class Scroller: NSScrollView {
    var onScroll: (() -> Void)?
    override func scrollWheel(with event: NSEvent) {
      guard let documentView, documentView.bounds.width > contentSize.width else { super.scrollWheel(with: event); return }
      let delta = abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) ? event.scrollingDeltaX : event.scrollingDeltaY
      let maximum = max(0, documentView.bounds.width - contentSize.width)
      contentView.scroll(to: CGPoint(x: min(maximum, max(0, contentView.bounds.minX - delta)), y: 0))
      reflectScrolledClipView(contentView)
      onScroll?()
    }
  }
  var onReorder: (([String]) -> Void)?
  private struct ReorderDrag {
    let id: String
    let original: [String]
    var order: [String]
    let width: CGFloat
    let startX: CGFloat
    let availableWidth: CGFloat
    let grabOffset: CGFloat
    var pointer: NSPoint
  }
  private var reorderDrag: ReorderDrag?
  private var pendingOrder: [String]?
  private var pendingOriginalOrder: [String]?
  private weak var reorderPreviousResponder: NSResponder?
  private var reorderScrollTimer: Timer?
  private var lastScrollTime: TimeInterval = 0
  var onContextMenu: ((String, NSView) -> Void)?
  var onSelect: ((String) -> Void)?
  var onManage: (() -> Void)?
  private var spaces: [RadiusNativeSpace] = []
  private var buttons: [String: RadiusNativeSpaceButton] = [:]
  private var selectionPresentation: [String: CGFloat]?
  private var dark = false
  private var configured = false
  private var lastContrast = false
  var pendingSpaceID: String? { didSet { if oldValue != pendingSpaceID { needsLayout = true } } }
  private let scroll = Scroller()
  private let strip = Strip()
  private let iconReveal = IconReveal()
  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }
  var menuAnchorView: NSView {
    guard let active = spaces.first(where: \.active).flatMap({ buttons[$0.id] }), !active.visibleRect.isEmpty else { return self }
    return active
  }

  override init(frame: NSRect) {
    super.init(frame: frame)
    scroll.drawsBackground = false
    scroll.borderType = .noBorder
    scroll.hasHorizontalScroller = false
    scroll.hasVerticalScroller = false
    scroll.horizontalScrollElasticity = .none
    scroll.verticalScrollElasticity = .none
    scroll.documentView = strip
    addSubview(scroll)
    iconReveal.isHidden = true
    iconReveal.setAccessibilityElement(false)
    addSubview(iconReveal)
    scroll.onScroll = { [weak self] in
      guard let self else { return }
      self.iconReveal.isHidden = true
      self.iconReveal.source = nil
      for button in self.buttons.values {
        button.reconcileSidebarPointerHover(at: self.window?.mouseLocationOutsideOfEventStream)
        button.refreshBackgroundColor(animated: false)
      }
    }
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func setSelectionPresentation(_ weights: [String: CGFloat]?) {
    guard selectionPresentation != weights else {
      for button in buttons.values { button.refreshBackgroundColor(animated: false) }
      return
    }
    selectionPresentation = weights
    // Only the changing dot layers repaint; the strip never relayouts or
    // scrolls on a gesture sample, including in retained hidden footers.
    for (id, button) in buttons { button.setSelectionWeight(weights.map { $0[id] ?? 0 }) }
  }

  func update(spaces: [RadiusNativeSpace], dark: Bool, increasedContrast: Bool? = nil) {
    let normalized = RadiusNativeSpace.normalized(spaces)
    let contrast = increasedContrast ?? NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    guard !configured || self.spaces != normalized || self.dark != dark || lastContrast != contrast else {
      for button in buttons.values { button.refreshBackgroundColor() }
      return
    }
    lastContrast = contrast
    configured = true
    let ids = normalized.map(\.id)
    if let drag = reorderDrag, ids != drag.original { finishReorder(cancelled: true) }
    if let pendingOrder, ids == pendingOrder || ids != pendingOriginalOrder {
      self.pendingOrder = nil; pendingOriginalOrder = nil
    }
    self.spaces = normalized; self.dark = dark
    isHidden = self.spaces.isEmpty
    setAccessibilityElement(true)
    setAccessibilityRole(.radioGroup)
    setAccessibilityLabel("Spaces")
    setAccessibilityIdentifier("radius.native-shell.spaces")
    needsLayout = true
  }
  override func layout() {
    super.layout()
    if let drag = reorderDrag {
      if bounds.width != drag.availableWidth { finishReorder(cancelled: true) }
      else {
        for space in spaces {
          buttons[space.id]?.configure(space, dark: dark, pending: pendingSpaceID == space.id, increasedContrast: lastContrast)
        }
        updateReorder(at: drag.pointer, animated: false)
        return
      }
    }
    let byID = Dictionary(uniqueKeysWithValues: spaces.map { ($0.id, $0) })
    let visible = pendingOrder?.compactMap { byID[$0] } ?? spaces
    let ids = Set(visible.map(\.id))
    for (id, button) in buttons where !ids.contains(id) { button.removeFromSuperview(); buttons.removeValue(forKey: id) }
    let density = RadiusNativeSpacesLayout.density(count: visible.count, availableWidth: bounds.width)
    let width = CGFloat(visible.count) * density.targetWidth
    if scroll.frame != bounds { scroll.frame = bounds }
    let stripFrame = CGRect(x: 0, y: 0, width: max(bounds.width, width), height: bounds.height)
    if strip.frame != stripFrame { strip.frame = stripFrame }
    let startX = max(0, (bounds.width - width) / 2)
    // Preserve a manual scroll position across state acknowledgements; only a
    // genuine resize/deletion can clamp it. Selection does not re-center it.
    let origin = CGPoint(x: min(scroll.contentView.bounds.minX, max(0, width - bounds.width)), y: 0)
    if scroll.contentView.bounds.origin != origin { scroll.contentView.scroll(to: origin) }
    for (offset, space) in visible.enumerated() {
      let button = buttons[space.id] ?? RadiusNativeSpaceButton(frame: .zero)
      button.backgroundColor = { [weak self, weak button] in
        guard let self, let button else { return .windowBackgroundColor }
        let center = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: self)
        return self.backgroundColorAtPoint?(center) ?? RadiusNativeSpaceLook.groundColor(dark: self.dark)
      }
      if button.superview == nil { buttons[space.id] = button; strip.addSubview(button) }
      // Shared boundaries avoid overlapping fractional-width hit targets.
      let minX = startX + CGFloat(offset) * density.targetWidth
      let maxX = startX + CGFloat(offset + 1) * density.targetWidth
      let frame = CGRect(x: minX, y: 0, width: maxX - minX, height: bounds.height)
      if button.frame != frame { button.frame = frame }
      button.onIconReveal = { [weak self] button, reveal in self?.revealIcon(for: button, reveal: reveal) }
      button.compactIcon = density.targetWidth < RadiusNativeSpacesLayout.minimumIconTargetWidth
      button.setRestingDotDiameter(density.dotDiameter)
      button.setSelectionWeight(selectionPresentation.map { $0[space.id] ?? 0 })
      button.configure(space, dark: dark, pending: pendingSpaceID == space.id, increasedContrast: lastContrast)
      button.target = self; button.action = #selector(selectSpace(_:))
      button.onDragStart = { [weak self] point in self?.beginReorder(spaceId: space.id, at: point) ?? false }
      button.onDragMove = { [weak self] point in self?.updateReorder(at: point) }
      button.onDragEnd = { [weak self] cancelled in self?.finishReorder(cancelled: cancelled) }
      button.onManage = { [weak self, weak button] in
        guard let button else { return }
        self?.onContextMenu?(space.id, button)
      }
      button.onStep = { [weak self] delta in
        guard let self, !self.spaces.isEmpty else { return }
        let index = self.spaces.firstIndex(where: { $0.id == space.id }) ?? 0
        self.onSelect?(self.spaces[(index + delta + self.spaces.count) % self.spaces.count].id)
      }
    }
    if let source = iconReveal.source {
      revealIcon(for: source, reveal: source.superview != nil && source.revealsCompactIcon)
    }
    setAccessibilityChildren(visible.compactMap { buttons[$0.id] })
  }
  private func revealIcon(for button: RadiusNativeSpaceButton, reveal: Bool) {
    guard reorderDrag == nil, reveal, !button.visibleRect.isEmpty else {
      if iconReveal.source === button { iconReveal.isHidden = true; iconReveal.source = nil }
      return
    }
    let rect = convert(button.bounds, from: button)
    let width = min(bounds.width, RadiusNativeSpacesLayout.targetWidth)
    iconReveal.frame = CGRect(x: min(max(0, rect.midX - width / 2), max(0, bounds.width - width)),
      y: 0, width: width, height: bounds.height)
    iconReveal.source = button
    iconReveal.isHidden = false
    iconReveal.needsDisplay = true
  }
  // Pointer tracking is immediate. Only displaced neighbors use the shared
  // interaction animation; the dragged button never changes width or scale.
  @discardableResult
  func beginReorder(spaceId: String, at point: NSPoint) -> Bool {
    guard onReorder != nil, reorderDrag == nil, pendingOrder == nil, spaces.count > 1,
      let button = buttons[spaceId], button.frame.width > 0 else { return false }
    let ids = spaces.map(\.id)
    let startX = buttons.values.map { $0.frame.minX }.min() ?? 0
    reorderDrag = ReorderDrag(id: spaceId, original: ids, order: ids,
      width: button.frame.width, startX: startX, availableWidth: bounds.width,
      grabOffset: strip.convert(point, from: nil).x-button.frame.minX, pointer: point)
    iconReveal.isHidden = true; iconReveal.source = nil
    RadiusNativeTooltip.suspend(on: button, true)
    strip.addSubview(button, positioned: .above, relativeTo: nil)
    reorderPreviousResponder = window?.firstResponder
    window?.makeFirstResponder(button)
    lastScrollTime = ProcessInfo.processInfo.systemUptime
    let timer = Timer(timeInterval: 1.0/60.0, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.scrollDuringReorder() }
    }
    reorderScrollTimer = timer; RunLoop.main.add(timer, forMode: .common)
    return true
  }

  func updateReorder(at point: NSPoint, animated: Bool = true) {
    guard var drag = reorderDrag, let dragged = buttons[drag.id] else { return }
    drag.pointer = point
    let x = strip.convert(point, from: nil).x-drag.grabOffset
    let center = x+drag.width/2
    let destination = min(drag.order.count-1, max(0, Int(floor((center-drag.startX)/drag.width))))
    let oldOrder = drag.order
    drag.order.removeAll { $0 == drag.id }; drag.order.insert(drag.id, at: destination)
    reorderDrag = drag
    // Do not retarget neighbor animations for every pixel of pointer movement.
    if drag.order != oldOrder || !animated {
      let shouldAnimate = animated && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
      NSAnimationContext.runAnimationGroup { context in
        context.duration = shouldAnimate ? RadiusNativeMotionConfiguration.interactionDurationMilliseconds/1_000 : 0
        for (index, id) in drag.order.enumerated() where id != drag.id {
          guard let button = buttons[id] else { continue }
          let frame = CGRect(x: drag.startX+CGFloat(index)*drag.width, y: 0, width: drag.width, height: bounds.height)
          if shouldAnimate { button.animator().frame = frame } else { button.frame = frame }
        }
      }
    }
    dragged.frame = CGRect(x: min(max(drag.startX, x), drag.startX+CGFloat(drag.order.count-1)*drag.width),
      y: 0, width: drag.width, height: bounds.height)
  }

  private func scrollDuringReorder() {
    guard let drag = reorderDrag else { return }
    let now = ProcessInfo.processInfo.systemUptime
    let elapsed = min(0.05, now-lastScrollTime); lastScrollTime = now
    let point = convert(drag.pointer, from: nil)
    guard point.y >= -24 && point.y <= bounds.height+24 else { return }
    let edge = min(24, bounds.width/4)
    let speed: CGFloat = point.x < edge ? -min(1, (edge-point.x)/edge)
      : point.x > bounds.width-edge ? min(1, (point.x-bounds.width+edge)/edge) : 0
    let maxX = max(0, strip.bounds.width-scroll.contentSize.width)
    let next = min(maxX, max(0, scroll.contentView.bounds.minX+speed*220*elapsed))
    guard next != scroll.contentView.bounds.minX else { return }
    scroll.contentView.scroll(to: CGPoint(x: next, y: 0)); scroll.reflectScrolledClipView(scroll.contentView)
    updateReorder(at: drag.pointer)
  }

  func finishReorder(cancelled: Bool) {
    guard let drag = reorderDrag else { return }
    reorderDrag = nil
    reorderScrollTimer?.invalidate(); reorderScrollTimer = nil
    let button = buttons[drag.id]
    let releasedFrame = button?.frame
    button?.cancelReorderTracking()
    if let button { RadiusNativeTooltip.suspend(on: button, false) }
    if window?.firstResponder === button { window?.makeFirstResponder(reorderPreviousResponder) }
    reorderPreviousResponder = nil
    let point = convert(drag.pointer, from: nil)
    let commit = !cancelled && bounds.insetBy(dx: -32, dy: -32).contains(point) && drag.order != drag.original
    if commit { pendingOrder = drag.order; pendingOriginalOrder = drag.original }
    needsLayout = true; layoutSubtreeIfNeeded()
    if let button, let releasedFrame, releasedFrame.width == button.frame.width,
      !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      let destination = button.frame
      button.frame = releasedFrame
      NSAnimationContext.runAnimationGroup { context in
        context.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds/1_000
        button.animator().frame = destination
      }
    }
    if commit { onReorder?(drag.order) }
  }

  func completeReorder(accepted: Bool) {
    if accepted, let pendingOrder {
      let byID = Dictionary(uniqueKeysWithValues: spaces.map { ($0.id, $0) })
      spaces = pendingOrder.compactMap { byID[$0] }
    }
    pendingOrder = nil; pendingOriginalOrder = nil
    needsLayout = true
  }

  @objc private func cancelReorderForWindow() { finishReorder(cancelled: true) }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    finishReorder(cancelled: true)
    NotificationCenter.default.removeObserver(self, name: NSWindow.didResignKeyNotification, object: window)
    super.viewWillMove(toWindow: newWindow)
    if let newWindow {
      NotificationCenter.default.addObserver(self, selector: #selector(cancelReorderForWindow), name: NSWindow.didResignKeyNotification, object: newWindow)
    }
  }

  @objc private func selectSpace(_ button: RadiusNativeSpaceButton) {
    guard let space = button.space else { return }
    onSelect?(space.id)
  }
  override func mouseDown(with event: NSEvent) {}
  override func rightMouseDown(with event: NSEvent) { onManage?() }
}
