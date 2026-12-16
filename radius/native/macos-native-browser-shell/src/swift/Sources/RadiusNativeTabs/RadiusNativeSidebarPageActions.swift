import AppKit

enum RadiusNativeSidebarPageAction: Equatable {
  case copyLink, share, split, bookmark, bookmarks, install, terminal, diff, siteSettings, manageExtensions
  case extensionAction(String)
  case siteControl(RadiusNativePageSiteControlCommand)
}

private final class RadiusNativePageActionTileCell: NSButtonCell {
  override func drawInterior(withFrame cellFrame: NSRect, in controlView: NSView) {
    if let button = controlView as? RadiusNativeSidebarActionButton, button.isKeyboardFocused, button.isEnabled {
      let bounds = button.bounds
      let rect = CGRect(x: bounds.midX - 14, y: bounds.midY - 14, width: 28, height: 28)
      let highlight = NSBezierPath(roundedRect: rect, xRadius: 7, yRadius: 7)
      let dark = button.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
      NSColor.controlAccentColor.withAlphaComponent(dark ? 0.32 : 0.16).setFill()
      highlight.fill()
      if button.image?.isTemplate == false || NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast {
        NSColor.controlAccentColor.setStroke()
        highlight.stroke()
      }
    }
    super.drawInterior(withFrame: cellFrame, in: controlView)
  }
}

private final class RadiusNativePageActionTile: RadiusNativeSidebarActionButton {
  override var usesIconFocus: Bool { true }
  override class var cellClass: AnyClass? {
    get { RadiusNativePageActionTileCell.self }
    set {}
  }
}

/// Give the card its own responder path instead of forwarding Escape to the
/// webpage. AppKit's transient-popover default is insufficient in an Electron host.
private final class RadiusNativePageActionsRootView: RadiusNativeInteractiveView {
  private var buttons: [RadiusNativeSidebarActionButton] = []

  func register(_ button: RadiusNativeSidebarActionButton) {
    buttons.append(button)
    button.handleNavigationKey = { [weak self] event in self?.navigate(event) ?? false }
  }

  private func navigate(_ event: NSEvent) -> Bool {
    guard event.modifierFlags.intersection([.command, .option, .control]).isEmpty else { return false }
    let focused = window?.firstResponder as? RadiusNativeSidebarActionButton
    let step: Int
    switch event.keyCode {
    case 53: cancelOperation(nil); return true
    case 36, 76, 49:
      if let focused, focused.isEnabled, !event.isARepeat { focused.performClick(nil) }
      return true
    case 48: step = event.modifierFlags.contains(.shift) ? -1 : 1
    case 123, 126: step = -1
    case 124, 125: step = 1
    default: return false
    }
    guard !buttons.isEmpty else { return false }
    var index = buttons.firstIndex { $0 === focused } ?? (step > 0 ? -1 : 0)
    for _ in buttons.indices {
      index = (index + step + buttons.count) % buttons.count
      let button = buttons[index]
      if button.isEnabled, !button.isHiddenOrHasHiddenAncestor, window?.makeFirstResponder(button) == true {
        button.scrollToVisible(button.bounds)
        break
      }
    }
    return true
  }

  var onCancel: (() -> Void)?
  override var acceptsFirstResponder: Bool { true }
  override func cancelOperation(_ sender: Any?) { onCancel?() }
  override func keyDown(with event: NSEvent) {
    if !navigate(event) { super.keyDown(with: event) }
  }
}

/// Own the whole heading/grid hover region, including the gaps between tiles.
/// Keep Manage in layout and the key-view loop while its paint is concealed.
@MainActor
final class RadiusNativePageExtensionsSection: NSStackView {
  private var hoverTracking: NSTrackingArea?
  private var hovered = false
  private var focusedButtons = Set<ObjectIdentifier>()
  private weak var manageButton: RadiusNativeSidebarActionButton?

  func setManageButton(_ button: RadiusNativeSidebarActionButton) {
    manageButton = button
    observeFocus(of: button)
    updateManageVisibility()
  }

