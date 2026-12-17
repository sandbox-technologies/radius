import AppKit
import QuartzCore
import RadiusPaneKit

/// A singleton can split in all four directions with a new-tab companion, not a
/// self-move. This is presentation only: the placeholder has no browser ID.
struct RadiusNativeSingletonSplit: Equatable {
  let source: Int
  let zone: PaneDropZone
  let layoutRevision: UInt64
  let bounds: CGRect
  let sourceFrame: CGRect
  let companionFrame: CGRect

  var sourceFirst: Bool { zone == .left || zone == .top }
  var companionZone: PaneDropZone {
    switch zone {
    case .left: return .right
    case .right: return .left
    case .top: return .bottom
    case .bottom: return .top
    case .center: preconditionFailure("A singleton split must have a direction")
    }
  }
  var command: RadiusNativeSplitMenuAction {
    switch zone {
    case .left: return .addRightSplit
    case .right: return .addLeftSplit
    case .top: return .addDownSplit
    case .bottom: return .addUpSplit
    case .center: preconditionFailure("A singleton split must have a direction")
    }
  }

  /// Only the requested source + one new companion, at the previewed geometry,
  /// can replace this presentation. An unrelated layout is not a drop receipt.
  @MainActor func accepts(_ next: RadiusNativePaneDragPresenter.Configuration) -> Bool {
    guard next.bounds == bounds, next.projection.snapshot.revision > layoutRevision,
      case .split(_, let axis, let children, _) = next.projection.snapshot.root,
      children.count == 2, children.allSatisfy({ $0.paneIDs.count == 1 }),
      axis == ((zone == .top || zone == .bottom) ? .vertical : .horizontal) else { return false }
    let ids = next.projection.snapshot.root.paneIDs
    let sourceID = ids[sourceFirst ? 0 : 1], companionID = ids[sourceFirst ? 1 : 0]
    guard next.projection.tabIDsByPaneID[sourceID] == source,
      next.projection.tabIDsByPaneID[companionID] != source else { return false }
    func close(_ actual: CGRect?, _ expected: CGRect) -> Bool {
      guard let actual else { return false }
      return abs(actual.minX - expected.minX) <= 1 && abs(actual.minY - expected.minY) <= 1
        && abs(actual.width - expected.width) <= 1 && abs(actual.height - expected.height) <= 1
    }
    return close(next.panes[sourceID], sourceFrame) && close(next.panes[companionID], companionFrame)
  }

  @MainActor static func resolve(source: Int, projection: RadiusNativePaneKitAdapter.Projection,
    bounds: CGRect, point: CGPoint, previous: Self?) -> Self? {
    guard case .pane(let id) = projection.snapshot.root,
      projection.tabIDsByPaneID[id] == source, point.x.isFinite, point.y.isFinite,
      bounds.contains(point) else { return nil }
    // The same split sectors as a sidebar tab dropped on another page.
    guard let zone = PaneDragSession.edgeZone(at: point, in: bounds,
      previous: previous?.bounds == bounds ? previous?.zone : nil) else { return nil }
    let opposite: PaneDropZone = zone == .left ? .right : zone == .right ? .left : zone == .top ? .bottom : .top
    let companion = "new-tab-companion-\(id)"
    guard let snapshot = try? PanePreview.inserting(companion, beside: id,
      zone: opposite, in: projection.snapshot),
      let frames = try? RadiusNativePaneDragPresenter.previewFrames(snapshot, in: bounds),
      let sourceFrame = frames[id], let companionFrame = frames[companion] else { return nil }
    return .init(source: source, zone: zone, layoutRevision: projection.snapshot.revision,
      bounds: bounds, sourceFrame: sourceFrame, companionFrame: companionFrame)
  }
}

