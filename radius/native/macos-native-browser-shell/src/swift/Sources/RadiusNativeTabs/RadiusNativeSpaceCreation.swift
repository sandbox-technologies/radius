import AppKit
import QuartzCore

enum RadiusNativeSpaceName {
  static func random(excluding names: [String]) -> String {
    let taken = Set(names.map { $0.lowercased() })
    let adjectives = ["Cozy", "Sleepy", "Tiny", "Misty", "Sunny", "Peachy", "Fluffy", "Lucky", "Merry", "Drowsy", "Fuzzy", "Bouncy"]
    let nouns = ["Otter", "Bunny", "Puffin", "Clover", "Pebble", "Mochi", "Duckling", "Sprout", "Panda", "Acorn", "Cloud", "Bumblebee"]
    let pairs = adjectives.flatMap { adjective in nouns.map { adjective + " " + $0 } }
    var suffix = 1
    while true {
      let ending = suffix == 1 ? "" : " \(suffix)"
      if let name = pairs.filter({ !taken.contains(($0 + ending).lowercased()) }).randomElement() {
        return name + ending
      }
      suffix += 1
    }
  }
}

private final class RadiusNativeSpaceCreationBody: NSView {
  var onBackgroundMouseDown: RadiusNativeSidebarWindowDrag.Handler?
  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func shouldDelayWindowOrdering(for event: NSEvent) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    if onBackgroundMouseDown?(self, event) != true { super.mouseDown(with: event) }
  }
}

private final class RadiusNativeSpaceInfoButton: RadiusNativeSidebarActionButton {
  override class var cellClass: AnyClass? {
    get { RadiusNativeCenteredSidebarImageCell.self }
    set { }
  }
  override var acceptsFirstResponder: Bool { isEnabled }
  override func accessibilityPerformPress() -> Bool {
    guard isEnabled, !isHiddenOrHasHiddenAncestor, let action else { return false }
    return sendAction(action, to: target)
  }
  override func keyDown(with event: NSEvent) {
    if RadiusNativeTabKeyboardInteraction.activates(keyCode: event.keyCode,
      charactersIgnoringModifiers: event.charactersIgnoringModifiers) {
      _ = accessibilityPerformPress()
    } else { super.keyDown(with: event) }
  }
}

/// All dimensions are points. Labels and symbols share a cap-height centerline;
/// the form uses one grid rather than each AppKit cell's bezel insets.
struct RadiusNativeSpaceFormGeometry {
  static let rowHeight: CGFloat = 36
  static let gap: CGFloat = 8
  static let inset: CGFloat = 12
  static let iconSize: CGFloat = 16
  static let textX = inset + iconSize + gap
  static let cornerRadius: CGFloat = 8
  static let chipHeight: CGFloat = 24
  static let chipPadding: CGFloat = 8
  static let chipArrowGap: CGFloat = 4
  static let chipArrowSize: CGFloat = 12
  static let minimumChipWidth: CGFloat = 64
  static let infoHitOutset: CGFloat = 6
  let name: CGRect
  let profile: CGRect
  let theme: CGRect
  let profileLabel: CGRect
  let profileChip: CGRect
  let stackedProfile: Bool

  init(width: CGFloat, top: CGFloat, profileLabelWidth: CGFloat, profileTitleWidth: CGFloat) {
    let width = max(0, width)
    let chipX = Self.textX + ceil(profileLabelWidth) + Self.gap
    let available = max(0, width - Self.inset - Self.iconSize - Self.gap - chipX)
    stackedProfile = available < Self.minimumChipWidth
    name = .init(x: RadiusNativeSpaceCreationLayout.inset, y: top, width: width, height: Self.rowHeight)
    profile = .init(x: name.minX, y: name.maxY + Self.gap, width: width,
      height: stackedProfile ? Self.rowHeight + Self.chipHeight + Self.gap : Self.rowHeight)
    theme = .init(x: name.minX, y: profile.maxY + Self.gap, width: width, height: Self.rowHeight)
    profileLabel = .init(x: Self.textX, y: 0, width: ceil(profileLabelWidth), height: Self.rowHeight)
    let desired = ceil(profileTitleWidth) + Self.chipPadding * 2 + Self.chipArrowGap + Self.chipArrowSize
    profileChip = .init(x: stackedProfile ? Self.textX : chipX,
      y: stackedProfile ? Self.rowHeight : (Self.rowHeight - Self.chipHeight) / 2,
      width: min(max(Self.minimumChipWidth, desired), stackedProfile ? max(0, width - Self.textX - Self.inset) : available),
      height: Self.chipHeight)
  }

