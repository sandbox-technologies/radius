import AppKit
import QuartzCore

/// Real NSButton interaction/AX/keyboard semantics with native path and hover
/// painting. Only this control's layers animate; no timer or renderer is used.
class RadiusNativeTabChromeButton: NSButton, RadiusNativeSidebarPointerTarget {
  private let glyphLayer = CAShapeLayer()
  private var tracking: NSTrackingArea?
  private var keyObservers: [NSObjectProtocol] = []
  private var hovered = false { didSet {
    RadiusNativeSidebarPointer.record(self, hovered: hovered)
    if hovered != oldValue { onHoverChanged?(hovered) }
  } }
  private var paint: RadiusNativeTabChromeControlPaint?
  var kind: RadiusNativeTabChromeControlKind = .closeTab
  var tabActive = false
  var dark = false
  var profileTint = RadiusNativeRGBA.clear
  var reducedMotion = false
  var appearanceTokens = RadiusNativeTabAppearance.radiusDefaults
  private var glyph = RadiusNativeTabChromeGlyph.sidebarClose
  private var iconSize: CGFloat = 14
  private var strokeWidth: CGFloat = 0
  private var rotation: Double = 0
  private var activationFence = RadiusNativeControlActivationFence()
  var interactionIdentity: String?
  var onFocusChanged: (() -> Void)?
  var onHoverChanged: ((Bool) -> Void)?
  var isPointerHovered: Bool { hovered }
  private(set) var isKeyboardFocused = false
  var onInput: ((NSEvent) -> Void)?

