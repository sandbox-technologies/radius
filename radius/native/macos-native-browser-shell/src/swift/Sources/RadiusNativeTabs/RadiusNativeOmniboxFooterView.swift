import AppKit

/// Discoverable shortcuts backed by the same submit and mode-switch handlers
/// as the field editor. The footer never takes ownership of the query.
final class RadiusNativeOmniboxFooterView: NSView {
  var onSubmit: (() -> Void)?
  var onToggleActions: (() -> Void)?
  private var compact = false
  private let hint = RadiusNativeTextField(labelWithString: "")
  private let primary = RadiusNativeOmniboxFooterButton(frame: .zero)
  private let actions = RadiusNativeOmniboxFooterButton(frame: .zero)
  private let primaryGlass = RadiusNativeGlassEffectView(placement: .overlay, cornerRadius: 14)
  private let actionsGlass = RadiusNativeGlassEffectView(placement: .overlay, cornerRadius: 14)
  private let divider = NSView()

  override init(frame: NSRect) {
    super.init(frame: frame)
    setAccessibilityIdentifier("radius.omnibar.footer")
    divider.setAccessibilityIdentifier("radius.omnibar.footer.divider")
    divider.setAccessibilityHidden(true)
    divider.wantsLayer = true
    addSubview(divider)
    hint.font = .systemFont(ofSize: 11)
    hint.lineBreakMode = .byTruncatingTail
    hint.setAccessibilityElement(false)
    addSubview(hint)
    primaryGlass.identifier = .init("radius.omnibar.footer.submit.glass")
    actionsGlass.identifier = .init("radius.omnibar.footer.actions.glass")
    for glass in [primaryGlass, actionsGlass] {
      glass.effectView.alphaValue = 0.45
      addSubview(glass)
    }
    for button in [primary, actions] {
      button.font = .systemFont(ofSize: 12)
      button.setButtonType(.momentaryChange)
      button.focusRingType = .exterior
      button.target = self
      addSubview(button)
    }
    primary.action = #selector(submit)
    primary.setAccessibilityIdentifier("radius.omnibar.footer.submit")
    actions.action = #selector(toggleActions)
    actions.setAccessibilityIdentifier("radius.omnibar.footer.actions")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }

  func update(primaryTitle: String, enabled: Bool, actionsTitle: String?, hint: String, dark: Bool, compact: Bool = false) {
    self.compact = compact
    primary.configure(title: primaryTitle, keys: ["↵"], dark: dark, enabled: enabled, compact: compact)
    actions.configure(title: actionsTitle ?? "Actions", keys: compact ? ["⌘↵"] : ["⌘", "K"], dark: dark, enabled: true, compact: compact)
    for glass in [primaryGlass, actionsGlass] {
      glass.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    }
    actions.isHidden = actionsTitle == nil
    primaryGlass.isHidden = compact
    actionsGlass.isHidden = compact || actions.isHidden
    self.hint.stringValue = hint
    self.hint.textColor = dark ? .init(white: 0.7, alpha: 1) : .init(white: 0.4, alpha: 1)
    divider.layer?.backgroundColor = (dark ? NSColor.white : .black).withAlphaComponent(0.10).cgColor
    needsLayout = true
  }

  override func layout() {
    super.layout()
    divider.frame = CGRect(x: 8, y: 0, width: max(0, bounds.width - 16), height: 0.5)
    let actionsWidth: CGFloat = actions.isHidden ? 0 : actions.preferredWidth
    let gap: CGFloat = actions.isHidden ? 0 : 6
    let primaryWidth = min(primary.preferredWidth, max(70, bounds.width - actionsWidth - gap - 28))
    if compact {
      let right = bounds.width - 6
      primary.frame = CGRect(x: right - primaryWidth, y: 3, width: primaryWidth, height: 28)
      let width = min(actionsWidth, max(0, primary.frame.minX - 10))
      actions.frame = CGRect(x: primary.frame.minX - width - 4, y: 3, width: width, height: 28)
      hint.isHidden = true
      return
    }
    let right = bounds.width - 14
    actions.frame = CGRect(x: right - actionsWidth, y: 8, width: actionsWidth, height: 28)
    primary.frame = CGRect(x: max(14, right - actionsWidth - gap - primaryWidth),
      y: 8, width: primaryWidth, height: 28)
    primaryGlass.frame = primary.frame
    actionsGlass.frame = actions.frame
    hint.frame = CGRect(x: 20, y: 14, width: max(0, primary.frame.minX - 32), height: 16)
    hint.isHidden = hint.frame.width < 110
  }
  @objc private func submit() { onSubmit?() }
  @objc private func toggleActions() { onToggleActions?() }
}