  static func leadingIcon(in bounds: CGRect) -> CGRect {
    .init(x: bounds.minX + inset, y: bounds.minY + (rowHeight - iconSize) / 2, width: iconSize, height: iconSize)
  }
  static func trailingIcon(in bounds: CGRect) -> CGRect {
    .init(x: bounds.maxX - inset - iconSize, y: bounds.minY + (rowHeight - iconSize) / 2,
      width: iconSize, height: iconSize)
  }

  static func textInset(for field: NSTextField) -> CGFloat {
    guard let cell = field.cell?.copy() as? NSTextFieldCell else { return 0 }
    // AppKit's titleRect omits the field editor's internal text padding. The
    // empty cell's intrinsic width is exactly its two horizontal text insets.
    cell.stringValue = ""; cell.placeholderString = nil; cell.placeholderAttributedString = nil
    return cell.cellSize.width / 2
  }
}

/// Keep NSPopUpButton's menu tracking, keyboard behavior, selection and AX role.
/// Only replace its default bezel/title/arrow painting with measured content.
private final class RadiusNativeSpacePickerCell: NSPopUpButtonCell {
  override func draw(withFrame cellFrame: NSRect, in controlView: NSView) {
    if isHighlighted {
      (controlView as? RadiusNativeSpacePicker)?.foreground.withAlphaComponent(0.08).setFill()
      NSBezierPath(roundedRect: cellFrame, xRadius: controlView.layer?.cornerRadius ?? 8,
        yRadius: controlView.layer?.cornerRadius ?? 8).fill()
    }
  }
  override func drawFocusRingMask(withFrame cellFrame: NSRect, in controlView: NSView) {
    NSBezierPath(roundedRect: cellFrame, xRadius: controlView.layer?.cornerRadius ?? 8,
      yRadius: controlView.layer?.cornerRadius ?? 8).fill()
  }
}

