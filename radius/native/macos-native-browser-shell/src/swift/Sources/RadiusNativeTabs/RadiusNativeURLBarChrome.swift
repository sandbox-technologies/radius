import CoreGraphics
import Foundation

/// Presentation values from production Radius, not system semantic grays.
/// The private flag comes from the pane's explicit off-the-record projection.
struct RadiusNativeURLBarTheme: Equatable, Sendable {
  var dark: Bool = false
  var privateBrowsing: Bool = false
  var pagePopup: Bool = false

  var primary: RadiusNativeRGBA {
    privateBrowsing ? .rgb255(250, 248, 255) : dark ? .rgb255(245, 245, 245) : .rgb255(23, 23, 23)
  }
  var muted: RadiusNativeRGBA {
    privateBrowsing ? .rgb255(214, 207, 244).withAlpha(0.66) : dark ? .rgb255(163, 163, 163) : .rgb255(115, 115, 115)
  }
  var disabled: RadiusNativeRGBA {
    privateBrowsing ? .rgb255(214, 207, 244).withAlpha(0.34) : dark ? .rgb255(82, 82, 82) : .rgb255(163, 163, 163)
  }
  var hover: RadiusNativeRGBA {
    privateBrowsing ? .white.withAlpha(0.09) : dark ? .white.withAlpha(0.08) : .rgb255(15, 23, 42).withAlpha(0.05)
  }
  var chrome: RadiusNativeRGBA {
    if privateBrowsing { return dark ? .rgb255(17, 16, 25).withAlpha(0.54) : .rgb255(20, 19, 28).withAlpha(0.5) }
    return dark ? .rgb255(16, 16, 22).withAlpha(0.48) : .rgb255(252, 252, 251)
  }
  var subtleBorder: RadiusNativeRGBA {
    privateBrowsing ? .rgb255(213, 204, 255).withAlpha(0.14) : dark ? .white.withAlpha(0.08) : .rgb255(15, 23, 42).withAlpha(0.08)
  }
  var badgeBackground: RadiusNativeRGBA { .rgb255(185, 167, 255) }
  var badgeForeground: RadiusNativeRGBA { .rgb255(17, 16, 25) }
}

enum RadiusNativeURLBarActionKind: String, CaseIterable, Sendable {
  case install, bookmark, split, site
  var glyph: RadiusNativeTabChromeGlyph {
    switch self { case .install: .addressDownload; case .bookmark: .addressBookmark; case .split: .addressSplit; case .site: .addressSettings }
  }
  var glyphViewport: CGSize { self == .split ? CGSize(width: 20, height: 20) : CGSize(width: 16, height: 16) }
  func glyphFrame(in bounds: CGRect) -> CGRect {
    // The split toggle shares the navigation controls' 20-point glyph canvas.
    let side = min(glyphViewport.width, glyphViewport.height)
    return CGRect(x: bounds.midX-side/2, y: bounds.midY-side/2, width: side, height: side)
  }
  func strokeWidth(bookmarked: Bool) -> CGFloat {
    switch self { case .install: 2; case .bookmark: bookmarked ? 1.5 : 1.75; case .split: 1.8; case .site: 0 }
  }
}

struct RadiusNativeURLBarVisibility: Equatable, Sendable {
  var sidebar = false
  var pagePopup = false
  var hovered = false
  var focused = false
  var bookmarkPopoverActive = false
  var splitMenuOpen = false
  var siteMenuOpen = false
  var permissionPending = false
  var installAvailable = false
  var editorActive = false
  var hidden = false

  var actionsVisible: Bool {
    !hidden && !editorActive && (pagePopup || sidebar || hovered || focused || bookmarkPopoverActive || splitMenuOpen || siteMenuOpen || permissionPending || installAvailable)
  }
  // A menu/pending affordance keeps the controls visible but does not itself
  // paint the URL hover surface. Production specifically retains bookmark hover.
  var backgroundVisible: Bool { !pagePopup && !hidden && !editorActive && (sidebar || hovered || focused || bookmarkPopoverActive) }
  func hintVisible(shortcutsEnabled: Bool, zoomVisible: Bool) -> Bool {
    !hidden && !editorActive && !actionsVisible && shortcutsEnabled && !zoomVisible
  }
}

struct RadiusNativeURLBarTarget: Hashable, Sendable {
  let tabID: Int
  let cellID: String?
  var identity: String {
    // Distinguish missing/empty cells and delimiters without a browser model.
    "\(tabID):\(cellID.map { "s\($0.utf8.count):\($0)" } ?? "n")"
  }
  func identity(for action: RadiusNativeURLBarActionKind) -> String { identity + ":" + action.rawValue }
}

struct RadiusNativeURLBarBindingIdentity: Sendable {
  private let ownerID: UUID
  private var generation: UInt64 = 0
  private(set) var target: RadiusNativeURLBarTarget?
  init(ownerID: UUID = UUID()) { self.ownerID = ownerID }
  mutating func bind(_ target: RadiusNativeURLBarTarget?) {
    if self.target != target { generation &+= 1 }
    self.target = target
  }
  var identity: String? { target.map { "\(ownerID.uuidString):\($0.identity):\(generation)" } }
}

struct RadiusNativeURLBarActionPaint: Equatable, Sendable {
  let foreground: RadiusNativeRGBA
  let background: RadiusNativeRGBA
  let opacity: CGFloat
  let filled: Bool
  let strokeWidth: CGFloat
  static func resolve(kind: RadiusNativeURLBarActionKind, theme: RadiusNativeURLBarTheme,
                      enabled: Bool, hovered: Bool, menuOpen: Bool, bookmarked: Bool) -> Self {
    let interactive = enabled || menuOpen
    let emphasis = interactive && (hovered || menuOpen || (kind == .bookmark && bookmarked))
    let foreground = kind == .install && !enabled ? theme.muted : !interactive ? theme.disabled : emphasis ? theme.primary : theme.muted
    return .init(foreground: foreground,
      background: interactive && (hovered || menuOpen) ? theme.hover : .clear,
      opacity: kind == .install && !enabled ? 0.6 : 1,
      filled: kind == .site || (kind == .bookmark && bookmarked),
      strokeWidth: kind.strokeWidth(bookmarked: bookmarked))
  }
}
