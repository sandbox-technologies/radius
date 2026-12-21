import Foundation
import ElectronBrowser

/// Feature data is supplied explicitly by native product services. These values
/// cannot replace the engine's tab identity, order, URL, pin or split membership.
public struct RadiusNativeHoverItem: Equatable, Sendable {
  public let title: String
  public let subtitle: String
  public let symbolName: String?
  public let subtitleIcon: String?
  public let additions: Int
  public let deletions: Int
  public let previewDataUri: String?

  public init(title: String, subtitle: String, symbolName: String? = nil,
              subtitleIcon: String? = nil, additions: Int = 0, deletions: Int = 0,
              previewDataUri: String? = nil) {
    self.title = String(title.prefix(1_000))
    self.subtitle = String(subtitle.prefix(1_000))
    self.symbolName = symbolName.map { String($0.prefix(160)) }
    self.subtitleIcon = subtitleIcon.map { String($0.prefix(160)) }
    self.additions = max(0, additions); self.deletions = max(0, deletions)
    self.previewDataUri = RadiusNativeTabHoverPreview.validatedDataURI(previewDataUri)
  }
}

public struct RadiusNativeHoverContext: Equatable, Sendable {
  public let tabID: Int32
  public let observation: NativeBrowserWindowObservation
  /// Engine slot order, including all members of the hovered split.
  public let previewTabIDs: [Int32]
}

public struct RadiusNativeHoverDetails: Equatable, Sendable {
  public let items: [Int32: RadiusNativeHoverItem]
  public let bookmarkFilled: Bool
  public let showBookmarkAction: Bool

  /// Every preview ID must have a feature-specific row. This prevents silently
  /// replacing chat branch, file-path or diff-count presentation with generic URLs.
  public init(items: [Int32: RadiusNativeHoverItem], bookmarkFilled: Bool,
              showBookmarkAction: Bool) {
    self.items = items; self.bookmarkFilled = bookmarkFilled
    self.showBookmarkAction = showBookmarkAction
  }
}

public enum RadiusNativeHoverAction: Equatable, Sendable {
  case setPinned(Bool)
  case toggleBookmark
  case splitWithActiveOrNewTab
  case openChat
  case showSplitMenu(anchorInScreen: CGRect)
}

/// Required composition boundary; there is no renderer fallback or successful
/// default. Providers must query/apply the operation or throw. Mutations must
/// preserve the supplied shown identity/revisions, never restamp stale actions.
public struct RadiusNativeHoverServices {
  public let prepare: @MainActor (RadiusNativeHoverContext) async throws -> RadiusNativeHoverDetails
  public let perform: @MainActor (RadiusNativeHoverAction, RadiusNativeHoverContext) async throws -> Void

  public init(
    prepare: @escaping @MainActor (RadiusNativeHoverContext) async throws -> RadiusNativeHoverDetails,
    perform: @escaping @MainActor (RadiusNativeHoverAction, RadiusNativeHoverContext) async throws -> Void
  ) {
    self.prepare = prepare; self.perform = perform
  }
}

enum RadiusNativeHoverError: Error, Equatable {
  case invalidSource
  case incompleteFeatureData
  case presentationFailed
}

struct RadiusNativeHoverSource: Equatable {
  let context: RadiusNativeHoverContext
  let anchor: CGRect
  let envelope: RadiusNativeShellIntentEnvelope

  static func make(tabID: Int32, observation: NativeBrowserWindowObservation,
                   anchor: CGRect, envelope: RadiusNativeShellIntentEnvelope) throws -> Self {
    guard observation.catalog.tabs.contains(where: { $0.webContentsID == tabID }),
          anchor.width > 0, anchor.height > 0,
          [anchor.minX, anchor.minY, anchor.maxX, anchor.maxY].allSatisfy(\.isFinite),
          let slot = observation.layout.slots.first(where: { slot in
            var nodes = [slot.rootNodeIndex]
            while let index = nodes.popLast() {
              let node = observation.layout.nodes[index]
              if node.webContentsID == tabID { return true }
              nodes.append(contentsOf: node.children.map(\.nodeIndex))
            }
            return false
          }) else { throw RadiusNativeHoverError.invalidSource }
    var ids: [Int32] = [], nodes = [slot.rootNodeIndex]
    while let index = nodes.popLast() {
      let node = observation.layout.nodes[index]
      if let id = node.webContentsID { ids.append(id) }
      nodes.append(contentsOf: node.children.reversed().map(\.nodeIndex))
    }
    guard !ids.isEmpty, ids.count <= 32 else { throw RadiusNativeHoverError.invalidSource }
    return .init(context: .init(tabID: tabID, observation: observation, previewTabIDs: ids),
      anchor: anchor, envelope: envelope)
  }

