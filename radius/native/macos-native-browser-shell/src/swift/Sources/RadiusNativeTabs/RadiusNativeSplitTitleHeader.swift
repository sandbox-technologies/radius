import AppKit
import QuartzCore

@MainActor
protocol RadiusNativeSiteControlAppearance: AnyObject {
  func setDark(_ dark: Bool)
  func makeDragCopy() -> NSView & RadiusNativeSiteControlAppearance
}

/// Compact chrome only: committed split membership and focus remain engine-owned.
struct RadiusNativeSplitTitleHeaderGeometry: Equatable {
  // One compact toolbar rhythm, measured from the pane rather than an
  // address field's already-padded frame.
  static let titleOuterInset: CGFloat = 4
  static let actionOuterInset: CGFloat = 8
  static let titleHorizontalPadding: CGFloat = 8
  static let titleCornerRadius: CGFloat = 6
  static let controlHeight: CGFloat = 28
  static let iconSize: CGFloat = 16
  static let iconTitleGap: CGFloat = 6
  static var titleFont: NSFont { .systemFont(ofSize: 13, weight: .medium) }
  static func frame(in pane: CGRect) -> CGRect {
    let border = RadiusNativeSplitPaneChromeGeometry.cellBorderWidth
    let height = RadiusNativeSplitPaneChromeGeometry.addressBarHeight
      + 2 * RadiusNativeSplitPaneChromeGeometry.toolbarVerticalInset
    return CGRect(x: pane.minX, y: pane.minY + border,
      width: max(0, pane.width), height: min(height, max(0, pane.height - 2 * border)))
  }
  let favicon: CGRect
  let title: CGRect
  let search: CGRect
  let site: CGRect
  let inspectorToggle: CGRect
  let sideways: CGRect
  let down: CGRect
  let close: CGRect

  static func layout(in bounds: CGRect, showsInspectorToggle: Bool = false, showsSite: Bool = false, paneMidX: CGFloat? = nil) -> Self {
    let inset = min(actionOuterInset, max(0, bounds.width / 2))
    let availableWidth = max(0, bounds.width - inset * 2)
    let center = paneMidX ?? bounds.midX
    let preferredSearchWidth = RadiusNativeOmniboxPanelLayout.preferredSearchWidth
    let fullCount: CGFloat = 3 + (showsInspectorToggle ? 1 : 0)
    let fullActionsStart = bounds.maxX - inset - fullCount * controlHeight - (fullCount - 1) * 4
    let combinesSplits = showsSite && center + preferredSearchWidth / 2 + 8 > fullActionsStart
    let count = fullCount - (combinesSplits ? 1 : 0)
    let size = min(controlHeight, max(0, bounds.height), availableWidth / count)
    let gap = min(4, max(0, (availableWidth - size * count) / (count - 1)))
    let y = bounds.midY - size / 2
    let close = CGRect(x: bounds.maxX - inset - size, y: y, width: size, height: size)
    let beforeClose = close.offsetBy(dx: -size - gap, dy: 0)
    let down = combinesSplits ? .zero : beforeClose
    let sideways = combinesSplits ? beforeClose : beforeClose.offsetBy(dx: -size - gap, dy: 0)
    let inspectorToggle = showsInspectorToggle ? sideways.offsetBy(dx: -size - gap, dy: 0) : .zero
    let next = showsInspectorToggle ? inspectorToggle : sideways
    let firstActionX = next.minX
    let contentX = min(firstActionX, bounds.minX + titleOuterInset + titleHorizontalPadding)
    let contentRight = max(contentX, firstActionX - 8 - titleHorizontalPadding)
    let available = max(0, contentRight - contentX)
    let iconSize = min(Self.iconSize, available, max(0, bounds.height))
    let favicon = CGRect(x: contentX, y: bounds.midY - iconSize / 2,
      width: iconSize, height: iconSize)
    let titleX = min(contentRight, favicon.maxX + iconTitleGap)
    let searchLeft = titleX + titleHorizontalPadding
    let searchRight = firstActionX - 8
    let centeredWidth = 2 * min(center - searchLeft, searchRight - center)
    let width = min(preferredSearchWidth, max(2 * controlHeight, centeredWidth), max(0, searchRight - searchLeft))
    let fieldHeight = min(size, RadiusNativeOmniboxPanelLayout.headerFieldHeight)
    let search = showsSite && width >= 2 * controlHeight
      ? CGRect(x: max(searchLeft, min(center - width / 2, searchRight - width)),
        y: bounds.midY - fieldHeight / 2, width: width, height: fieldHeight) : .zero
    let site: CGRect
    if !showsSite { site = .zero }
    else if search.isEmpty { site = next.offsetBy(dx: -size - gap, dy: 0) }
    else { site = CGRect(x: search.maxX - fieldHeight, y: search.minY, width: fieldHeight, height: fieldHeight) }
    let titleEnd = search.isEmpty ? contentRight : search.minX - titleHorizontalPadding
    return .init(favicon: favicon,
      // Full row height avoids independent half-point frame rounding by the
      // text field. Its cap-height renderer supplies the optical centering.
      title: CGRect(x: titleX, y: bounds.minY,
        width: max(0, titleEnd - titleX), height: max(0, bounds.height)),
      search: search, site: site, inspectorToggle: inspectorToggle, sideways: sideways, down: down, close: close)
  }
}

