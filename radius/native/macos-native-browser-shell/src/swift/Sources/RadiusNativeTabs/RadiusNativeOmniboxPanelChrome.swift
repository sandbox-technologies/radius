import CoreGraphics
import Foundation

/// The active production reference is the native omnibar, not SuggestionsDropdown.
/// These values describe host paint only; the existing omnibox session owns input.
struct RadiusNativeOmniboxPanelTheme: Equatable, Sendable {
  let dark: Bool
  var commandPalette = false
  var compactPalette = false
  var headerSearch = false
  var pageColor: RadiusNativeRGBA?
  var actionsAccent: RadiusNativeRGBA? = nil
  var surface: RadiusNativeRGBA {
    if headerSearch {
      let gray = dark ? 0.16 : 0.945
      if let pageColor {
        let wash = dark ? 0.37 : 0.76
        return mix(pageColor, rgba(wash, wash, wash), amount: 0.22)
      }
      return rgba(gray, gray, gray)
    }
    return dark ? rgba(0.12, 0.11, 0.16) : commandPalette ? rgba(0.98, 0.97, 0.985) : .white
  }
  func usesGlass(reduceTransparency: Bool, increasedContrast: Bool) -> Bool {
    commandPalette && !reduceTransparency && !increasedContrast
  }
  var glassTint: RadiusNativeRGBA { surface.withAlpha(dark ? 0.18 : 0.12) }
  func paletteRowBackground(accent: RadiusNativeRGBA, selected: Bool,
    reduceTransparency: Bool, increasedContrast: Bool) -> RadiusNativeRGBA {
    let color = RadiusNativeActionColor.resolve(accent)
    let ink = dark ? mix(color, .white, amount: 0.48) : color
    let opacity = selected ? (dark ? 0.24 : 0.13) : (dark ? 0.12 : 0.07)
    if usesGlass(reduceTransparency: reduceTransparency, increasedContrast: increasedContrast) {
      return ink.withAlpha(opacity)
    }
    return mix(surface, ink, amount: increasedContrast ? 0.25 : opacity).withAlpha(1)
  }

  var primary: RadiusNativeRGBA { dark ? rgba(0.94, 0.91, 0.99) : rgba(0.09, 0.09, 0.09) }
  var lens: RadiusNativeRGBA { dark ? rgba(0.70, 0.66, 0.80) : rgba(0.46, 0.46, 0.46) }
  var scopeSeparator: RadiusNativeRGBA {
    dark ? rgba(0.55, 0.50, 0.66, 0.62) : rgba(0.64, 0.64, 0.64, 0.55)
  }
  func inputDivider(increasedContrast: Bool = false) -> RadiusNativeRGBA {
    let gray = increasedContrast ? (dark ? 0.65 : 0.50) : (dark ? 0.36 : 0.76)
    return rgba(gray, gray, gray)
  }
  func selectedRowForeground(increasedContrast: Bool = false) -> RadiusNativeRGBA {
    let gray = increasedContrast ? (dark ? 0.95 : 0.08) : (dark ? 0.82 : 0.24)
    return rgba(gray, gray, gray)
  }
  func selectedRowDetail(increasedContrast: Bool = false) -> RadiusNativeRGBA {
    if increasedContrast { return selectedRowForeground(increasedContrast: true) }
    let gray = dark ? 0.76 : 0.28
    return rgba(gray, gray, gray)
  }
  var selectedIconTile: RadiusNativeRGBA {
    dark ? rgba(0.70, 0.70, 0.70, 0.14) : rgba(0.50, 0.50, 0.50, 0.10)
  }
  var shadow: RadiusNativeRGBA {
    actionsAccent?.withAlpha(dark ? 0.44 : 0.32)
      ?? .black.withAlpha(commandPalette ? 0.28 : dark ? 0.30 : 0.08)
  }
  var cornerRadius: CGFloat { headerSearch || compactPalette ? Self.compactRadius : commandPalette ? Self.paletteRadius : Self.radius }
  static let paletteRadius: CGFloat = 20
  static let shadowOffset = CGSize(width: 0, height: -11)
  static let shadowBlur: CGFloat = 18
  static let radius: CGFloat = 18
  static let compactRadius: CGFloat = 12
  static let revealDuration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000