  func request(details: RadiusNativeHoverDetails) throws -> RadiusNativeTabHoverCardRequest {
    let catalog = Dictionary(uniqueKeysWithValues: context.observation.catalog.tabs.map { ($0.webContentsID, $0) })
    guard let source = catalog[context.tabID],
          Set(details.items.keys) == Set(context.previewTabIDs) else {
      throw RadiusNativeHoverError.incompleteFeatureData
    }
    let items = try context.previewTabIDs.map { id -> RadiusNativeTabHoverCardPreviewItem in
      guard let tab = catalog[id], let item = details.items[id] else {
        throw RadiusNativeHoverError.incompleteFeatureData
      }
      return .init(title: item.title, url: tab.url, host: item.subtitle,
        symbolName: item.symbolName, hostIconName: item.subtitleIcon,
        diffStats: item.additions > 0 || item.deletions > 0
          ? .init(additions: item.additions, deletions: item.deletions) : nil)
    }
    let first = details.items[context.tabID]!
    let panes = previewPanes(details: details)
    let pinned = source.flags.contains(.pinned)
    // Match the sidebar tile presenter: the right-hand card starts at the
    // tile's bottom edge. Keep `anchor` unchanged for hover identity checks.
    let presentationAnchor = anchor.offsetBy(dx: 0, dy: pinned ? anchor.height : 0)
    return .init(anchorRect: .init(x: presentationAnchor.minX, y: presentationAnchor.minY,
      width: presentationAnchor.width, height: presentationAnchor.height),
      coordinateSpace: "view", title: first.title, url: source.url, host: first.subtitle,
      faviconDataUri: nil, items: items, pinned: pinned,
      showBookmarkAction: details.showBookmarkAction,
      bookmarkFilled: details.bookmarkFilled, placement: "right",
      previewDataUri: panes == nil ? first.previewDataUri : nil, previewPanes: panes)
  }

  private func previewPanes(details: RadiusNativeHoverDetails) -> [RadiusNativeTabHoverPreviewPane]? {
    guard context.previewTabIDs.count > 1 else { return nil }
    let layout = context.observation.layout
    func visit(_ index: Int, _ rect: CGRect, _ panes: inout [RadiusNativeTabHoverPreviewPane]) {
      let node = layout.nodes[index]
      if let id = node.webContentsID, let item = details.items[id] {
        panes.append(.init(tabId: Int(id), title: item.title,
          rect: .init(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height),
          previewDataUri: item.previewDataUri))
        return
      }
      let weights = node.children.map { $0.size ?? 1 }
      let maximum = weights.max() ?? 1
      let normalized = weights.map { $0 / maximum }
      let total = normalized.reduce(0, +)
      var offset = 0.0
      for (child, weight) in zip(node.children, normalized) {
        let fraction = weight / total
        let childRect = node.kind == .horizontal
          ? CGRect(x: rect.minX + offset * rect.width, y: rect.minY,
              width: fraction * rect.width, height: rect.height)
          : CGRect(x: rect.minX, y: rect.minY + offset * rect.height,
              width: rect.width, height: fraction * rect.height)
        visit(child.nodeIndex, childRect, &panes)
        offset += fraction
      }
    }
    for slot in layout.slots {
      var panes: [RadiusNativeTabHoverPreviewPane] = []
      visit(slot.rootNodeIndex, CGRect(x: 0, y: 0, width: 1, height: 1), &panes)
      if panes.contains(where: { $0.tabId == Int(context.tabID) }) { return panes }
    }
    return nil
  }
}