/// Only the companion is AppKit content. The source remains a full-resolution
/// native compositor surface; no drag-card thumbnail is enlarged over it.
@MainActor final class RadiusNativeSingletonSplitPreview: NSView {
  private let companion = RadiusNativeBlankPageView(frame: .zero)
  private let companionCard = RadiusNativeSingletonPreviewCard(frame: .zero)
  let sourceHeader = RadiusNativeSplitTitleHeader(frame: .zero)
  let companionHeader = RadiusNativeSplitTitleHeader(frame: .zero)
  private(set) var placement: RadiusNativeSingletonSplit?
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    companionCard.wantsLayer = true
    companionCard.layer?.cornerRadius = RadiusNativePageCorners.radius
    companionCard.layer?.masksToBounds = true
    companionCard.addSubview(companion)
    companionCard.addSubview(companionHeader)
    addSubview(companionCard)
    addSubview(sourceHeader)
    identifier = .init("radius.singleton-split-preview")
    setAccessibilityIdentifier("radius.singleton-split-preview")
    setAccessibilityHidden(true)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func show(_ next: RadiusNativeSingletonSplit?, in root: NSView, dark: Bool, accent: NSColor,
    sourceTab: RadiusNativeTab? = nil) {
    guard let next else { placement = nil; removeFromSuperview(); return }
    let changed = placement != next
    placement = next
    appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    frame = next.bounds
    if superview !== root { root.addSubview(self, positioned: .above, relativeTo: nil) }
    // The pane-title miniature is owned by the drag chrome at 10000.
    // This page projection must stay underneath that sole pointer artifact.
    layer?.zPosition = 9999
    // Title drags already carry their source header on the retained pane.
    // Only sidebar drags supply a tab for this overlay to render.
    sourceHeader.isHidden = sourceTab == nil
    if let sourceTab {
      sourceHeader.update(tab: sourceTab, cellId: "preview-source", dark: dark,
        splitEnabled: true, closeEnabled: true)
    }
    guard changed else { return }
    companionHeader.update(tab: .init(tabId: 0, title: "New Chat"),
      cellId: "preview-companion", dark: dark, splitEnabled: true, closeEnabled: true)
    companionCard.layer?.backgroundColor = (dark
      ? NSColor(srgbRed: 0.13, green: 0.13, blue: 0.14, alpha: 1) : NSColor.windowBackgroundColor).cgColor
    companion.update(dark: dark, emptyWindow: false)
    presentCompanion(frame: next.companionFrame)
    presentSource(frame: next.sourceFrame)
  }
  static func viewport(in pane: CGRect) -> CGRect {
    let content = pane.insetBy(dx: RadiusNativeSplitPaneChromeGeometry.cellBorderWidth,
      dy: RadiusNativeSplitPaneChromeGeometry.cellBorderWidth)
    let height = RadiusNativeBrowserGeometryEngine.addressBarHeight
      + 2 * RadiusNativeBrowserGeometryEngine.toolbarVerticalInset + RadiusNativeBrowserGeometryEngine.toolbarBorderHeight
    return .init(x: content.minX, y: content.minY + height, width: max(1, content.width),
      height: max(1, content.height - height))
  }
  func presentSource(frame: CGRect) {
    sourceHeader.frame = RadiusNativeSplitTitleHeaderGeometry.frame(in: frame)
      .offsetBy(dx: -self.frame.minX, dy: -self.frame.minY)
    sourceHeader.layoutSubtreeIfNeeded()
  }
  func presentCompanion(frame: CGRect) {
    companionCard.frame = frame.offsetBy(dx: -self.frame.minX, dy: -self.frame.minY)
    companion.frame = Self.viewport(in: companionCard.bounds)
    companionHeader.frame = RadiusNativeSplitTitleHeaderGeometry.frame(in: companionCard.bounds)
    companionHeader.layoutSubtreeIfNeeded()
    companion.layoutSubtreeIfNeeded()
  }
  func reset() { placement = nil; removeFromSuperview() }
}

private final class RadiusNativeSingletonPreviewCard: NSView {
  override var isFlipped: Bool { true }
}