  init(glyph: RadiusNativeTabChromeGlyph = .sidebarClose, iconSize: CGFloat = 14,
       strokeWidth: CGFloat = 0, label: String = "Close Tab") {
    self.glyph = glyph; self.iconSize = iconSize; self.strokeWidth = strokeWidth
    super.init(frame:.zero)
    title = ""; isBordered = false; setButtonType(.momentaryChange)
    focusRingType = .exterior; wantsLayer = true
    setAccessibilityLabel(label)
    glyphLayer.lineCap = .round; glyphLayer.lineJoin = .round
    layer?.addSublayer(glyphLayer)
    updatePaint(animated:false)
  }
  required init?(coder:NSCoder) { fatalError("init(coder:) has not been implemented") }
  deinit { for observer in keyObservers { NotificationCenter.default.removeObserver(observer) } }
  override var isFlipped: Bool { true }
  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted {
      isKeyboardFocused = true
      onFocusChanged?()
    }
    return accepted
  }
  override func resignFirstResponder() -> Bool {
    let accepted = super.resignFirstResponder()
    if accepted {
      isKeyboardFocused = false
      onFocusChanged?()
    }
    return accepted
  }
  override func keyDown(with event: NSEvent) { onInput?(event); super.keyDown(with: event) }
  override var isEnabled: Bool { didSet { if isEnabled != oldValue { refreshPointer() } } }
  override var isHidden: Bool {
    didSet { if isHidden != oldValue { refreshPointer() } }
  }

  func configure(kind: RadiusNativeTabChromeControlKind, active: Bool, dark: Bool,
      profileTint: RadiusNativeRGBA, reducedMotion: Bool,
      appearance: RadiusNativeTabAppearance) {
    self.kind = kind; tabActive = active; self.dark = dark
    self.profileTint = profileTint; self.reducedMotion = reducedMotion
    appearanceTokens = appearance; updatePaint(animated:false)
  }

  func setGlyph(_ value: RadiusNativeTabChromeGlyph, size: CGFloat, stroke: CGFloat, label: String) {
    guard glyph != value || iconSize != size || strokeWidth != stroke else {
      setAccessibilityLabel(label); return
    }
    glyph = value; iconSize = size; strokeWidth = stroke
    // A filled/stroked glyph replacement can have identical colors. Do not
    // let the paint cache retain the previous glyph's fill/stroke mode.
    paint = nil
    setAccessibilityLabel(label); needsLayout = true; updatePaint(animated:false)
  }

  func setGlyphHidden(_ hidden: Bool) { glyphLayer.isHidden = hidden }

  /// Prevent an inside-release action from adopting a reused view's new group.
  func canActivate(identity: String) -> Bool {
    activationFence.permits(currentIdentity: interactionIdentity, requestedIdentity: identity)
  }

  func setGlyphRotation(_ value: Double, animated: Bool) {
    let previous = (glyphLayer.presentation()?.value(forKeyPath: "transform.rotation.z") as? NSNumber)?.doubleValue ?? rotation
    let changed = rotation != value
    rotation = value
    if !changed && animated && !reducedMotion { return }
    glyphLayer.removeAnimation(forKey: "radius.tab-chrome.rotation")
    CATransaction.begin(); CATransaction.setDisableActions(true)
    glyphLayer.transform = CATransform3DMakeRotation(value, 0, 0, 1)
    CATransaction.commit()
    guard changed, animated, !reducedMotion, window != nil, !isHidden else { return }
    let animation = CABasicAnimation(keyPath: "transform.rotation.z")
    animation.fromValue = previous; animation.toValue = value
    animation.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
    animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.25, 0.1, 0.25, 1)
    glyphLayer.add(animation, forKey: "radius.tab-chrome.rotation")
  }

  override func layout() {
    super.layout()
    let side = min(iconSize,min(bounds.width,bounds.height))
    var transform = CGAffineTransform(translationX:bounds.midX-side/2,y:bounds.midY-side/2)
      .scaledBy(x:side/glyph.viewBox,y:side/glyph.viewBox)
    let path = glyph.path().copy(using: &transform)
    let lineWidth = strokeWidth * side / glyph.viewBox
    CATransaction.begin(); CATransaction.setDisableActions(true)
    // Frame is undefined for a transformed layer (the group disclosure rotates).
    glyphLayer.bounds = bounds
    glyphLayer.position = CGPoint(x: bounds.midX, y: bounds.midY)
    glyphLayer.contentsScale = window?.backingScaleFactor ?? 2
    glyphLayer.path = path
    glyphLayer.lineWidth = lineWidth
    CATransaction.commit()
  }

  func reconcileSidebarPointerHover(at point: NSPoint?) {
    let next = RadiusNativeSidebarPointer.contains(point, in: self)
    guard next != hovered else { return }
    hovered = next; updatePaint(animated: true)
  }
  override func updateTrackingAreas() {
    if let tracking { removeTrackingArea(tracking) }
    let next = NSTrackingArea(rect:RadiusNativeSidebarPointer.hoverRect(for: self),
      options:[.mouseEnteredAndExited,.activeAlways,.enabledDuringMouseDrag],
      owner:self,userInfo:nil)
    addTrackingArea(next); tracking = next
    super.updateTrackingAreas(); refreshPointer()
  }
  override func mouseEntered(with event:NSEvent) { hovered = !RadiusNativeSidebarPointer.hoverRect(for: self).isEmpty; updatePaint(animated:true) }
  override func mouseExited(with event:NSEvent) { hovered = false; updatePaint(animated:true) }
  override func mouseDown(with event:NSEvent) {
    // NSButton retains responsibility for inside-release, drag-out and keyboard
    // activation. Re-read only our own window after its tracking loop finishes.
    onInput?(event)
    activationFence.begin(identity: interactionIdentity)
    defer { activationFence.finish(); refreshPointer() }
    super.mouseDown(with:event)
  }
  override func viewWillMove(toWindow newWindow:NSWindow?) {
    for observer in keyObservers { NotificationCenter.default.removeObserver(observer) }
    keyObservers.removeAll(); hovered = false; isKeyboardFocused = false; updatePaint(animated:false)
    super.viewWillMove(toWindow:newWindow)
  }
  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    needsLayout = true
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if let window {
      for name in [NSWindow.didBecomeKeyNotification,NSWindow.didResignKeyNotification] {
        keyObservers.append(NotificationCenter.default.addObserver(forName:name,object:window,queue:.main) { [weak self] _ in
          MainActor.assumeIsolated { self?.refreshPointer() }
        })
      }
    }
    refreshPointer(); needsLayout = true
  }
  private func refreshPointer() {
    hovered = RadiusNativeSidebarPointer.contains(window?.mouseLocationOutsideOfEventStream, in: self)
    updatePaint(animated:false)
  }
  private func updatePaint(animated:Bool) {
    guard let layer else { return }
    let next = RadiusNativeTabChromeAppearance.paint(kind:kind,active:tabActive,dark:dark,
      profileTint:profileTint,hovered:hovered,enabled:isEnabled,reducedMotion:reducedMotion,appearance:appearanceTokens)
    guard next != paint else { return }
    let previous = paint; paint = next
    let background = layer.presentation()?.backgroundColor ?? layer.backgroundColor
    let foreground = glyph.filled ? glyphLayer.presentation()?.fillColor ?? glyphLayer.fillColor
      : glyphLayer.presentation()?.strokeColor ?? glyphLayer.strokeColor
    layer.removeAnimation(forKey:"radius.tab-chrome.background")
    glyphLayer.removeAnimation(forKey:"radius.tab-chrome.foreground")
    CATransaction.begin(); CATransaction.setDisableActions(true)
    layer.cornerRadius = next.cornerRadius; layer.backgroundColor = next.background.chromeCGColor
    glyphLayer.fillColor = glyph.filled ? next.foreground.chromeCGColor : nil
    glyphLayer.strokeColor = glyph.filled ? nil : next.foreground.chromeCGColor
    CATransaction.commit()
    guard animated, previous != nil, window != nil, !isHidden, next.duration > 0 else { return }
    func animate(_ target:CALayer, _ key:String, _ from:CGColor?, _ to:CGColor, _ name:String) {
      let animation = CABasicAnimation(keyPath:key)
      animation.fromValue = from; animation.toValue = to; animation.duration = next.duration
      animation.timingFunction = CAMediaTimingFunction(controlPoints:0.25,0.1,0.25,1)
      target.add(animation,forKey:name)
    }
    animate(layer,"backgroundColor",background,next.background.chromeCGColor,"radius.tab-chrome.background")
    animate(glyphLayer,glyph.filled ? "fillColor" : "strokeColor",foreground,next.foreground.chromeCGColor,"radius.tab-chrome.foreground")
  }
}