  func observeFocus(of button: RadiusNativeSidebarActionButton) {
    let id = ObjectIdentifier(button)
    button.onFocusChanged = { [weak self] focused in
      guard let self else { return }
      if focused { self.focusedButtons.insert(id) }
      else { self.focusedButtons.remove(id) }
      self.updateManageVisibility()
    }
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let hoverTracking { removeTrackingArea(hoverTracking) }
    let tracking = NSTrackingArea(rect: .zero,
      options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
    addTrackingArea(tracking); hoverTracking = tracking
    hovered = window.map { $0.isVisible && visibleRect.contains(
      convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false
    updateManageVisibility()
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = true; updateManageVisibility()
  }
  override func mouseExited(with event: NSEvent) {
    hovered = false; updateManageVisibility()
  }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    hovered = false; focusedButtons.removeAll(); updateManageVisibility()
    super.viewWillMove(toWindow: newWindow)
  }
  private func updateManageVisibility() {
    manageButton?.alphaValue = hovered || !focusedButtons.isEmpty ? 1 : 0
  }
}

/// A bounded native page-actions card. It projects real capability state and
/// delegates browser/product actions; it stores no extension or tab state.
@MainActor
final class RadiusNativeSidebarPageActions: NSObject, NSPopoverDelegate {
  private var popover = NSPopover()
  private var callbacks: [ObjectIdentifier: RadiusNativeSidebarPageAction] = [:]
  private var onAction: ((RadiusNativeSidebarPageAction) -> Void)?
  private var onClose: (() -> Void)?
  private(set) weak var sourceView: NSView?
  private(set) var sessionId = UUID().uuidString
  private(set) var siteURL = ""
  private var siteButtons: [RadiusNativePageSiteControlCommand: RadiusNativeSiteControlButton] = [:]
  var isShown: Bool { popover.isShown }

  func show(from source: NSView, presentation: RadiusNativeSinglePaneLayout,
            dark: Bool, url: String = "", siteControls: RadiusNativeSiteControlsState? = nil,
            onAction: @escaping (RadiusNativeSidebarPageAction) -> Void,
            onClose: @escaping () -> Void) {
    guard source.window?.isVisible == true else { return }
    let anchorInWindow = source.convert(source.bounds, to: nil)
    let availableBelow = anchorInWindow.minY - (source.window?.contentLayoutRect.minY ?? 0) - 12
    let controller = makeContent(presentation: presentation, dark: dark, maxHeight: availableBelow,
      url: url, siteControls: siteControls,
      onAction: onAction, onClose: onClose)
    sourceView = source
    popover.contentViewController = controller
    popover.behavior = .transient; popover.animates = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    popover.delegate = self
    popover.show(relativeTo: source.bounds, of: source,
      preferredEdge: RadiusNativePopoverPlacement.pageEdge(anchorIsFlipped: source.isFlipped))
    controller.view.window?.makeFirstResponder(controller.view)
    updateSourceState(open: true)
  }

  func makeContent(presentation: RadiusNativeSinglePaneLayout, dark: Bool, maxHeight: CGFloat = 520,
    url: String = "", siteControls: RadiusNativeSiteControlsState? = nil,
    onAction: @escaping (RadiusNativeSidebarPageAction) -> Void, onClose: @escaping () -> Void = {}) -> NSViewController {
    dismiss()
    popover = NSPopover()
    sessionId = UUID().uuidString; siteURL = url
    self.onAction = onAction; self.onClose = onClose
    let controller = NSViewController()
    let parsedURL = URL(string: url)
    let hasSiteControls = ["http", "https"].contains(parsedURL?.scheme?.lowercased() ?? "") && parsedURL?.host?.isEmpty == false
    let width = RadiusNativePageControlMetrics.cardWidth
    let inset = RadiusNativePageControlMetrics.inset, gap = RadiusNativePageControlMetrics.tileGap
    let contentWidth = width - inset * 2
    let tileWidth = (contentWidth - gap * 3) / 4
    let root = RadiusNativePageActionsRootView(frame: CGRect(x: 0, y: 0, width: width, height: 400))
    root.onCancel = { [weak self] in self?.dismiss() }
    let stack = NSStackView()
    stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 6
    stack.edgeInsets = NSEdgeInsets(top: inset, left: inset, bottom: inset, right: inset)
    stack.translatesAutoresizingMaskIntoConstraints = false
    let document = RadiusNativeInteractiveView(frame: root.bounds)
    let scroll = NSScrollView(frame: root.bounds)
    scroll.drawsBackground = false; scroll.hasVerticalScroller = true; scroll.autohidesScrollers = true
    scroll.autoresizingMask = [.width, .height]
    root.addSubview(scroll); scroll.documentView = document
    document.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: document.topAnchor), stack.leadingAnchor.constraint(equalTo: document.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: document.trailingAnchor), stack.bottomAnchor.constraint(equalTo: document.bottomAnchor)
    ])
    func button(_ title: String, _ symbol: String, _ action: RadiusNativeSidebarPageAction,
      enabled: Bool = true, surface: RadiusNativeSidebarActionButton.Surface = .plain,
      iconSize: CGFloat = 18, iconWeight: NSFont.Weight = .regular, height: CGFloat = 34) -> RadiusNativeSidebarActionButton {
      let iconOnly = surface == .raised || surface == .tile
      let button = iconOnly ? RadiusNativePageActionTile(frame: .zero) : RadiusNativeSidebarActionButton(frame: .zero)
      button.title = title; button.font = .systemFont(ofSize: 13)
      button.cell?.lineBreakMode = .byTruncatingTail
      button.cell?.wraps = false
      button.image = (symbol.isEmpty ? nil : NSImage(systemSymbolName: symbol, accessibilityDescription: nil))?
        .withSymbolConfiguration(.init(pointSize: iconSize, weight: iconWeight))
      button.image?.size = CGSize(width: iconSize, height: iconSize)
      button.imagePosition = .imageLeading; button.alignment = .left
      button.imageScaling = .scaleProportionallyDown; button.isEnabled = enabled
      button.setAccessibilityLabel(title); button.toolTip = title
      button.update(dark: dark, surface: surface)
      button.focusRingType = iconOnly ? .none : .exterior
      button.target = self; button.action = #selector(pressed(_:))
      callbacks[ObjectIdentifier(button)] = action
      button.translatesAutoresizingMaskIntoConstraints = false
      button.heightAnchor.constraint(equalToConstant: height).isActive = true
      root.register(button)
      return button
    }
    let quick = NSStackView(); quick.orientation = .horizontal; quick.spacing = gap
    // Raised button shadows extend below the row, into its existing spacing.
    quick.clipsToBounds = false
    quick.setAccessibilityIdentifier("radius.page-actions.quick")
    for (title, symbol, action) in [("Share", "square.and.arrow.up", RadiusNativeSidebarPageAction.share),
      ("Copy Link", "link", .copyLink), ("Split", "rectangle.split.2x1", .split),
      (presentation.bookmarkActionBookmarked ? "Edit Bookmark…" : "Bookmark Page…",
        presentation.bookmarkActionBookmarked ? "bookmark.fill" : "bookmark", .bookmark)] {
      // A system rounded bezel compresses to the small native control height.
      // Keep NSButton input/AX behavior but paint the full-height raised tile.
      let enabled = action != .bookmark || (presentation.bookmarkActionVisible && presentation.bookmarkActionEnabled)
      let b = button(title, symbol, action, enabled: enabled, surface: .raised, iconSize: 17, iconWeight: .light, height: 36)
      if action == .bookmark {
        b.setAccessibilityIdentifier("radius.page-actions.bookmark-page")
        b.setAccessibilityValue(presentation.bookmarkActionBookmarked ? "Bookmarked" : "Not bookmarked")
      }
      b.widthAnchor.constraint(equalToConstant: tileWidth).isActive = true
      b.imagePosition = .imageOnly
      b.alignment = .center; quick.addArrangedSubview(b)
    }
    stack.addArrangedSubview(quick)
    stack.setCustomSpacing(10, after: quick)
    let section = RadiusNativePageExtensionsSection()
    section.orientation = .vertical; section.alignment = .leading; section.spacing = 6
    section.setAccessibilityIdentifier("radius.page-actions.extensions-section")
    section.setAccessibilityRole(.group); section.setAccessibilityLabel("Extensions")
    section.widthAnchor.constraint(equalToConstant: contentWidth).isActive = true
    let heading = RadiusNativeTextField(labelWithString: "Extensions")
    heading.font = .systemFont(ofSize: 13, weight: .semibold); heading.textColor = .labelColor
    heading.setAccessibilityIdentifier("radius.page-actions.heading.extensions")
    let manage = button("Manage", "", .manageExtensions, height: 16)
    manage.font = .systemFont(ofSize: 12, weight: .medium)
    manage.update(dark: dark, surface: .text)
    manage.imagePosition = .noImage; manage.alignment = .right
    manage.widthAnchor.constraint(equalToConstant: 54).isActive = true
    manage.setAccessibilityIdentifier("radius.page-actions.manage-extensions")
    manage.setAccessibilityLabel("Manage Extensions…"); manage.toolTip = "Manage Extensions…"
    let header = NSStackView(views: [heading, NSView(), manage])
    header.orientation = .horizontal; header.alignment = .firstBaseline; header.spacing = 8
    header.widthAnchor.constraint(equalToConstant: contentWidth).isActive = true
    section.addArrangedSubview(header)
    section.setManageButton(manage)
    let extensions = NSStackView(); extensions.orientation = .vertical
    extensions.alignment = .leading; extensions.spacing = gap
    extensions.setAccessibilityIdentifier("radius.page-actions.extensions")
    var extensionRow: NSStackView?
    var extensionCount = 0
    func addTile(_ b: RadiusNativeSidebarActionButton) {
      section.observeFocus(of: b)
      if extensionCount % 4 == 0 {
        let row = NSStackView(); row.orientation = .horizontal; row.spacing = gap
        extensions.addArrangedSubview(row); extensionRow = row
      }
      b.widthAnchor.constraint(equalToConstant: tileWidth).isActive = true
      b.imagePosition = .imageOnly; b.alignment = .center
      extensionRow?.addArrangedSubview(b); extensionCount += 1
    }
    for action in presentation.extensionActions.sorted(by: {
      $0.toolbarOrder == $1.toolbarOrder ? $0.extensionId < $1.extensionId : $0.toolbarOrder < $1.toolbarOrder
    }) {
      let title = action.title.isEmpty ? action.accessibilityLabel : action.title
      let b = button(title, "puzzlepiece.extension", .extensionAction(action.extensionId),
        enabled: action.enabled, surface: .tile, iconSize: 24, height: 36)
      b.setAccessibilityIdentifier("radius.page-actions.extension.\(action.extensionId)")
      b.setAccessibilityLabel(action.accessibilityLabel)
      b.setAccessibilityValue(action.badgeText.isEmpty ? (action.popupOpen ? "Popup open" : "Popup closed") : action.badgeText)
      b.toolTip = action.extensionName.isEmpty || title == action.extensionName ? title : "\(action.extensionName) — \(title)"
      if action.iconUrl.utf8.count <= 128_000,
        action.iconUrl.lowercased().hasPrefix("data:image/"),
        let comma = action.iconUrl.firstIndex(of: ","),
        action.iconUrl[..<comma].lowercased().hasSuffix(";base64"),
        let bytes = Data(base64Encoded: String(action.iconUrl[action.iconUrl.index(after: comma)...])),
        bytes.count <= 96_000, let image = NSImage(data: bytes) {
        image.size = CGSize(width: 24, height: 24); image.isTemplate = false; b.image = image
      }
      addTile(b)
    }
    let add = button("Manage Extensions…", "plus", .manageExtensions, surface: .tile, iconSize: 20, height: 36)
    add.setAccessibilityIdentifier("radius.page-actions.add-extension")
    addTile(add)
    section.addArrangedSubview(extensions)
    stack.addArrangedSubview(section)
    if hasSiteControls {
      let heading = RadiusNativeTextField(labelWithString: "This site")
      heading.font = .systemFont(ofSize: 13, weight: .semibold); heading.textColor = .labelColor
      heading.setAccessibilityIdentifier("radius.page-actions.heading.site")
      stack.setCustomSpacing(10, after: section)
      stack.addArrangedSubview(heading)
      let rows = NSStackView(); rows.orientation = .vertical; rows.spacing = 1
      rows.setAccessibilityRole(.group); rows.setAccessibilityLabel("This site")
      for (title, symbol, selectedSymbol, command) in [
        ("Block ads and trackers", "shield", "checkmark.shield", RadiusNativePageSiteControlCommand.toggleAds),
        ("Automatic Picture in Picture", "pip", "pip.fill", .toggleAutoPip)
      ] {
        let row = RadiusNativeSiteControlButton(title: title, symbol: symbol, selectedSymbol: selectedSymbol)
        row.update(dark: dark, surface: .siteControl)
        row.setAccessibilityIdentifier("radius.page-actions.\(command.rawValue)")
        row.target = self; row.action = #selector(pressed(_:))
        row.translatesAutoresizingMaskIntoConstraints = false
        row.widthAnchor.constraint(equalToConstant: contentWidth).isActive = true
        row.heightAnchor.constraint(equalToConstant: RadiusNativePageControlMetrics.rowHeight).isActive = true
        callbacks[ObjectIdentifier(row)] = .siteControl(command)
        root.register(row)
        siteButtons[command] = row
        rows.addArrangedSubview(row)
      }
      stack.addArrangedSubview(rows)
      if let siteControls { updateSiteControls(siteControls) }
    }
    root.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    controller.view = root
    let height = stack.fittingSize.height
    document.frame.size = CGSize(width: width, height: height)
    root.frame.size = CGSize(width: width, height: min(max(120, min(520, maxHeight)), height))
    document.scroll(CGPoint(x: 0, y: max(0, height - root.frame.height)))
    return controller
  }

  func updateSiteControls(_ controls: RadiusNativeSiteControlsState) {
    siteButtons[.toggleAds]?.configure(value: controls.adsBlocked)
    siteButtons[.toggleAutoPip]?.configure(value: controls.autoPip, host: URL(string: siteURL)?.host)
  }

  func dismiss() {
    // Clear state before AppKit/consumer callbacks can reenter or replace us.
    let close = onClose
    onAction = nil; onClose = nil; callbacks.removeAll(); siteButtons.removeAll()
    updateSourceState(open: false); sourceView = nil
    popover.delegate = nil
    popover.close()
    close?()
  }
  func popoverDidClose(_ notification: Notification) {
    guard (notification.object as AnyObject?) === popover else { return }
    updateSourceState(open: false); sourceView = nil
    let close = onClose; onClose = nil; onAction = nil; callbacks.removeAll(); siteButtons.removeAll(); close?()
  }
  private func updateSourceState(open: Bool) {
    (sourceView as? RadiusNativeURLBarActionButton)?.setPageActionsOpen(open)
    (sourceView as? RadiusNativeSidebarActionButton)?.setMenuOpen(open)
  }
  @objc private func pressed(_ sender: NSButton) {
    guard sender.isEnabled, let action = callbacks[ObjectIdentifier(sender)] else { return }
    if case .siteControl = action {
      // Keep the same card alive while the browser writes and reads back its
      // setting. Serialize clicks until updateSiteControls restores availability.
      if sender.window?.firstResponder === sender {
        var parent = sender.superview
        while let view = parent, !(view is RadiusNativePageActionsRootView) { parent = view.superview }
        if let parent { sender.window?.makeFirstResponder(parent) }
      }
      for button in siteButtons.values { button.isEnabled = false }
      onAction?(action)
      return
    }
    let callback = onAction
    dismiss()
    callback?(action)
  }
}