final class RadiusNativeSpacePicker: NSPopUpButton, RadiusNativeSidebarPointerTarget {
  let text = RadiusNativeSplitTitleLabel(labelWithString: "")
  let symbol = NSImageView()
  let disclosure = NSImageView()
  var foreground: NSColor = .labelColor
  private var dark = false
  private var tracking: NSTrackingArea?
  private var hovered = false { didSet { RadiusNativeSidebarPointer.record(self, hovered: hovered) } }
  var interactionReducedMotion = false { didSet { refreshBackground() } }
  override var isEnabled: Bool { didSet { refreshBackground() } }
  override class var cellClass: AnyClass? {
    get { RadiusNativeSpacePickerCell.self }
    set { }
  }
  override var isFlipped: Bool { true }
  override init(frame buttonFrame: NSRect, pullsDown flag: Bool) {
    super.init(frame: buttonFrame, pullsDown: flag)
    isBordered = false; wantsLayer = true
    font = .systemFont(ofSize: 13, weight: .medium)
    text.font = font
    text.isEditable = false; text.isSelectable = false; text.isBordered = false; text.drawsBackground = false
    for view in [text, symbol, disclosure] { view.setAccessibilityElement(false); addSubview(view) }
    setAccessibilityChildren([])
    symbol.image = NSImage(systemSymbolName: "paintbrush", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    disclosure.image = NSImage(systemSymbolName: "chevron.down", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 10, weight: .medium))
    symbol.imageScaling = .scaleProportionallyDown; disclosure.imageScaling = .scaleProportionallyDown
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  func refreshPresentation(foreground: NSColor, dark: Bool) {
    self.foreground = foreground; self.dark = dark
    text.stringValue = pullsDown ? item(at: 0)?.title ?? "" : titleOfSelectedItem ?? "Choose Profile"
    text.textColor = foreground
    symbol.contentTintColor = foreground.withAlphaComponent(0.65)
    disclosure.contentTintColor = foreground.withAlphaComponent(0.65)
    alphaValue = isEnabled ? 1 : 0.5
    toolTip = text.stringValue
    refreshBackground()
    needsLayout = true; needsDisplay = true
  }
  func reconcileSidebarPointerHover(at point: NSPoint?) {
    let next = RadiusNativeSidebarPointer.contains(point, in: self)
    guard next != hovered else { return }
    hovered = next
    refreshBackground()
  }
  override func updateTrackingAreas() {
    if let tracking { removeTrackingArea(tracking) }
    let visible = RadiusNativeSidebarPointer.hoverRect(for: self)
    let rect = visible.isEmpty ? .zero : visible
    let next = NSTrackingArea(rect: rect, options: [.mouseEnteredAndExited, .activeAlways],
      owner: self, userInfo: nil)
    addTrackingArea(next); tracking = next
    super.updateTrackingAreas()
    hovered = (window.map { rect.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false)
    refreshBackground()
  }
  override func mouseEntered(with event: NSEvent) { hovered = !RadiusNativeSidebarPointer.hoverRect(for: self).isEmpty; refreshBackground() }
  override func mouseExited(with event: NSEvent) { hovered = false; refreshBackground() }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    hovered = false
    layer?.removeAnimation(forKey: "space-picker-hover")
    refreshBackground(animated: false)
    super.viewWillMove(toWindow: newWindow)
  }
  private func refreshBackground(animated: Bool = true) {
    guard let layer else { return }
    let base: CGFloat = pullsDown ? (dark ? 0.09 : 0.055) : (dark ? 0.10 : 0.065)
    let background = foreground.withAlphaComponent(base + (isEnabled && hovered ? 0.045 : 0)).cgColor
    let previous = layer.presentation()?.backgroundColor ?? layer.backgroundColor
    let changed = layer.backgroundColor != background
    CATransaction.begin(); CATransaction.setDisableActions(true)
    layer.backgroundColor = background
    CATransaction.commit()
    let animate = animated && isEnabled && !interactionReducedMotion
      && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion && window != nil
    if !animate { layer.removeAnimation(forKey: "space-picker-hover") }
    else if changed {
      layer.removeAnimation(forKey: "space-picker-hover")
      if let previous {
        let animation = CABasicAnimation(keyPath: "backgroundColor")
        animation.fromValue = previous; animation.toValue = background
        animation.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
        animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.add(animation, forKey: "space-picker-hover")
      }
    }
  }
  override func layout() {
    super.layout()
    symbol.isHidden = !pullsDown
    if pullsDown {
      symbol.frame = RadiusNativeSpaceFormGeometry.leadingIcon(in: bounds)
      disclosure.frame = RadiusNativeSpaceFormGeometry.trailingIcon(in: bounds)
      text.frame = .init(x: RadiusNativeSpaceFormGeometry.textX, y: 0,
        width: max(0, disclosure.frame.minX - RadiusNativeSpaceFormGeometry.gap - RadiusNativeSpaceFormGeometry.textX),
        height: bounds.height)
    } else {
      let padding = RadiusNativeSpaceFormGeometry.chipPadding
      let arrow = RadiusNativeSpaceFormGeometry.chipArrowSize
      disclosure.frame = .init(x: bounds.width - padding - arrow, y: (bounds.height - arrow) / 2, width: arrow, height: arrow)
      text.frame = .init(x: padding, y: 0,
        width: max(0, disclosure.frame.minX - RadiusNativeSpaceFormGeometry.chipArrowGap - padding), height: bounds.height)
    }
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }
}

/// One layout for both ordinary and overflowing sidebars. The form scrolls;
/// the actions and Space dock stay anchored, with no second painted background.
struct RadiusNativeSpaceCreationLayout {
  let bodyViewport: CGRect
  let bodyHeight: CGFloat
  let top: CGFloat
  let error: CGRect
  let create: CGRect
  let cancel: CGRect
  static let inset: CGFloat = 16
  static let topInset: CGFloat = 50

  init(size: CGSize, formBottom: CGFloat) {
    let width = max(0, size.width - Self.inset * 2)
    let height = max(0, size.height)
    top = Self.topInset
    let buttonY = max(0, height - 86)
    create = .init(x: Self.inset, y: buttonY, width: width, height: min(38, height))
    cancel = .init(x: Self.inset, y: min(height, buttonY + 44), width: width,
      height: min(28, max(0, height - buttonY - 44)))
    error = .init(x: Self.inset, y: max(0, buttonY - 48), width: width, height: min(42, buttonY))
    bodyViewport = .init(x: 0, y: 0, width: max(0, size.width), height: max(0, error.minY - 8))
    bodyHeight = max(bodyViewport.height, formBottom + RadiusNativeSpaceFormGeometry.gap)
  }
}

/// A draft is an empty presentation, not an about:blank tab. This native
/// surface also blocks pointer input until the retained guest has been hidden.
@MainActor
final class RadiusNativeSpaceCreationCanvasView: NSView {
  var onBackgroundMouseDown: RadiusNativeSidebarWindowDrag.Handler?
  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func shouldDelayWindowOrdering(for event: NSEvent) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    _ = onBackgroundMouseDown?(self, event)
  }
  override func scrollWheel(with event: NSEvent) {}
  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.cornerRadius = RadiusNativePageCorners.radius
    layer?.masksToBounds = true
    isHidden = true
    setAccessibilityRole(.group)
    setAccessibilityLabel("Empty new Space")
    setAccessibilityIdentifier("radius.native-shell.space-creation-canvas")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  func update(dark: Bool, accent: NSColor) {
    let base = NSColor(calibratedWhite: dark ? 0.105 : 0.985, alpha: 1)
    layer?.backgroundColor = (base.blended(withFraction: dark ? 0.025 : 0.018, of: accent) ?? base).cgColor
  }
}