/// One accessible button owns the whole field, including its decorative contents.
final class RadiusNativeHeaderSearchButton: RadiusNativeSidebarActionButton {
  private let lens = NSImageView()
  private let prompt = NSTextField(labelWithString: "")

  override init(frame: NSRect) {
    super.init(frame: frame)
    title = ""
    setButtonType(.momentaryChange)
    focusRingType = .exterior
    layer?.cornerRadius = 8
    lens.image = NSImage(systemSymbolName: "magnifyingglass", accessibilityDescription: nil)
    lens.imageScaling = .scaleProportionallyDown
    prompt.font = .systemFont(ofSize: 13)
    prompt.alignment = .center
    prompt.lineBreakMode = .byTruncatingTail
    prompt.maximumNumberOfLines = 1
    for view in [lens, prompt] {
      view.setAccessibilityElement(false)
      addSubview(view)
    }
    setAccessibilityChildren([])
    setAccessibilityLabel("Search the web")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  var siteName: String { prompt.stringValue }

  func setSiteName(_ name: String) {
    guard prompt.stringValue != name else { return }
    prompt.stringValue = name
    setAccessibilityValue(name)
    needsLayout = true
  }

  func apply(dark: Bool, foreground: NSColor) {
    update(dark: dark, surface: .headerSearch)
    lens.contentTintColor = foreground.withAlphaComponent(0.65)
    prompt.textColor = foreground.withAlphaComponent(0.78)
  }

  override func layout() {
    super.layout()
    let compact = bounds.width < 96
    let size = RadiusNativeOmniboxRowMetrics.iconSize
    lens.frame = CGRect(x: RadiusNativeOmniboxRowMetrics.headerIconX, y: (bounds.height - size) / 2,
      width: size, height: size)
    prompt.isHidden = compact
    let textHeight = ceil(prompt.intrinsicContentSize.height)
    let inset = RadiusNativeOmniboxRowMetrics.headerTextX
    prompt.frame = CGRect(x: inset, y: (bounds.height - textHeight) / 2,
      width: max(0, bounds.width - 2 * inset), height: textHeight)
  }

  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
}

final class RadiusNativeSplitTitleHeader: NSView {
  enum Action: CaseIterable { case sideways, down, close }
  let favicon = RadiusNativeTabFaviconView()
  private var hasFavicon = false
  let titleLabel = RadiusNativeSplitTitleLabel(labelWithString: "")
  let moveIcon = NSImageView()
  let titleHoverBackground = CALayer()
  let searchButton = RadiusNativeHeaderSearchButton(frame: .zero)
  var onSearch: (() -> Void)?
  let siteControl: NSView
  let inspectorToggleButton = RadiusNativeSidebarActionButton(frame: .zero)
  private var showsInspectorToggle = false
  var onInspectorToggle: (() -> Void)?
  let sidewaysButton = RadiusNativeSidebarActionButton(frame: .zero)
  let downButton = RadiusNativeSidebarActionButton(frame: .zero)
  let closeButton = RadiusNativeSidebarActionButton(frame: .zero)
  let activityView = RadiusNativeChatActivityView()
  var onAction: ((Action) -> Void)?
  var onFocus: (() -> Void)?
  var onOpenSplitMenu: (() -> Void)?
  var onPaneDragPress: ((NSEvent) -> Bool)? {
    didSet {
      guard (oldValue != nil) != (onPaneDragPress != nil) else { return }
      if onPaneDragPress == nil { setTitleHovered(false, animated: false) }
      needsLayout = true
      updateTrackingAreas()
      window?.invalidateCursorRects(for: self)
      setAccessibilityHelp(onPaneDragPress == nil ? nil : "Drag the pane handle to rearrange this pane.")
    }
  }
  var onBackgroundMouseDown: RadiusNativeSidebarWindowDrag.Handler?
  private var faviconData: String?
  private var faviconInitialized = false
  private var paneFavicon: RadiusNativePaneFavicon?
  private var titleTracking: NSTrackingArea?
  private var handleTracking: NSTrackingArea?
  private var handleHovered = false
  private(set) var titleHovered = false
  private var titleTextWidth: CGFloat = 0
  private(set) var pageAppearance: RadiusNativePaneHeaderAppearance?
  private(set) var fallbackDark = false
  private struct Presentation: Equatable {
    let tabID: Int?
    let title: String
    let url: String
    let favicon: String?
    let loading: Bool
    let streaming: Bool
    let cellID: String
    let dark: Bool
    let splitEnabled: Bool
    let closeEnabled: Bool
    let showsInspectorToggle: Bool
  }
  private var lastPresentation: Presentation?
  var leadingInset: CGFloat = 0 {
    didSet { if leadingInset != oldValue { needsLayout = true } }
  }
  private var contentGeometry: RadiusNativeSplitTitleHeaderGeometry {
    let content = bounds.divided(atDistance: min(bounds.width, leadingInset), from: .minXEdge).remainder
    return RadiusNativeSplitTitleHeaderGeometry.layout(in: content, showsInspectorToggle: showsInspectorToggle, showsSite: !siteControl.isHidden, paneMidX: bounds.midX)
  }

