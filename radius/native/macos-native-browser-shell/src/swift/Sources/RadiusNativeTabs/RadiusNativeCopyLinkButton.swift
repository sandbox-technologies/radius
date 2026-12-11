import AppKit
import QuartzCore

/// Copy confirmation lives in the existing button, without moving its hit target
/// or taking focus away from the page.
final class RadiusNativeCopyLinkButton: RadiusNativeSidebarActionButton {
  // This is readable confirmation dwell, not an animation or input delay.
  static let confirmationDuration: TimeInterval = 1.2
  // Core Animation stores CATransition under this key, regardless of forKey.
  private static let transitionKey = kCATransition
  private static let drawKey = "radius.copy-link.draw"
  private let checkmarkLayer = CAShapeLayer()
  private var resetWorkItem: DispatchWorkItem?
  private var tabId: Int?
  private var url = ""
  private var reducedMotion = false
  private var configuredDark: Bool?
  private(set) var showsCopyConfirmation = false

  var writeLink: (String) -> Bool = { url in
    NSPasteboard.general.clearContents()
    return NSPasteboard.general.setString(url, forType: .string)
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    image = NSImage(systemSymbolName: "link", accessibilityDescription: "Copy Link")
    imagePosition = .imageOnly
    imageScaling = .scaleProportionallyDown
    setAccessibilityLabel("Copy Link")
    setAccessibilityIdentifier("radius.sidebar.copy-link")
    RadiusNativeTooltip.install(on: self, title: "Copy Link", shortcut: "⌘⇧C")
    checkmarkLayer.name = "radius.copy-link.checkmark"
    checkmarkLayer.fillColor = nil
    checkmarkLayer.lineWidth = 1.5
    checkmarkLayer.lineCap = .round
    checkmarkLayer.lineJoin = .round
    checkmarkLayer.isHidden = true
    layer?.addSublayer(checkmarkLayer)
    update(dark: false)
    isEnabled = false
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  deinit { resetWorkItem?.cancel() }
  override var isFlipped: Bool { true }

  override func update(dark: Bool, surface: Surface = .plain) {
    guard configuredDark != dark else { return }
    configuredDark = dark
    super.update(dark: dark, surface: .urlBar)
    // Give the AppKit symbol and the custom stroke the same explicit tint.
    contentTintColor = NSColor(cgColor: RadiusNativeURLBarTheme(dark: dark).muted.chromeCGColor)
    updateCheckmark()
  }

  override func layout() {
    super.layout()
    updateCheckmark()
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    updateCheckmark()
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow == nil { resetCopyFeedback() }
    super.viewWillMove(toWindow: newWindow)
  }

  private func updateCheckmark() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    checkmarkLayer.frame = bounds
    checkmarkLayer.contentsScale = window?.backingScaleFactor ?? 2
    let path = CGMutablePath()
    let origin = CGPoint(x: bounds.midX - 8, y: bounds.midY - 8)
    path.move(to: CGPoint(x: origin.x + 3, y: origin.y + 8))
    // Button layers use flipped coordinates: the elbow is below the endpoints.
    path.addLine(to: CGPoint(x: origin.x + 7, y: origin.y + 12))
    path.addLine(to: CGPoint(x: origin.x + 13, y: origin.y + 4))
    checkmarkLayer.path = path
    effectiveAppearance.performAsCurrentDrawingAppearance {
      checkmarkLayer.strokeColor = (contentTintColor ?? .secondaryLabelColor).cgColor
    }
    CATransaction.commit()
  }

  func updateLink(tabId: Int?, url: String, reducedMotion: Bool) {
    self.reducedMotion = reducedMotion
    if self.tabId != tabId || self.url != url { resetCopyFeedback() }
    self.tabId = tabId
    self.url = url
    isEnabled = tabId != nil && !url.isEmpty
    if reducedMotion || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      layer?.removeAnimation(forKey: Self.transitionKey)
      checkmarkLayer.removeAnimation(forKey: Self.drawKey)
    }
  }

  @discardableResult
  func copyLink() -> Bool {
    guard isEnabled, !url.isEmpty else { return false }
    guard writeLink(url) else {
      resetCopyFeedback()
      return false
    }
    resetWorkItem?.cancel()
    presentConfirmation(true, animated: true)
    NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
      .announcement: "Link copied",
      .priority: NSAccessibilityPriorityLevel.medium.rawValue,
    ])
    let reset = DispatchWorkItem { [weak self] in self?.resetCopyFeedback(animated: true) }
    resetWorkItem = reset
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.confirmationDuration, execute: reset)
    return true
  }

  func resetCopyFeedback(animated: Bool = false) {
    resetWorkItem?.cancel()
    resetWorkItem = nil
    presentConfirmation(false, animated: animated)
    if !animated { layer?.removeAnimation(forKey: Self.transitionKey) }
  }

  private func presentConfirmation(_ copied: Bool, animated: Bool) {
    guard showsCopyConfirmation != copied || copied else { return }
    showsCopyConfirmation = copied
    layer?.removeAnimation(forKey: Self.transitionKey)
    checkmarkLayer.removeAnimation(forKey: Self.drawKey)
    image = copied ? nil : NSImage(systemSymbolName: "link", accessibilityDescription: "Copy Link")
    updateCheckmark()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    checkmarkLayer.isHidden = !copied
    checkmarkLayer.strokeEnd = 1
    CATransaction.commit()
    RadiusNativeTooltip.install(on: self, title: copied ? "Copied" : "Copy Link", shortcut: "⌘⇧C")
    setAccessibilityValue(copied ? "Copied" : nil)
    if animated, !reducedMotion, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, window != nil {
      if copied {
        let draw = CABasicAnimation(keyPath: "strokeEnd")
        draw.fromValue = 0
        draw.toValue = 1
        draw.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
        draw.timingFunction = CAMediaTimingFunction(name: .easeOut)
        checkmarkLayer.add(draw, forKey: Self.drawKey)
        return
      }
      let transition = CATransition()
      transition.type = .fade
      transition.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
      transition.timingFunction = CAMediaTimingFunction(name: .easeOut)
      layer?.add(transition, forKey: Self.transitionKey)
    }
  }
}
