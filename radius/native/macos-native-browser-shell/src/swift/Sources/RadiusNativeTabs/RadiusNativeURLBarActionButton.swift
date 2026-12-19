import AppKit
import QuartzCore

/// Real native button behavior, with exact build-time translated Radius assets.
/// A containing URL surface supplies target identity and shared interaction state.
final class RadiusNativeURLBarActionButton: NSButton {
  let kind: RadiusNativeURLBarActionKind
  var floatingMaterial = false { didSet { needsLayout = true; refreshPaint(animated: false) } }
  private let glyphLayer = CAShapeLayer()
  private let badgeLayer = CALayer()
  private let badgeGlyphLayer = CAShapeLayer()
  private var area: NSTrackingArea?
  private var hovered = false
  private var theme = RadiusNativeURLBarTheme()
  private var paint: RadiusNativeURLBarActionPaint?
  private var bookmarked = false
  private var menuOpen = false
  private var sharedMenuOpen = false
  private var pageActionsOpen = false
  private let glyphPath: CGPath
  private var popupSiteIcon: Bool { kind == .site && theme.pagePopup }
  private let badgePath = RadiusNativeTabChromeGlyph.privateHatGlasses.path()
  private var appName: String?
  private var permissionKind: String?
  private var permissionHost: String?
  private var identity: String?
  private var requiresIdentity = false
  private var fence = RadiusNativeControlActivationFence()
  weak var urlSurface: RadiusNativeURLBarSurfaceView?

  init(kind: RadiusNativeURLBarActionKind) {
    self.kind = kind
    glyphPath = kind.glyph.path()
    super.init(frame: .zero)
    title = ""; isBordered = false; setButtonType(.momentaryChange)
    wantsLayer = true; focusRingType = .exterior
    glyphLayer.lineCap = .round; glyphLayer.lineJoin = .round
    layer?.addSublayer(glyphLayer)
    layer?.addSublayer(badgeLayer); badgeLayer.addSublayer(badgeGlyphLayer)
    badgeGlyphLayer.lineCap = .round; badgeGlyphLayer.lineJoin = .round
    badgeLayer.cornerRadius = 5.5; badgeLayer.borderWidth = 1
    badgeLayer.shadowColor = NSColor.black.cgColor; badgeLayer.shadowOpacity = 0.18
    badgeLayer.shadowOffset = CGSize(width: 0, height: 1); badgeLayer.shadowRadius = 1
    if kind == .bookmark { keyEquivalent = "d"; keyEquivalentModifierMask = [.command] }
    setAccessibilityRole(.button)
    refreshPaint(animated: false)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }

  func bind(identity: String, theme: RadiusNativeURLBarTheme, surface: RadiusNativeURLBarSurfaceView, shortcutsEnabled: Bool) {
    requiresIdentity = true; self.identity = identity
    let wasPopupSiteIcon = popupSiteIcon
    self.theme = theme; urlSurface = surface
    if wasPopupSiteIcon != popupSiteIcon { needsLayout = true }
    if kind == .bookmark { keyEquivalent = shortcutsEnabled ? "d" : "" }
    refreshPaint(animated: false)
  }

  func setDark(_ dark: Bool) {
    guard theme.dark != dark else { return }
    theme.dark = dark
    refreshPaint(animated: false)
  }

  func setMenuOpen(_ open: Bool) {
    guard sharedMenuOpen != open else { return }
    sharedMenuOpen = open; refreshPaint(animated: false)
  }

  func setPageActionsOpen(_ open: Bool) {
    guard pageActionsOpen != open else { return }
    pageActionsOpen = open; refreshPaint(animated: false)
  }

  func update(dark: Bool, enabled: Bool, bookmarked: Bool = false, menuOpen: Bool = false,
              privateBrowsing: Bool? = nil, appName: String? = nil,
              permissionKind: String? = nil, permissionHost: String? = nil) {
    theme.dark = dark
    if let privateBrowsing { theme.privateBrowsing = privateBrowsing }
    self.bookmarked = bookmarked; self.menuOpen = menuOpen
    self.appName = appName; self.permissionKind = permissionKind; self.permissionHost = permissionHost
    isEnabled = enabled
    refreshPaint(animated: false)
  }

  override func layout() {
    super.layout()
    if floatingMaterial { layer?.cornerRadius = min(bounds.width, bounds.height) / 2 }
    let frame = kind.glyphFrame(in: bounds), side = frame.width
    var transform = CGAffineTransform(translationX: frame.minX, y: frame.minY)
      .scaledBy(x: side/kind.glyph.viewBox, y: side/kind.glyph.viewBox)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    glyphLayer.frame = bounds; glyphLayer.contentsScale = window?.backingScaleFactor ?? 2
    if popupSiteIcon {
      // Lucide Info, used by the legacy page-popup site control (24pt viewbox).
      let path = CGMutablePath()
      path.addEllipse(in: CGRect(x: 2, y: 2, width: 20, height: 20))
      path.move(to: CGPoint(x: 12, y: 16)); path.addLine(to: CGPoint(x: 12, y: 12))
      path.move(to: CGPoint(x: 12, y: 8)); path.addLine(to: CGPoint(x: 12.01, y: 8))
      var infoTransform = CGAffineTransform(translationX: frame.minX, y: frame.minY).scaledBy(x: side/24, y: side/24)
      glyphLayer.path = path.copy(using: &infoTransform)
    } else { glyphLayer.path = glyphPath.copy(using: &transform) }
    glyphLayer.lineWidth = popupSiteIcon ? 2.1*side/24 : kind.strokeWidth(bookmarked: bookmarked)*side/kind.glyph.viewBox
    badgeLayer.frame = CGRect(x: bounds.maxX-12, y: bounds.maxY-12, width: 11, height: 11)
    badgeLayer.shadowPath = CGPath(ellipseIn: CGRect(x: 0, y: 0, width: 11, height: 11), transform: nil)
    badgeGlyphLayer.frame = badgeLayer.bounds; badgeGlyphLayer.contentsScale = glyphLayer.contentsScale
    var badgeTransform = CGAffineTransform(translationX: 1, y: 1).scaledBy(x: 9.0/24, y: 9.0/24)
    badgeGlyphLayer.path = badgePath.copy(using: &badgeTransform)
    badgeGlyphLayer.lineWidth = 2.1*9/24
    CATransaction.commit()
  }