public struct RadiusNativeSpaceProfileChoice: Codable, Equatable, Sendable {
  public let id: String
  public let name: String
  public init(id: String, name: String) { self.id = id; self.name = name }
}

public struct RadiusNativeSpaceCreationOptions: Codable, Equatable, Sendable {
  public let profileId: String
  public let requestId: Int
  public let profiles: [RadiusNativeSpaceProfileChoice]
  public init(profileId: String = "", requestId: Int = 0, profiles: [RadiusNativeSpaceProfileChoice] = []) {
    self.profileId = profileId; self.requestId = requestId; self.profiles = profiles
  }
}

@MainActor
final class RadiusNativeSpaceCreationView: NSView, NSTextFieldDelegate, NSPopoverDelegate {
  static let profileInfoText = "Spaces using the same Profile share logins, cookies, and extensions. You can create multiple Spaces for a Profile. Each Space keeps its own tabs."
  static let themes: [(id: String, name: String, hex: String)] = [
    ("graphite", "Graphite", "#54545C"), ("green", "Green", "#7BD3A0"),
    ("blue", "Blue", "#7DAFEF"), ("purple", "Purple", "#AC97E8"),
    ("amber", "Amber", "#ECC668"), ("pink", "Pink", "#E89BC0"),
    ("crimson", "Crimson", "#DC8E92"), ("orange", "Orange", "#EC9A7C"),
  ]
  var onCreate: ((String, String, String, String) -> Void)?
  var onCancel: (() -> Void)?
  var onThemeChanged: (() -> Void)?
  var onBackgroundMouseDown: RadiusNativeSidebarWindowDrag.Handler? {
    didSet {
      body.onBackgroundMouseDown = onBackgroundMouseDown
      bodyScroll.onBackgroundMouseDown = onBackgroundMouseDown
      bodyClip.onBackgroundMouseDown = onBackgroundMouseDown
    }
  }
  private(set) var draftId = UUID().uuidString
  private(set) var color = "blue"
  private var inheritedThemeAccent: NSColor?
  private(set) var pending = false
  private var dark = false
  private var options = RadiusNativeSpaceCreationOptions()
  let bodyScroll = RadiusNativeShellScrollView()
  private let bodyClip = RadiusNativeShellClipView()
  private let body = RadiusNativeSpaceCreationBody()
  private let heading = NSTextField(labelWithString: "Create a Space")
  private let detail = NSTextField(wrappingLabelWithString: "Separate your tabs for life,\nwork, projects, and more.")
  let nameField = NSTextField()
  private let nameRow = RadiusNativeSpaceCreationBody()
  private let nameIcon = NSImageView()
  private let profileRow = RadiusNativeSpaceCreationBody()
  private let profileIcon = NSImageView()
  private let profileLabel = RadiusNativeSplitTitleLabel(labelWithString: "Profile")
  let profilePicker = RadiusNativeSpacePicker(frame: .zero, pullsDown: false)
  let profileInfoButton: RadiusNativeSidebarActionButton = RadiusNativeSpaceInfoButton(frame: .zero)
  private(set) var profileInfoPopover: NSPopover?
  private var profileInfoEventMonitor: Any?
  let themePicker = RadiusNativeSpacePicker(frame: .zero, pullsDown: true)
  let createButton = RadiusNativeSidebarActionButton(title: "Create Space", target: nil, action: nil)
  let cancelButton = RadiusNativeSidebarActionButton(title: "Cancel", target: nil, action: nil)
  private let errorLabel = NSTextField(wrappingLabelWithString: "")

  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func shouldDelayWindowOrdering(for event: NSEvent) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    if onBackgroundMouseDown?(self, event) != true { super.mouseDown(with: event) }
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    // Only decorative content becomes background. Preserve full control/field
    // editor subtrees, disabled buttons, and native scrollbar tracking.
    let controls: [NSView] = [nameRow, profilePicker, themePicker, profileInfoButton,
      createButton, cancelButton] + [bodyScroll.verticalScroller, bodyScroll.horizontalScroller].compactMap { $0 }
    if controls.contains(where: { hit === $0 || hit.isDescendant(of: $0) }) { return hit }
    if hit === bodyScroll || hit === bodyClip { return hit }
    // Keep background wheel events in the document -> clip -> scroll responder
    // chain. Routing them to the form would break short-window scrolling.
    return hit === body || hit.isDescendant(of: body) ? body : self
  }
  var colorHex: String { Self.themes.first { $0.id == color }?.hex ?? "#7DAFEF" }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true; layer?.zPosition = 2_100
    isHidden = true
    setAccessibilityIdentifier("radius.native-shell.space-creation")
    setAccessibilityRole(.group); setAccessibilityLabel("Create a Space")
    heading.font = .systemFont(ofSize: 17, weight: .semibold); heading.alignment = .center
    detail.font = .systemFont(ofSize: 14); detail.alignment = .center
    nameField.placeholderString = "Space name…"
    nameField.font = .systemFont(ofSize: 14)
    nameField.isBordered = false; nameField.drawsBackground = false; nameField.focusRingType = .none
    nameField.delegate = self
    nameRow.wantsLayer = true; nameRow.layer?.cornerRadius = RadiusNativeSpaceFormGeometry.cornerRadius
    nameRow.layer?.borderWidth = 0.5
    nameRow.addSubview(nameField)
    nameIcon.image = NSImage(systemSymbolName: "plus.square.dashed", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    nameIcon.imageScaling = .scaleProportionallyDown
    nameIcon.setAccessibilityElement(false)
    nameRow.addSubview(nameIcon)
    nameField.setAccessibilityLabel("Space name")
    nameField.setAccessibilityIdentifier("radius.native-shell.space-name")
    profileRow.wantsLayer = true; profileRow.layer?.cornerRadius = RadiusNativeSpaceFormGeometry.cornerRadius
    profileLabel.font = .systemFont(ofSize: 13, weight: .medium)
    profileIcon.image = NSImage(systemSymbolName: "person.crop.circle", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    profileIcon.imageScaling = .scaleProportionallyDown
    profileIcon.setAccessibilityElement(false)
    profileInfoButton.title = ""
    profileInfoButton.imagePosition = .imageOnly
    profileInfoButton.toolTip = "About Profiles"
    profileInfoButton.image = NSImage(systemSymbolName: "info.circle", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
    profileInfoButton.target = self
    profileInfoButton.action = #selector(toggleProfileInfo)
    profileInfoButton.setAccessibilityElement(true)
    profileInfoButton.setAccessibilityRole(.button)
    profileInfoButton.setAccessibilityLabel("About Profiles")
    profileInfoButton.setAccessibilityHelp(Self.profileInfoText)
    profileInfoButton.setAccessibilityIdentifier("radius.native-shell.space-profile-info")
    profilePicker.isBordered = false
    profilePicker.wantsLayer = true; profilePicker.layer?.cornerRadius = 12
    profilePicker.cell?.lineBreakMode = .byTruncatingTail
    profilePicker.target = self; profilePicker.action = #selector(profileChanged)
    profilePicker.setAccessibilityLabel("Profile for this Space")
    profilePicker.setAccessibilityIdentifier("radius.native-shell.space-profile")
    for view in [profileIcon, profileLabel, profilePicker, profileInfoButton] { profileRow.addSubview(view) }
    themePicker.layer?.cornerRadius = RadiusNativeSpaceFormGeometry.cornerRadius
    themePicker.addItem(withTitle: "Choose a Theme")
    themePicker.font = .systemFont(ofSize: 13, weight: .medium)
    themePicker.cell?.lineBreakMode = .byTruncatingTail
    for theme in Self.themes {
      themePicker.addItem(withTitle: theme.name)
      themePicker.lastItem?.representedObject = theme.id
      let image = NSImage(size: .init(width: 12, height: 12), flipped: false) { rect in
        NSColor.radiusHex(theme.hex, fallback: .controlAccentColor).setFill()
        NSBezierPath(ovalIn: rect.insetBy(dx: 1, dy: 1)).fill(); return true
      }
      themePicker.lastItem?.image = image
    }
    themePicker.target = self; themePicker.action = #selector(themeChanged)
    themePicker.setAccessibilityLabel("Choose a Theme")
    themePicker.setAccessibilityIdentifier("radius.native-shell.space-theme")
    createButton.isBordered = false; createButton.wantsLayer = true; createButton.layer?.cornerRadius = 7
    createButton.target = self; createButton.action = #selector(create)
    createButton.setAccessibilityIdentifier("radius.native-shell.create-space")
    cancelButton.isBordered = false; cancelButton.target = self; cancelButton.action = #selector(cancel)
    cancelButton.font = .systemFont(ofSize: 13)
    (cancelButton.cell as? NSButtonCell)?.highlightsBy = []
    cancelButton.setAccessibilityIdentifier("radius.native-shell.cancel-space")
    errorLabel.font = .systemFont(ofSize: 12); errorLabel.textColor = .systemRed
    errorLabel.setAccessibilityRole(.staticText)
    bodyScroll.drawsBackground = false; bodyScroll.hasVerticalScroller = true
    bodyScroll.autohidesScrollers = true; bodyScroll.scrollerStyle = .overlay
    bodyClip.drawsBackground = false
    bodyScroll.contentView = bodyClip
    bodyScroll.documentView = body
    addSubview(bodyScroll)
    for view in [heading, detail, nameRow, profileRow, themePicker] { body.addSubview(view) }
    for view in [errorLabel, createButton, cancelButton] {
      addSubview(view)
    }
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  deinit {
    if let profileInfoEventMonitor { NSEvent.removeMonitor(profileInfoEventMonitor) }
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow !== window { dismissProfileInfo() }
    super.viewWillMove(toWindow: newWindow)
  }

  @objc private func toggleProfileInfo() {
    if profileInfoPopover?.isShown == true { dismissProfileInfo(); return }
    guard !pending, !isHiddenOrHasHiddenAncestor, window != nil,
      !profileInfoButton.visibleRect.isEmpty else { return }
    let content = RadiusNativeSpaceCreationBody(frame: .init(x: 0, y: 0, width: 288, height: 0))
    content.setAccessibilityRole(.group)
    content.setAccessibilityLabel("Profiles and Spaces")
    content.setAccessibilityIdentifier("radius.native-shell.space-profile-info-popover")
    let title = NSTextField(labelWithString: "Profiles and Spaces")
    title.font = .systemFont(ofSize: 13, weight: .semibold)
    title.frame = .init(x: 16, y: 16, width: 256, height: 18)
    let explanation = NSTextField(wrappingLabelWithString: Self.profileInfoText)
    explanation.font = .systemFont(ofSize: 13)
    explanation.textColor = .secondaryLabelColor
    let height = ceil(explanation.cell?.cellSize(forBounds: .init(x: 0, y: 0, width: 256, height: 1000)).height ?? 100)
    explanation.frame = .init(x: 16, y: title.frame.maxY + 8, width: 256, height: height)
    content.addSubview(title); content.addSubview(explanation)
    content.setFrameSize(.init(width: 288, height: explanation.frame.maxY + 16))
    let controller = NSViewController()
    controller.view = content
    let popover = NSPopover()
    popover.contentViewController = controller
    popover.contentSize = content.frame.size
    popover.behavior = .transient
    // Keep informational help immediate, including under Reduced Motion.
    popover.animates = false
    popover.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    popover.delegate = self
    profileInfoPopover = popover
    profileInfoEventMonitor = NSEvent.addLocalMonitorForEvents(
      matching: [.keyDown, .leftMouseDown, .rightMouseDown, .scrollWheel]) { [weak self] event in
      guard let self, self.profileInfoPopover?.isShown == true else { return event }
      let inPopover = event.window === self.profileInfoPopover?.contentViewController?.view.window
      let inSource = event.window === self.window
      if event.type == .keyDown {
        guard (inSource || inPopover), event.keyCode == 53 else { return event }
        self.dismissProfileInfo()
        return nil // Escape closes help, not the unfinished Space underneath.
      }
      guard !inPopover else { return event }
      let onButton = inSource && self.profileInfoButton.bounds.contains(
        self.profileInfoButton.convert(event.locationInWindow, from: nil))
      if !onButton || event.type == .scrollWheel { self.dismissProfileInfo() }
      return event // Outside clicks still reach their original control.
    }
    profileInfoButton.setMenuOpen(true)
    popover.show(relativeTo: profileInfoButton.bounds, of: profileInfoButton, preferredEdge: .maxX)
    if !popover.isShown { dismissProfileInfo() }
  }

  func dismissProfileInfo() {
    let popover = profileInfoPopover
    profileInfoPopover = nil
    if let profileInfoEventMonitor { NSEvent.removeMonitor(profileInfoEventMonitor) }
    profileInfoEventMonitor = nil
    profileInfoButton.setMenuOpen(false)
    popover?.close()
  }

  func popoverDidClose(_ notification: Notification) {
    guard notification.object as? NSPopover === profileInfoPopover else { return }
    dismissProfileInfo()
  }

  func begin(options: RadiusNativeSpaceCreationOptions, dark: Bool, sourceColor: String = "blue",
    sourceLook: RadiusNativeSpaceLook? = nil,
    focusNameField: Bool = true) {
    dismissProfileInfo()
    // Projected Space colors are hex values; creation intents use palette ids.
    // Seed once per draft so profile changes and state echoes cannot reset it.
    let theme = Self.themes.first { $0.id == sourceColor.lowercased() || $0.hex.lowercased() == sourceColor.lowercased() }
      ?? Self.themes.first { $0.id == "blue" }!
    draftId = UUID().uuidString; color = theme.id; pending = false
    inheritedThemeAccent = sourceLook?.valid == true
      ? sourceLook?.colors.first.map { NSColor.radiusHex($0.hex, fallback: .controlAccentColor) } : nil
    nameField.stringValue = ""; errorLabel.stringValue = ""
    themePicker.item(at: 0)?.title = "Theme: \(theme.name)"
    isHidden = false
    update(options: options, dark: dark, resetProfile: true)
    bodyScroll.contentView.scroll(to: .zero)
    needsLayout = true
    layoutSubtreeIfNeeded()
    if focusNameField { window?.makeFirstResponder(nameField) }
  }

  func update(options: RadiusNativeSpaceCreationOptions, dark: Bool, resetProfile: Bool = false) {
    let selected = resetProfile ? options.profileId : profilePicker.selectedItem?.representedObject as? String
    if resetProfile || options.profiles != self.options.profiles {
      profilePicker.removeAllItems()
      for profile in options.profiles {
        // Profile names need not be unique; identity always comes from the id.
        let item = NSMenuItem(title: profile.name, action: nil, keyEquivalent: "")
        item.representedObject = profile.id
        profilePicker.menu?.addItem(item)
      }
      let index = options.profiles.firstIndex { $0.id == selected }
      profilePicker.selectItem(at: index ?? -1)
    }
    self.options = options; self.dark = dark
    let foreground: NSColor = dark ? .white : .black
    nameRow.layer?.backgroundColor = NSColor.white.withAlphaComponent(dark ? 0.07 : 0.65).cgColor
    nameRow.layer?.borderColor = foreground.withAlphaComponent(0.10).cgColor
    nameField.textColor = foreground
    nameField.placeholderAttributedString = NSAttributedString(string: "Space name…", attributes: [
      .font: NSFont.systemFont(ofSize: 14), .foregroundColor: foreground.withAlphaComponent(0.45)])
    nameIcon.contentTintColor = foreground.withAlphaComponent(0.5)
    profileIcon.contentTintColor = foreground.withAlphaComponent(0.5)
    heading.textColor = foreground; detail.textColor = foreground.withAlphaComponent(0.82)
    profileLabel.textColor = foreground
    profileInfoButton.update(dark: dark)
    profileInfoButton.contentTintColor = foreground.withAlphaComponent(0.65)
    profileInfoPopover?.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    let rowColor = foreground.withAlphaComponent(dark ? 0.09 : 0.055)
    profileRow.layer?.backgroundColor = rowColor.cgColor
    refreshControls()
  }

  func complete(error: String?) {
    pending = false; errorLabel.stringValue = error ?? ""
    refreshControls()
  }

  override func layout() {
    super.layout()
    let inset = RadiusNativeSpaceCreationLayout.inset, width = max(0, bounds.width - inset * 2)
    let rows = RadiusNativeSpaceFormGeometry(width: width, top: RadiusNativeSpaceCreationLayout.topInset + 100,
      profileLabelWidth: profileLabel.stringValue.size(withAttributes: [.font: profileLabel.font!]).width,
      profileTitleWidth: (profilePicker.titleOfSelectedItem ?? "Choose Profile").size(withAttributes: [.font: profilePicker.font!]).width)
    let layout = RadiusNativeSpaceCreationLayout(size: bounds.size, formBottom: rows.theme.maxY)
    let top = layout.top
    bodyScroll.frame = layout.bodyViewport
    body.frame = .init(x: 0, y: 0, width: bounds.width, height: layout.bodyHeight)
    heading.frame = .init(x: inset, y: top, width: width, height: 24)
    detail.frame = .init(x: inset, y: heading.frame.maxY + RadiusNativeSpaceFormGeometry.gap, width: width, height: 52)
    nameRow.frame = rows.name
    nameIcon.frame = RadiusNativeSpaceFormGeometry.leadingIcon(in: nameRow.bounds)
    let nativeTextInset = RadiusNativeSpaceFormGeometry.textInset(for: nameField)
    nameField.frame = .init(x: RadiusNativeSpaceFormGeometry.textX, y: 0,
      width: max(0, width - RadiusNativeSpaceFormGeometry.textX - RadiusNativeSpaceFormGeometry.inset + nativeTextInset * 2), height: 22)
    // Resolve the native editor's baseline/padding from AppKit, not a visual nudge.
    nameField.setFrameOrigin(.init(x: RadiusNativeSpaceFormGeometry.textX - nativeTextInset,
      y: ((RadiusNativeSpaceFormGeometry.rowHeight + (nameField.font?.capHeight ?? 0)) / 2 - nameField.firstBaselineOffsetFromTop)))
    profileRow.frame = rows.profile
    profileIcon.frame = RadiusNativeSpaceFormGeometry.leadingIcon(in: profileRow.bounds)
    profileLabel.frame = rows.profileLabel
    profilePicker.frame = rows.profileChip
    profileInfoButton.frame = RadiusNativeSpaceFormGeometry.trailingIcon(in: profileRow.bounds)
      .insetBy(dx: -RadiusNativeSpaceFormGeometry.infoHitOutset, dy: -RadiusNativeSpaceFormGeometry.infoHitOutset)
    themePicker.frame = rows.theme
    errorLabel.frame = layout.error
    createButton.frame = layout.create
    cancelButton.frame = layout.cancel
  }

  private func refreshControls() {
    let name = nameField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let selectedProfile = profilePicker.selectedItem?.representedObject as? String
    let validProfile = options.profiles.contains { $0.id == selectedProfile }
    createButton.isEnabled = !pending && !name.isEmpty && name.utf16.count <= 80 && validProfile
    let source = (inheritedThemeAccent ?? NSColor.radiusHex(colorHex, fallback: .controlAccentColor))
      .usingColorSpace(.sRGB) ?? NSColor(srgbRed: 0.38, green: 0.36, blue: 0.66, alpha: 1)
    let accent = RadiusNativeActionColor.resolve(.init(
      red: source.redComponent, green: source.greenComponent, blue: source.blueComponent),
      increasedContrast: NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast)
    createButton.attributedTitle = NSAttributedString(string: pending ? "Creating…" : "Create Space", attributes: [
      .font: NSFont.systemFont(ofSize: 13, weight: .semibold), .foregroundColor: NSColor.white])
    createButton.accentColor = NSColor(srgbRed: accent.red, green: accent.green, blue: accent.blue, alpha: 1)
    createButton.update(dark: dark, surface: .accent)
    createButton.alphaValue = createButton.isEnabled ? 1 : 0.5
    nameField.isEditable = !pending; profilePicker.isEnabled = !pending; themePicker.isEnabled = !pending
    profileInfoButton.isEnabled = !pending
    let foreground: NSColor = dark ? .white : .black
    profilePicker.refreshPresentation(foreground: foreground, dark: dark)
    themePicker.refreshPresentation(foreground: foreground, dark: dark)
    cancelButton.isEnabled = true
    cancelButton.attributedTitle = NSAttributedString(string: "Cancel", attributes: [
      .font: NSFont.systemFont(ofSize: 13),
      .foregroundColor: NSColor.secondaryLabelColor])
    cancelButton.update(dark: dark, surface: .toolbar)
  }
  func controlTextDidChange(_ notification: Notification) { refreshControls() }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
    if commandSelector == #selector(insertNewline(_:)) { create(); return true }
    if commandSelector == #selector(cancelOperation(_:)) { cancel(); return true }
    return false
  }
  @objc private func profileChanged() { refreshControls() }
  @objc private func themeChanged() {
    guard let selected = themePicker.selectedItem?.representedObject as? String,
      let theme = Self.themes.first(where: { $0.id == selected }) else { return }
    color = selected; themePicker.item(at: 0)?.title = "Theme: \(theme.name)"
    inheritedThemeAccent = nil
    refreshControls(); needsDisplay = true; onThemeChanged?()
  }
  @objc private func create() {
    guard createButton.isEnabled, let profileId = profilePicker.selectedItem?.representedObject as? String else { return }
    dismissProfileInfo()
    pending = true; refreshControls()
    onCreate?(draftId, profileId, nameField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines), color)
  }
  @objc private func cancel() { dismissProfileInfo(); onCancel?() }
  override func cancelOperation(_ sender: Any?) {
    if profileInfoPopover?.isShown == true { dismissProfileInfo() }
    else { cancel() }
  }
}