  var titleDragRect: CGRect {
    let geometry = contentGeometry
    guard !geometry.favicon.isEmpty else { return .zero }
    let title = CGRect(x: geometry.title.minX, y: geometry.title.minY,
      width: min(geometry.title.width, titleTextWidth), height: geometry.title.height)
    let content = siteControl.isHidden ? geometry.favicon.union(title) : geometry.favicon
    let height = min(bounds.height, RadiusNativeSplitTitleHeaderGeometry.controlHeight)
    let padding = RadiusNativeSplitTitleHeaderGeometry.titleHorizontalPadding
    return CGRect(x: content.minX - padding, y: bounds.midY - height / 2,
      width: content.width + 2 * padding, height: height).intersection(bounds)
  }

  override convenience init(frame frameRect: NSRect) {
    self.init(frame: frameRect, siteControl: NSView(frame: .zero))
  }
  init(frame frameRect: NSRect, siteControl: NSView) {
    self.siteControl = siteControl
    super.init(frame: frameRect)
    wantsLayer = true
    // Paint only: no extra view that could intercept title or button input.
    titleHoverBackground.opacity = 0
    layer?.insertSublayer(titleHoverBackground, at: 0)
    titleLabel.font = RadiusNativeSplitTitleHeaderGeometry.titleFont
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.maximumNumberOfLines = 1
    titleLabel.isSelectable = false
    favicon.imageScaling = .scaleProportionallyUpOrDown
    favicon.wantsLayer = true
    favicon.setAccessibilityElement(false)
    moveIcon.wantsLayer = true
    moveIcon.image = Self.moveImage
    moveIcon.imageScaling = .scaleNone
    moveIcon.setAccessibilityElement(false)
    moveIcon.setAccessibilityIdentifier("radius.pane-move-icon")
    moveIcon.layer?.opacity = 0
    searchButton.target = self
    searchButton.action = #selector(openSearch)
    searchButton.isHidden = true
    addSubview(searchButton)
    siteControl.isHidden = true
    for view in [favicon, moveIcon, titleLabel, inspectorToggleButton, sidewaysButton, downButton, closeButton, activityView] { addSubview(view) }
    for (button, name, image) in [
      (inspectorToggleButton, "Chat details", Self.inspectorToggleImage),
      (sidewaysButton, "Split Right", Self.sidewaysImage),
      (downButton, "Split Below", Self.downImage),
      (closeButton, "Close Split", Self.closeImage),
    ] {
      button.title = ""; button.image = image; button.imagePosition = .imageOnly
      button.imageScaling = .scaleNone; button.setButtonType(.momentaryChange)
      button.focusRingType = .exterior; button.target = self; button.action = #selector(activate(_:))
      button.toolTip = name; button.setAccessibilityLabel(name)
    }
    inspectorToggleButton.isHidden = true
    closeButton.onHoverChanged = { [weak self] _ in self?.updateCloseActivity() }
    closeButton.onFocusChanged = { [weak self] _ in self?.updateCloseActivity() }
    setAccessibilityRole(.group)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }

  @discardableResult
  func openSplitMenu() -> Bool {
    guard !isHiddenOrHasHiddenAncestor, window != nil, sidewaysButton.isEnabled,
      let onOpenSplitMenu else { return false }
    onOpenSplitMenu()
    return true
  }