  override func updateTrackingAreas() {
    if let area { removeTrackingArea(area) }
    let next = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect, .enabledDuringMouseDrag], owner: self, userInfo: nil)
    addTrackingArea(next); area = next; super.updateTrackingAreas(); refreshPointer()
  }
  override func mouseEntered(with event: NSEvent) { hovered = true; refreshPaint(animated: true) }
  override func mouseExited(with event: NSEvent) { hovered = false; refreshPaint(animated: true) }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    hovered = false; refreshPaint(animated: false)
    super.viewWillMove(toWindow: newWindow)
  }
  override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); refreshPointer(); needsLayout = true }
  override func mouseDown(with event: NSEvent) {
    fence.begin(identity: identity)
    defer { fence.finish(); refreshPointer() }
    super.mouseDown(with: event)
  }
  override func sendAction(_ action: Selector?, to target: Any?) -> Bool {
    if requiresIdentity {
      guard let identity, window != nil, urlSurface?.allowsAction(kind, identity: identity) == true,
        fence.permits(currentIdentity: identity, requestedIdentity: identity) else { return false }
    }
    return super.sendAction(action, to: target)
  }
  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted { scheduleFocusRefresh() }; return accepted
  }
  override func resignFirstResponder() -> Bool {
    let accepted = super.resignFirstResponder()
    if accepted { scheduleFocusRefresh() }; return accepted
  }
  private func scheduleFocusRefresh() {
    DispatchQueue.main.async { [weak self] in self?.urlSurface?.refreshInteraction(animated: false) }
  }
  func refreshPointer() {
    hovered = !isHidden && window?.isKeyWindow == true &&
      (window.map { visibleRect.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false)
    refreshPaint(animated: false)
  }
  private func refreshPaint(animated: Bool) {
    let menuOpen = menuOpen || sharedMenuOpen || pageActionsOpen
    let next = RadiusNativeURLBarActionPaint.resolve(kind: kind, theme: theme, enabled: isEnabled,
      hovered: hovered, menuOpen: menuOpen, bookmarked: bookmarked)
    let label: String
    switch kind {
    case .split: label = "Split with tab"
    case .bookmark: label = !isEnabled && !menuOpen ? "Cannot bookmark this page" : bookmarked ? "Edit bookmark" : "Bookmark this page"
    case .install:
      let name = appName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      label = name.isEmpty ? "Install app" : "Install \(name)"
    case .site:
      let base = permissionKind.flatMap { kind in permissionHost.map { "\(kind) permission requested for \($0)" } } ?? "Site settings"
      label = theme.privateBrowsing ? "\(base) (private browsing)" : base
    }
    if kind == .site {
      RadiusNativeTooltip.install(on: self, title: label, shortcut: "⌘E")
    } else { toolTip = label }
    setAccessibilityLabel(label)
    if kind == .bookmark { setAccessibilityValue(bookmarked ? "Bookmarked" : "Not bookmarked") }
    else if kind == .site || kind == .split { setAccessibilityValue(menuOpen ? "Menu open" : "Menu closed") }
    guard let layer else { return }
    let previous = paint; paint = next
    let background = layer.presentation()?.backgroundColor ?? layer.backgroundColor
    CATransaction.begin(); CATransaction.setDisableActions(true)
    layer.cornerRadius = floatingMaterial ? min(bounds.width, bounds.height) / 2 : 6
    layer.backgroundColor = next.background.chromeCGColor
    glyphLayer.fillColor = next.filled && !popupSiteIcon ? next.foreground.chromeCGColor : nil
    glyphLayer.strokeColor = kind == .site && !popupSiteIcon ? nil : next.foreground.chromeCGColor
    glyphLayer.lineWidth = popupSiteIcon ? 2.1*kind.glyphFrame(in: bounds).width/24 : next.strokeWidth*kind.glyphFrame(in: bounds).width/kind.glyph.viewBox
    badgeLayer.isHidden = kind != .site || !theme.privateBrowsing
    badgeLayer.backgroundColor = theme.badgeBackground.chromeCGColor
    badgeLayer.borderColor = theme.chrome.chromeCGColor
    badgeGlyphLayer.fillColor = nil; badgeGlyphLayer.strokeColor = theme.badgeForeground.chromeCGColor
    alphaValue = next.opacity
    CATransaction.commit()
    // Production explicitly excludes foreground color from its transitions.
    guard next != previous else { return }
    layer.removeAnimation(forKey: "radius.urlbar.action.background")
    if animated && window != nil && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      let animation = CABasicAnimation(keyPath: "backgroundColor")
      animation.fromValue = background; animation.toValue = next.background.chromeCGColor
      animation.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
      animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0, 0.2, 1)
      layer.add(animation, forKey: "radius.urlbar.action.background")
    }
  }
}