  func submitPaint(accent: RadiusNativeRGBA, enabled: Bool) -> RadiusNativeOmniboxSubmitPaint {
    let background = enabled ? mix(accent, .black, amount: 0.18)
      : mix(accent, dark ? rgba(0.16, 0.15, 0.20) : .white, amount: dark ? 0.54 : 0.56)
    return .init(background: background, label: .white.withAlpha(enabled ? 1 : 0.62),
      returnGlyph: .white.withAlpha(enabled ? 0.72 : 0.46))
  }
  private func rgba(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> RadiusNativeRGBA {
    .init(red: r, green: g, blue: b, alpha: a)
  }
  // Production's native MixColors linearly interpolates straight sRGB channels,
  // including alpha. It is not the CSS premultiplied color-mix helper.
  private func mix(_ a: RadiusNativeRGBA, _ b: RadiusNativeRGBA, amount: Double) -> RadiusNativeRGBA {
    .init(red: a.red*(1-amount)+b.red*amount, green: a.green*(1-amount)+b.green*amount,
      blue: a.blue*(1-amount)+b.blue*amount, alpha: a.alpha*(1-amount)+b.alpha*amount)
  }
}

struct RadiusNativeOmniboxSubmitPaint: Equatable, Sendable {
  let background: RadiusNativeRGBA
  let label: RadiusNativeRGBA
  let returnGlyph: RadiusNativeRGBA
}

struct RadiusNativeOmniboxPanelLayout: Equatable, Sendable {
  static let paletteRowCornerRadius: CGFloat = 8
  static let sideInset: CGFloat = 24
  static let bottomInset: CGFloat = 64
  static let rowsTop: CGFloat = 58
  static let rowHeight: CGFloat = 36
  static let rowPitch: CGFloat = 41
  static let commandRowHeight: CGFloat = 28
  static let paletteRowHeight: CGFloat = 36
  static let paletteRowPitch: CGFloat = 38
  // Helium compact omnibox, in logical points. The frame surrounds the
  // location field while the input and result content retain their columns.
  static let headerHorizontalOutset: CGFloat = 7
  static let headerTopOutset: CGFloat = 3
  static let headerFieldHeight: CGFloat = 28
  static let headerListInset: CGFloat = 4
  static let headerRowHeight: CGFloat = 28
  static let headerRowPitch: CGFloat = headerRowHeight + 2
  static let headerSearchListTop = headerTopOutset + headerFieldHeight + 2
  static let preferredSearchWidth: CGFloat = 400
  static let compactInset: CGFloat = 4
  static let compactFieldHeight: CGFloat = 30
  static let compactInputHeight = compactFieldHeight + 2 * compactInset
  static let compactInputInset: CGFloat = 9
  static let paletteListTop: CGFloat = 58
  static let commandFooterHeight: CGFloat = 34
  static let paletteFooterHeight: CGFloat = 44
  static let maximumRows = 8
  let cardInParent: CGRect
  let paintInParent: CGRect
  let cardInPaint: CGRect

  init?(anchor: CGRect, suggestionCount: Int, headerSearch: Bool = false, emptyInput: Bool = false, parentIsFlipped: Bool = true, commandPalette: Bool = false,
    compactCommands: Bool = false, webResultRows: Bool = false, commandFooter: Bool = false, groupedListHeight: CGFloat? = nil) {
    guard Self.valid(anchor) else { return nil }
    let maxHeight = anchor.height > 0 ? max(96, anchor.height) : 456
    let height: CGFloat
    if headerSearch {
      let count = min(Self.maximumRows, max(0, suggestionCount))
      if count == 0 {
        let bottomInset = emptyInput ? Self.headerTopOutset : 0
        height = Self.headerTopOutset + Self.headerFieldHeight + bottomInset
      } else {
        height = Self.headerSearchListTop + CGFloat(count - 1) * Self.headerRowPitch + Self.headerRowHeight + Self.headerListInset
      }
    } else if compactCommands && webResultRows {
      let count = min(Self.maximumRows, max(0, suggestionCount))
      height = Self.compactInputHeight + (count > 0
        ? CGFloat(count - 1) * Self.headerRowPitch + Self.headerRowHeight + Self.compactInset : 0)
    } else if compactCommands {
      let rows = groupedListHeight ?? CGFloat(suggestionCount) * Self.commandRowHeight
      height = Self.compactInputHeight + (rows > 0 ? min(rows, 10 * Self.commandRowHeight) + Self.compactInset : 0)
    } else if let groupedListHeight {
      let maxListHeight = CGFloat(Self.maximumRows) * Self.paletteRowPitch + 48
      height = Self.paletteHeight(suggestionCount: 0) + min(maxListHeight, groupedListHeight)
    } else {
      height = commandPalette ? Self.paletteHeight(suggestionCount: suggestionCount) : Self.height(suggestionCount: suggestionCount)
    }
    let card = CGRect(x: anchor.minX, y: anchor.minY, width: headerSearch || compactCommands ? anchor.width : max(320, anchor.width), height: min(maxHeight, height + (commandFooter ? Self.commandFooterHeight : 0)))
    // This view is flipped, but an independent AppKit host need not be. Keep
    // the interactive card in the supplied parent coordinates in either case.
    let paint = CGRect(x: card.minX-Self.sideInset, y: card.minY-(parentIsFlipped ? 0 : Self.bottomInset),
      width: card.width+Self.sideInset*2, height: card.height+Self.bottomInset)
    guard Self.valid(paint) else { return nil }
    cardInParent = card; paintInParent = paint
    cardInPaint = CGRect(x: Self.sideInset, y: 0, width: card.width, height: card.height)
  }