/// Native button semantics with separate, passive caption and keycap views.
/// The whole glass bubble remains one click target, including its shortcut badge.
private final class RadiusNativeOmniboxFooterButton: RadiusNativeSidebarActionButton {
  private let caption = RadiusNativeTextField(labelWithString: "")
  private var keycaps: [NSView] = []
  private var keyLabels: [RadiusNativeTextField] = []
  private var keysWidth: CGFloat { keyLabels.first?.stringValue == "⌘↵" ? 30 : CGFloat(keycaps.count * 20 - 2) }

  var preferredWidth: CGFloat { min(220, ceil(caption.fittingSize.width) + keysWidth + 28) }

  override init(frame: NSRect) {
    super.init(frame: frame)
    caption.font = .systemFont(ofSize: 12)
    caption.lineBreakMode = .byTruncatingTail
    caption.setAccessibilityHidden(true)
    addSubview(caption)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override func draw(_ dirtyRect: NSRect) {} // Subviews paint the caption and badge.
  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

  func configure(title: String, keys: [String], dark: Bool, enabled: Bool, compact: Bool) {
    self.title = title
    setAccessibilityLabel(title)
    caption.stringValue = title
    if keycaps.count != keys.count {
      keycaps.forEach { $0.removeFromSuperview() }
      keycaps = []; keyLabels = []
      for _ in keys {
        let keycap = NSView()
        keycap.wantsLayer = true
        keycap.layer?.cornerRadius = 4
        keycap.setAccessibilityHidden(true)
        addSubview(keycap)
        let label = RadiusNativeTextField(labelWithString: "")
        label.font = .systemFont(ofSize: 11, weight: .medium)
        label.alignment = .center
        label.setAccessibilityHidden(true)
        keycap.addSubview(label)
        keycaps.append(keycap); keyLabels.append(label)
      }
    }
    isEnabled = enabled
    update(dark: dark, surface: .toolbar)
    let ink = dark ? NSColor(white: 0.9, alpha: 1) : NSColor(white: 0.18, alpha: 1)
    caption.textColor = ink.withAlphaComponent(enabled ? (compact ? 0.72 : 1) : 0.4)
    for (index, key) in keys.enumerated() {
      keyLabels[index].stringValue = key
      keyLabels[index].textColor = ink.withAlphaComponent(enabled ? 0.7 : 0.3)
      let layer = keycaps[index].layer
      layer?.borderWidth = compact ? 1 : 0
      layer?.borderColor = ink.withAlphaComponent(0.18).cgColor
      layer?.backgroundColor = compact ? nil : (dark ? NSColor.white : .black).withAlphaComponent(enabled ? 0.09 : 0.04).cgColor
    }
    needsLayout = true
  }

  override func layout() {
    super.layout()
    layer?.cornerRadius = 14
    let capSize: CGFloat = 18
    let keysX = max(0, bounds.width - 8 - keysWidth)
    let height = ceil(caption.fittingSize.height)
    caption.frame = CGRect(x: 12, y: (bounds.height - height) / 2,
      width: max(0, keysX - 18), height: height)
    for (index, keycap) in keycaps.enumerated() {
      keycap.frame = CGRect(x: keysX + CGFloat(index * 20), y: (bounds.height - capSize) / 2,
        width: keycaps.count == 1 ? keysWidth : capSize, height: capSize)
      let keyLabel = keyLabels[index]
      let keyHeight = ceil(keyLabel.fittingSize.height)
      keyLabel.frame = CGRect(x: 0, y: (capSize - keyHeight) / 2, width: keycap.bounds.width, height: keyHeight)
    }
  }
}