  override func rightMouseDown(with event: NSEvent) {
    if !openSplitMenu() { super.rightMouseDown(with: event) }
  }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func shouldDelayWindowOrdering(for event: NSEvent) -> Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    return hit === titleLabel || hit === favicon || hit === moveIcon ? self : hit
  }
  override func mouseDown(with event: NSEvent) {
    guard window != nil, !isHiddenOrHasHiddenAncestor else { return }
    let point = convert(event.locationInWindow, from: nil)
    if titleDragRect.contains(point), let onPaneDragPress {
      if !onPaneDragPress(event) { onFocus?() }
      return
    }
    onFocus?()
    // Use the original press, not a later drag event. The shared native gate
    // rechecks the full hit tree so controls and covering overlays stay excluded.
    // AppKit owns motion and may consume mouseUp; retain no local gesture state.
    _ = onBackgroundMouseDown?(self, event)
  }

  func update(tab: RadiusNativeTab?, cellId: String, dark: Bool, splitEnabled: Bool, closeEnabled: Bool,
              showsInspectorToggle: Bool = false) {
    // Chromium can publish the internal navigation URL before the chat title.
    // Keep the previous label only for the same chat tab and destination.
    let rawTitle = tab?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let displayTitle: String
    if tab?.hasTemporaryChatTitle == true {
      if let previous = lastPresentation, previous.tabID == tab?.tabId, previous.url == tab?.url {
        displayTitle = previous.title
      } else {
        displayTitle = "New Chat"
      }
    } else {
      displayTitle = rawTitle.isEmpty ? "Untitled" : rawTitle
    }
    let next = Presentation(tabID: tab?.tabId, title: displayTitle, url: tab?.url ?? "", favicon: tab?.favicons.first,
      loading: tab?.loading == true, streaming: tab?.faviconStatus == .streaming,
      cellID: cellId, dark: dark, splitEnabled: splitEnabled, closeEnabled: closeEnabled,
      showsInspectorToggle: showsInspectorToggle)
    // Geometry changes still invalidate NSView.layout; page colors and hover
    // have their own setters. Model/geometry echoes must not repaint every
    // control, rewrite accessibility, or restart header layout when unchanged.
    guard lastPresentation != next || sidewaysButton.isEnabled != splitEnabled ||
      downButton.isEnabled != splitEnabled || closeButton.isEnabled != closeEnabled else { return }
    lastPresentation = next
    if tab?.showsSiteSettings == true {
      searchButton.setSiteName(URL(string: next.url)?.host ?? next.title)
    }
    self.showsInspectorToggle = showsInspectorToggle
    inspectorToggleButton.isHidden = !showsInspectorToggle
    inspectorToggleButton.setAccessibilityIdentifier("radius.split-header.chat-details.\(cellId)")
    inspectorToggleButton.update(dark: pageAppearance?.dark ?? dark, surface: .toolbar)
    fallbackDark = dark
    let dark = pageAppearance?.dark ?? dark
    appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    titleHoverBackground.backgroundColor = NSColor(white: dark ? 1 : 0, alpha: dark ? 0.12 : 0.08).cgColor
    CATransaction.commit()
    if titleLabel.stringValue != displayTitle || titleTextWidth == 0 {
      titleLabel.stringValue = displayTitle
      titleTextWidth = ceil((displayTitle as NSString).size(withAttributes: [
        .font: titleLabel.font ?? RadiusNativeSplitTitleHeaderGeometry.titleFont
      ]).width)
      updateTrackingAreas()
      window?.invalidateCursorRects(for: self)
    }
    titleLabel.textColor = dark ? NSColor(srgbRed: 0.82, green: 0.82, blue: 0.82, alpha: 1)
      : NSColor(srgbRed: 0.24, green: 0.24, blue: 0.24, alpha: 1)
    titleLabel.toolTip = titleLabel.stringValue
    moveIcon.contentTintColor = titleLabel.textColor
    setAccessibilityIdentifier("radius.split-header.\(cellId)")
    setAccessibilityLabel(titleLabel.stringValue)
    let data = tab?.favicons.first
    if !faviconInitialized || faviconData != data {
      faviconInitialized = true; faviconData = data
      let image = data.flatMap(Self.decodeFavicon)
      paneFavicon = image.map(RadiusNativePaneFavicon.init)
      hasFavicon = image != nil
      favicon.image = image ?? NSImage(systemSymbolName: "globe", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 16, weight: .regular))
    }
    favicon.setLoading(tab?.loading == true, hasFavicon: hasFavicon, dark: dark)
    let showsActivity = tab?.faviconStatus == .streaming
    activityView.setActivity(showsActivity ? .streaming : nil, dark: dark)
    for (action, button) in [(Action.sideways, sidewaysButton), (.down, downButton), (.close, closeButton)] {
      button.setAccessibilityIdentifier("radius.split-header.\(action).\(cellId)")
      button.isEnabled = action == .close ? closeEnabled : splitEnabled
      button.update(dark: dark, surface: .toolbar)
      button.contentTintColor = button.isEnabled ? titleLabel.textColor : .disabledControlTextColor
    }
    updateCloseActivity()
    needsLayout = true
    applyPageForeground()
  }

  func setPageAppearance(_ next: RadiusNativePaneHeaderAppearance?) {
    guard pageAppearance != next else { return }
    pageAppearance = next
    let dark = next?.dark ?? fallbackDark
    appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    titleHoverBackground.backgroundColor = NSColor(white: dark ? 1 : 0,
      alpha: dark ? 0.12 : 0.08).cgColor
    CATransaction.commit()
    for button in [inspectorToggleButton, sidewaysButton, downButton, closeButton] {
      button.update(dark: dark, surface: .toolbar)
    }
    activityView.setActivity(activityView.isStreaming ? .streaming : nil, dark: dark)
    applyPageForeground()
  }

  private func applyPageForeground() {
    let dark = pageAppearance?.dark ?? fallbackDark
    favicon.updateAppearance(dark: dark)
    let foreground = pageAppearance?.foreground ?? NSColor(white: dark ? 0.82 : 0.24, alpha: 1)
    searchButton.headerSearchPageColor = pageAppearance?.color
    (siteControl as? RadiusNativeSiteControlAppearance)?.setDark(siteControl.superview === self ? dark : fallbackDark)
    searchButton.apply(dark: dark, foreground: foreground)
    titleLabel.textColor = foreground
    moveIcon.contentTintColor = foreground
    if let paneFavicon {
      let image = paneFavicon.image(backgroundLuminance: pageAppearance?.luminance ?? (dark ? 0 : 1))
      if favicon.image !== image { favicon.image = image }
    }
    favicon.contentTintColor = favicon.image?.isTemplate == true ? foreground : nil
    for button in [inspectorToggleButton, sidewaysButton, downButton, closeButton] {
      button.contentTintColor = button.isEnabled ? foreground.withAlphaComponent(siteControl.isHidden ? 1 : 0.65) : foreground.withAlphaComponent(0.4)
    }
  }

  private func updateCloseActivity() {
    let revealsClose = closeButton.isPointerHovered || closeButton.isKeyboardFocused
    let showsActivity = activityView.isStreaming && !revealsClose
    activityView.isHidden = !showsActivity
    closeButton.image = showsActivity ? nil : Self.closeImage
  }

  override func layout() {
    super.layout()
    let geometry = contentGeometry
    favicon.frame = geometry.favicon; favicon.isHidden = geometry.favicon.isEmpty
    moveIcon.frame = geometry.favicon; moveIcon.isHidden = geometry.favicon.isEmpty
    titleLabel.frame = geometry.title; titleLabel.isHidden = !siteControl.isHidden || geometry.title.isEmpty
    searchButton.frame = geometry.search
    searchButton.isHidden = geometry.search.isEmpty
    if siteControl.superview === self { siteControl.frame = geometry.site }
    inspectorToggleButton.frame = geometry.inspectorToggle
    downButton.isHidden = geometry.down.isEmpty
    let splitLabel = downButton.isHidden ? "Split Pane" : "Split Right"
    sidewaysButton.toolTip = splitLabel
    sidewaysButton.setAccessibilityLabel(splitLabel)
    sidewaysButton.frame = geometry.sideways; downButton.frame = geometry.down; closeButton.frame = geometry.close
    activityView.frame = geometry.close
    CATransaction.begin(); CATransaction.setDisableActions(true)
    titleHoverBackground.frame = titleDragRect
    titleHoverBackground.cornerRadius = min(
      RadiusNativeSplitTitleHeaderGeometry.titleCornerRadius, titleDragRect.height / 2)
    CATransaction.commit()
  }
  /// Capture the real header once, in pane coordinates. Reusing AppKit's own
  /// layout/drawing preserves favicon, truncation, baseline and backing scale
  /// across the live-to-compositor handoff; never rasterize on pointer ticks.
  func dragImage(in rect: CGRect, scale: CGFloat, includingActions: Bool = false) -> CGImage? {
    guard Self.snapshotPixels(in: rect, scale: scale) != nil else { return nil }
    layoutSubtreeIfNeeded()
    // Resolve the hover crossfade to its intended appearance, not two
    // partially visible icons frozen halfway through an 80 ms transition.
    setTitleHovered(titleHovered, animated: false)
    displayIfNeeded()
    // The title travels with the retained page. Actions are projected separately
    // by makeDragActions(), so they remain anchored to the moving right edge.
    let capture = CGRect(x: rect.minX, y: rect.minY,
      width: includingActions ? rect.width : min(rect.width, max(1, titleDragRect.maxX - rect.minX)), height: rect.height)
    guard let pixels = Self.snapshotPixels(in: capture, scale: scale) else { return nil }
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: pixels.width, pixelsHigh: pixels.height,
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
    bitmap.size = capture.size
    // AppKit allocates its backing lazily on bitmapData access. A non-nil
    // representation alone is not proof that its backing dimensions are valid.
    guard bitmap.pixelsWide == pixels.width, bitmap.pixelsHigh == pixels.height,
      bitmap.bytesPerRow >= pixels.width * 4,
      bitmap.bytesPerRow <= 64 * 1024 * 1024 / pixels.height else { return nil }
    bitmap.bitmapData?.initialize(repeating: 0, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
    // Web headers have no leading title. Keep the compositor slot transparent
    // so the live drag handle and its hover background stay out of the preview.
    if includingActions || siteControl.isHidden { cacheDisplay(in: capture, to: bitmap) }
    return bitmap.cgImage
  }

  static func snapshotPixels(in rect: CGRect, scale: CGFloat) -> (width: Int, height: Int)? {
    guard rect.origin.x.isFinite, rect.origin.y.isFinite,
      rect.size.width.isFinite, rect.size.height.isFinite,
      rect.size.width > 0, rect.size.height > 0, scale.isFinite, scale > 0 else { return nil }
    let width = ceil(rect.width * scale), height = ceil(rect.height * scale)
    // These are small chrome snapshots, not page screenshots. Bound both
    // conversion and allocation (64 MiB RGBA), including underflow/overflow.
    guard width.isFinite, height.isFinite, width >= 1, height >= 1,
      width <= 16_384, height <= 16_384, width * height <= 16 * 1024 * 1024 else { return nil }
    return (Int(width), Int(height))
  }

  static func insertionImage(size: CGSize, scale: CGFloat,
    configure: (RadiusNativeSplitTitleHeader) -> Void) -> CGImage? {
    guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height >= 0,
      scale.isFinite, scale > 0 else { return nil }
    // A retained singleton has no header. Do not fabricate a one-point title
    // view and rasterize its controls while transitioning it into a split.
    if size.height == 0 { return emptyInsertionImage }
    let bounds = CGRect(origin: .zero, size: size)
    guard snapshotPixels(in: bounds, scale: scale) != nil else { return nil }
    let header = RadiusNativeSplitTitleHeader(frame: bounds)
    configure(header)
    return header.dragImage(in: bounds, scale: scale, includingActions: true)
  }

  private static let emptyInsertionImage = CGContext(data: nil, width: 1, height: 1,
    bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage()

  func makeDragActions() -> RadiusNativePaneDragActions {
    let buttons = (showsInspectorToggle ? [inspectorToggleButton] : []) + [sidewaysButton, downButton, closeButton]
    let actions = RadiusNativePaneDragActions(buttons: buttons, appearance: appearance, webPane: !siteControl.isHidden, source: siteControl)
    if let search = actions.search {
      let dark = pageAppearance?.dark ?? fallbackDark
      search.setSiteName(searchButton.siteName)
      search.headerSearchPageColor = searchButton.headerSearchPageColor
      search.apply(dark: dark, foreground: pageAppearance?.foreground ?? NSColor(white: dark ? 0.82 : 0.24, alpha: 1))
      actions.site?.setDark(dark)
    }
    return actions
  }

  override func resetCursorRects() {
    super.resetCursorRects()
    if onPaneDragPress != nil { addCursorRect(titleDragRect, cursor: .openHand) }
  }
  override func updateTrackingAreas() {
    if let titleTracking { removeTrackingArea(titleTracking) }
    titleTracking = nil
    if let handleTracking { removeTrackingArea(handleTracking) }
    handleTracking = nil
    let rect = (siteControl.isHidden ? titleDragRect : bounds).intersection(visibleRect)
    if onPaneDragPress != nil, !rect.isEmpty {
      let tracking = NSTrackingArea(rect: rect,
        options: [.mouseEnteredAndExited, .activeAlways, .enabledDuringMouseDrag], owner: self, userInfo: nil)
      addTrackingArea(tracking); titleTracking = tracking
      let handle = titleDragRect.intersection(rect)
      if !siteControl.isHidden, !handle.isEmpty {
        let area = NSTrackingArea(rect: handle, options: tracking.options, owner: self, userInfo: nil)
        addTrackingArea(area); handleTracking = area
      }
    }
    super.updateTrackingAreas()
    updateTitlePointer(window.map { convert($0.mouseLocationOutsideOfEventStream, from: nil) })
  }
  override func mouseEntered(with event: NSEvent) {
    updateTitlePointer(convert(event.locationInWindow, from: nil))
  }
  override func mouseExited(with event: NSEvent) {
    updateTitlePointer(event.trackingArea === titleTracking ? nil : convert(event.locationInWindow, from: nil))
  }
  func updateTitlePointer(_ point: CGPoint?, animated: Bool = true) {
    handleHovered = point.map { titleDragRect.contains($0) } ?? false
    setTitleHovered(point.map { (siteControl.isHidden ? titleDragRect : visibleRect).contains($0) } ?? false,
      animated: animated)
  }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil { setTitleHovered(false, animated: false) }
  }
  func setTitleHovered(_ hovered: Bool, animated: Bool = true) {
    titleHovered = hovered && onPaneDragPress != nil && !isHiddenOrHasHiddenAncestor
    if !titleHovered { handleHovered = false }
    let showsMove = titleHovered
    for (candidate, target) in [(favicon.layer, showsMove || !siteControl.isHidden ? Float(0) : 1),
                                (moveIcon.layer, showsMove ? Float(1) : 0),
                                (Optional(titleHoverBackground), titleHovered && (siteControl.isHidden || handleHovered) ? Float(1) : 0)] {
      guard let layer = candidate else { continue }
      let shouldAnimate = animated && window != nil && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
      if layer.opacity == target, shouldAnimate { continue }
      let previous = layer.presentation()?.opacity ?? layer.opacity
      layer.removeAnimation(forKey: "pane-title-hover")
      CATransaction.begin(); CATransaction.setDisableActions(true)
      layer.opacity = target
      CATransaction.commit()
      if shouldAnimate, previous != target {
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = previous; fade.toValue = target
        fade.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
        fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.add(fade, forKey: "pane-title-hover")
      }
    }
  }
  private(set) lazy var splitDirectionMenu: NSMenu = {
    let menu = NSMenu()
    for (name, action, image) in [("Split Right", #selector(splitRight), Self.sidewaysImage),
                                  ("Split Below", #selector(splitBelow), Self.downImage)] {
      let item = menu.addItem(withTitle: name, action: action, keyEquivalent: "")
      item.target = self
      item.image = image
    }
    return menu
  }()

  @objc private func splitRight() { _ = perform(.sideways) }
  @objc private func splitBelow() { _ = perform(.down) }
  @objc private func openSearch() { onSearch?() }
  @objc private func activate(_ sender: NSButton) {
    guard window != nil, !isHiddenOrHasHiddenAncestor, sender.isEnabled else { return }
    if sender === inspectorToggleButton { onInspectorToggle?() }
    else if sender === sidewaysButton && downButton.isHidden {
      let y = sender.isFlipped ? sender.bounds.maxY : sender.bounds.minY
      splitDirectionMenu.popUp(positioning: nil, at: .init(x: 0, y: y), in: sender)
    }
    else if sender === sidewaysButton { onAction?(.sideways) }
    else if sender === downButton { onAction?(.down) }
    else if sender === closeButton { onAction?(.close) }
  }
  @discardableResult func perform(_ action: Action) -> Bool {
    let button = action == .sideways ? sidewaysButton : action == .down ? downButton : closeButton
    guard window != nil, !isHiddenOrHasHiddenAncestor, button.isEnabled else { return false }
    onAction?(action)
    return true
  }

  private static func decodeFavicon(_ value: String) -> NSImage? {
    guard value.utf8.count <= 1_500_000, value.lowercased().hasPrefix("data:image/"),
      let comma = value.firstIndex(of: ",") else { return nil }
    let payload = String(value[value.index(after: comma)...])
    let data = value[..<comma].lowercased().contains(";base64")
      ? Data(base64Encoded: payload) : payload.removingPercentEncoding?.data(using: .utf8)
    return data.flatMap(NSImage.init(data:))
  }
  private static let inspectorToggleImage: NSImage = {
    let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { _ in
      let path = NSBezierPath()
      for centerY in [CGFloat(4.66), 11.34] {
        path.appendOval(in: CGRect(x: 1.89, y: centerY - 2, width: 4, height: 4))
        path.move(to: CGPoint(x: 8.66, y: centerY))
        path.line(to: CGPoint(x: 14, y: centerY))
      }
      path.lineWidth = 1.05
      path.lineCapStyle = .round
      NSColor.black.setStroke()
      path.stroke()
      return true
    }
    image.isTemplate = true
    return image
  }()
  private static let sidewaysImage = image(glyph: .addressSplit)
  private static let downImage = image(glyph: .addressSplit, rotate: true)
  private static let closeImage = image(glyph: .groupClose)
  // Short, separated arrowheads keep the four directions legible at 16pt.
  // Longer diagonals join at favicon scale and read as a diamond.
  private static let moveImage: NSImage = {
    let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { _ in
      let path = NSBezierPath()
      let strokes: [[CGPoint]] = [
        [.init(x: 8, y: 1.75), .init(x: 8, y: 14.25)],
        [.init(x: 1.75, y: 8), .init(x: 14.25, y: 8)],
        [.init(x: 6.25, y: 3.5), .init(x: 8, y: 1.75), .init(x: 9.75, y: 3.5)],
        [.init(x: 6.25, y: 12.5), .init(x: 8, y: 14.25), .init(x: 9.75, y: 12.5)],
        [.init(x: 3.5, y: 6.25), .init(x: 1.75, y: 8), .init(x: 3.5, y: 9.75)],
        [.init(x: 12.5, y: 6.25), .init(x: 14.25, y: 8), .init(x: 12.5, y: 9.75)]
      ]
      for points in strokes {
        path.move(to: points[0]); for point in points.dropFirst() { path.line(to: point) }
      }
      path.lineWidth = 1.25; path.lineCapStyle = .round; path.lineJoinStyle = .round
      NSColor.black.setStroke(); path.stroke(); return true
    }
    image.isTemplate = true
    return image
  }()
  private static func image(glyph: RadiusNativeTabChromeGlyph, rotate: Bool = false) -> NSImage {
    let path = glyph.path()
    let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { _ in
      guard let context = NSGraphicsContext.current?.cgContext else { return false }
      context.saveGState(); defer { context.restoreGState() }
      context.scaleBy(x: 16 / glyph.viewBox, y: 16 / glyph.viewBox)
      if rotate { context.translateBy(x: glyph.viewBox, y: 0); context.rotate(by: .pi / 2) }
      context.addPath(path); context.setStrokeColor(NSColor.black.cgColor)
      context.setLineWidth(1.75); context.setLineCap(.round); context.setLineJoin(.round); context.strokePath()
      return true
    }
    image.isTemplate = true
    return image
  }
}

/// Gesture-scoped, paint-only copies of the real controls. Reuse their artwork
/// and tint, but recompute the shared right-aligned grid as the pane resizes.
/// No hover, button targets, new views, or snapshots on pointer ticks.
final class RadiusNativePaneDragActions: NSView {
  let icons: [NSImageView]
  let webPane: Bool
  private let fieldHighlight = CALayer()
  let search: RadiusNativeHeaderSearchButton?
  let site: (NSView & RadiusNativeSiteControlAppearance)?
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  init(buttons: [RadiusNativeSidebarActionButton], appearance: NSAppearance?, webPane: Bool, source: NSView) {
    self.webPane = webPane
    search = webPane ? RadiusNativeHeaderSearchButton(frame: .zero) : nil
    site = webPane ? (source as? RadiusNativeSiteControlAppearance)?.makeDragCopy() : nil
    icons = buttons.map { button in
      let icon = NSImageView()
      icon.image = button.image
      icon.imageScaling = button.imageScaling
      icon.contentTintColor = button.contentTintColor
      icon.setAccessibilityElement(false)
      return icon
    }
    super.init(frame: .zero)
    self.appearance = appearance
    wantsLayer = true
    layer?.masksToBounds = true
    layer?.zPosition = 9999
    setAccessibilityHidden(true)
    if let search, let site {
      addSubview(search)
      addSubview(site)
      fieldHighlight.zPosition = 1
      fieldHighlight.cornerRadius = search.layer?.cornerRadius ?? 0
      layer?.addSublayer(fieldHighlight)
    }
    for (index, icon) in icons.enumerated() {
      icon.identifier = .init("radius.pane-drag-action.\(index)")
      addSubview(icon)
    }
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func present(pane: CGRect, in root: NSView, highlight: NSColor? = nil) {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    frame = RadiusNativeSplitTitleHeaderGeometry.frame(in: pane)
    isHidden = !frame.intersects(root.bounds)
    if superview !== root { root.addSubview(self, positioned: .above, relativeTo: nil) }
    let showsInspectorToggle = icons.count == 4
    let grid = RadiusNativeSplitTitleHeaderGeometry.layout(in: bounds, showsInspectorToggle: showsInspectorToggle, showsSite: webPane)
    fieldHighlight.frame = grid.search
    fieldHighlight.backgroundColor = highlight?.cgColor
    fieldHighlight.isHidden = search == nil || grid.search.isEmpty || highlight == nil
    search?.frame = grid.search
    search?.isHidden = grid.search.isEmpty
    site?.frame = grid.site
    site?.isHidden = grid.site.isEmpty
    let frames = (showsInspectorToggle ? [grid.inspectorToggle] : []) + [grid.sideways, grid.down, grid.close]
    for (icon, frame) in zip(icons, frames) {
      // A collapsed split action has a zero frame at the pane origin. AppKit
      // can still draw part of its template image outside that empty frame.
      icon.isHidden = frame.isEmpty
      icon.frame = frame
    }
    CATransaction.commit()
  }
}