  static func height(suggestionCount: Int) -> CGFloat {
    let count = min(maximumRows, max(0, suggestionCount))
    return count == 0 ? 14+31+42+12 : rowsTop+CGFloat(count-1)*rowPitch+rowHeight+42+12
  }

  static func paletteHeight(suggestionCount: Int) -> CGFloat {
    paletteListTop + CGFloat(min(maximumRows, max(0, suggestionCount))) * paletteRowPitch + paletteFooterHeight + 8
  }
  static func valid(_ rect: CGRect) -> Bool {
    rect.origin.x.isFinite && rect.origin.y.isFinite && rect.size.width.isFinite && rect.size.height.isFinite
      && rect.maxX.isFinite && rect.maxY.isFinite && rect.size.width >= 0 && rect.size.height >= 0
  }
  static func card(inPaintBounds bounds: CGRect) -> CGRect {
    CGRect(x: bounds.minX+sideInset, y: bounds.minY,
      width: max(0, bounds.width-sideInset*2), height: max(0, bounds.height-bottomInset))
  }
  static func scopeWidth(measured: CGFloat, cardWidth: CGFloat) -> CGFloat {
    guard measured.isFinite, cardWidth.isFinite, measured > 0 else { return 0 }
    let available = max(80, cardWidth-60), minimumInput = min(220, available*0.45)
    let maximum = max(40, min(340, available-minimumInput-1-12-14))
    return min(max(40, ceil(measured)+4), maximum)
  }
  static func textField(cardWidth: CGFloat, scopeWidth: CGFloat, actionsMode: Bool = false) -> CGRect {
    let x = scopeWidth > 0 ? 46+scopeWidth+(actionsMode ? 10 : 27) : 46
    return CGRect(x: x, y: 20, width: max(48, cardWidth-x-14), height: 26)
  }
  static func listHeight(suggestionCount: Int) -> CGFloat {
    let count = min(maximumRows, max(0, suggestionCount))
    return count == 0 ? 0 : CGFloat(count-1)*rowPitch+rowHeight
  }
  static func listViewport(cardBounds: CGRect, suggestionCount: Int) -> CGRect {
    CGRect(x: 8, y: rowsTop, width: max(0, cardBounds.width-16),
      height: min(listHeight(suggestionCount: suggestionCount), max(0, cardBounds.height-rowsTop-54)))
  }
  static func submitButton(cardBounds: CGRect) -> CGRect {
    CGRect(x: max(16, cardBounds.width-116), y: max(50, cardBounds.height-45), width: 100, height: 32)
  }
}

enum RadiusNativeOmniboxPanelPath {
  static func rounded(_ frame: CGRect, radius: CGFloat) -> CGPath {
    guard RadiusNativeOmniboxPanelLayout.valid(frame), !frame.isEmpty, radius.isFinite else { return CGMutablePath() }
    let radius = max(0, min(radius, min(frame.width, frame.height)/2))
    return CGPath(roundedRect: frame, cornerWidth: radius, cornerHeight: radius, transform: nil)
  }
}

/// Finite animation callbacks cannot reveal a closed, replaced or reanchored panel.
struct RadiusNativeOmniboxRevealFence: Sendable {
  private var generation: UInt64 = 0
  private(set) var isRevealing = false
  mutating func begin() -> UInt64 { generation &+= 1; isRevealing = true; return generation }
  mutating func cancel() { generation &+= 1; isRevealing = false }
  mutating func complete(_ token: UInt64) -> Bool {
    guard generation == token, isRevealing else { return false }
    isRevealing = false; return true
  }
}
