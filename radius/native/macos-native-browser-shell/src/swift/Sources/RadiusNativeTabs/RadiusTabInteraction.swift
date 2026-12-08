import CoreGraphics
import Foundation

public enum RadiusTabDragDomain: String, Codable, Equatable, Sendable {
  case group
  case normal
  case pinned
}

public enum RadiusTabDragPhase: String, Codable, Equatable, Sendable {
  case idle
  case pressed
  case reordering
  case settling
  case cancelled
}

public struct RadiusTabDragTarget: Equatable, Sendable {
  public let itemID: String
  public let index: Int
  public let groupId: String?
  public let domain: RadiusTabDragDomain
}

public enum RadiusTabDropPosition: String, Equatable, Sendable {
  case before
  case after
}

public struct RadiusResolvedTabDrop: Equatable, Sendable {
  public let targetItem: RadiusTabPresentationItem
  public let index: Int
  public let targetGroupId: String?
  public let targetGroupTabIndex: Int?
  public let targetPinned: Bool
  public let targetPinnedIndex: Int?
  public let targetPosition: RadiusTabDropPosition
}

public struct RadiusResolvedGroupDrop: Equatable, Sendable {
  public let targetItem: RadiusTabPresentationItem?
  public let index: Int
  public let targetPinned: Bool
  public let targetSectionIndex: Int
}

private struct RadiusTabReorderBlock {
  let id: String
  let representative: RadiusTabPresentationItem
  let items: [RadiusTabPresentationItem]
  let frame: CGRect

  var orderSize: Int { max(1, representative.tabIds.count) }
}

/// Radius group dragging operates on the normal sidebar's structural blocks:
/// a group is one block, and every ungrouped split/tab slot is one block. The
/// group's child rows are retained only as visual members of their header.
private func radiusGroupDragBlocks(
  items: [RadiusTabPresentationItem]
) -> [RadiusTabReorderBlock] {
  var visitedGroupIds = Set<String>()
  var blocks: [RadiusTabReorderBlock] = []
  for item in items {
    if item.kind == .groupHeader, let groupId = item.groupId {
      guard visitedGroupIds.insert(groupId).inserted else { continue }
      let members = items.filter { $0.groupId == groupId }
      guard let first = members.first else { continue }
      let frame = members.dropFirst().reduce(first.frame) { partial, member in
        partial.union(member.frame)
      }
      blocks.append(RadiusTabReorderBlock(
        id: item.id,
        representative: item,
        items: members,
        frame: frame
      ))
      continue
    }
    if item.kind == .tab, item.groupId == nil {
      blocks.append(RadiusTabReorderBlock(
        id: item.id,
        representative: item,
        items: [item],
        frame: item.frame
      ))
    }
  }
  return blocks
}

/// Pure drop resolution shared by runtime behavior and unit tests. It turns a
/// pointer release into model-relative indices without mutating native state.
public enum RadiusTabDropResolver {
  public static func tabDrop(
    source: RadiusTabPresentationItem,
    point: CGPoint,
    state: RadiusNativeBrowserShellState,
    items: [RadiusTabPresentationItem],
    projectsHeaderTop: CGFloat,
    projectsBoundaryMaxY: CGFloat,
    acceptedTargetItemID: String? = nil
  ) -> RadiusResolvedTabDrop? {
    let inPinnedTileBand = point.y < projectsHeaderTop
    let inProjectsBand = point.y >= projectsHeaderTop && point.y < projectsBoundaryMaxY
    let collapsedHeader = items.first { candidate in
      candidate.kind == .groupHeader &&
        candidate.collapsed &&
        candidate.id != source.id &&
        candidate.frame.insetBy(dx: -4, dy: -4).contains(point)
    }
    let candidates: [RadiusTabPresentationItem]
    if let collapsedHeader {
      candidates = [collapsedHeader]
    } else if inPinnedTileBand {
      candidates = items.filter { $0.kind == .pinnedTab }
    } else if inProjectsBand {
      candidates = items.filter {
        $0.pinned && ($0.kind == .tab || $0.kind == .groupHeader)
      }
    } else {
      candidates = items.filter {
        !$0.pinned && ($0.kind == .tab || $0.kind == .groupHeader)
      }
    }

    let acceptedTarget = acceptedTargetItemID.flatMap { acceptedTargetItemID in
      candidates.first(where: { $0.id == acceptedTargetItemID })
    }
    let target = acceptedTarget ?? candidates.min { left, right in
      distance(from: point, to: left.frame, grid: inPinnedTileBand) <
        distance(from: point, to: right.frame, grid: inPinnedTileBand)
    } ?? items.first(where: { $0.id == source.id })
    guard let target else { return nil }

    let after = inPinnedTileBand ? point.x > target.frame.midX : point.y > target.frame.midY
    let targetPosition: RadiusTabDropPosition = after ? .after : .before
    let targetGroup = target.groupId.flatMap { groupId in
      state.tabGroups.first(where: { $0.id == groupId })
    }
    guard let targetTabId = preferredTabId(for: target, activeTabId: state.activeTabId)
      ?? source.tabIds.first else { return nil }
    let targetTabIndex = state.tabs.firstIndex(where: { $0.tabId == targetTabId })
      ?? state.tabs.count
    let index = min(state.tabs.count, max(0, targetTabIndex + (after ? 1 : 0)))
    let targetGroupTabIndex = targetGroup.map { group in
      let memberIndex = group.tabIds.firstIndex(of: targetTabId) ?? group.tabIds.count
      return min(group.tabIds.count, memberIndex + (after ? 1 : 0))
    }
    let pinnedCandidates = items.filter { $0.kind == .pinnedTab && $0.id != source.id }
    let targetPinnedIndex = inPinnedTileBand
      ? min(
          pinnedCandidates.count,
          (pinnedCandidates.firstIndex(where: { $0.id == target.id }) ?? pinnedCandidates.count)
            + (after ? 1 : 0)
        )
      : nil

    return RadiusResolvedTabDrop(
      targetItem: target,
      index: index,
      targetGroupId: targetGroup?.id,
      targetGroupTabIndex: targetGroupTabIndex,
      targetPinned: targetGroup?.pinned ?? (target.kind == .pinnedTab || inPinnedTileBand),
      targetPinnedIndex: targetPinnedIndex,
      targetPosition: targetPosition
    )
  }

  public static func groupDrop(
    source: RadiusTabPresentationItem,
    point: CGPoint,
    state: RadiusNativeBrowserShellState,
    items: [RadiusTabPresentationItem],
    projectsBoundaryMaxY: CGFloat,
    acceptedTargetItemID: String? = nil
  ) -> RadiusResolvedGroupDrop? {
    let targetPinned = point.y < projectsBoundaryMaxY
    let allBlocks = radiusGroupDragBlocks(items: items)
    let targetBlocks = allBlocks.filter { $0.representative.pinned == targetPinned }
    let acceptedTarget = acceptedTargetItemID.flatMap { acceptedTargetItemID in
      targetBlocks.first(where: { $0.id == acceptedTargetItemID })
    }
    let targetBlock = acceptedTarget ?? targetBlocks.min {
      distance(from: point, to: $0.frame, grid: false) <
        distance(from: point, to: $1.frame, grid: false)
    }
    let target = targetBlock?.representative
    let sourceBlockPosition = allBlocks.firstIndex(where: { $0.id == source.id })
    let targetBlockPosition = targetBlock.flatMap { selected in
      allBlocks.firstIndex(where: { $0.id == selected.id })
    }
    let after: Bool
    if target?.id == source.id {
      after = point.y > source.frame.midY
    } else if let sourceBlockPosition, let targetBlockPosition {
      after = sourceBlockPosition < targetBlockPosition
    } else {
      after = targetBlock.map { point.y > $0.frame.midY } ?? false
    }

    let insertionBlocks = targetBlocks.filter { $0.id != source.id }
    let insertionBoundary: Int
    if target?.id == source.id,
       let originalSourcePosition = targetBlocks.firstIndex(where: { $0.id == source.id }) {
      insertionBoundary = min(originalSourcePosition, insertionBlocks.count)
    } else if let targetBlock,
              let targetPosition = insertionBlocks.firstIndex(where: { $0.id == targetBlock.id }) {
      insertionBoundary = min(insertionBlocks.count, targetPosition + (after ? 1 : 0))
    } else {
      insertionBoundary = insertionBlocks.count
    }
    let sectionIndex = insertionBlocks.prefix(insertionBoundary).reduce(0) { count, block in
      count + (block.representative.kind == .groupHeader ? 1 : 0)
    }

    let sourceTabIds = Set(source.tabIds)
    let remainingTabIds = state.tabs.map(\.tabId).filter { !sourceTabIds.contains($0) }
    let index: Int
    if target?.id == source.id {
      index = state.tabs.firstIndex(where: { sourceTabIds.contains($0.tabId) }) ?? state.tabs.count
    } else if let targetBlock {
      let liveTargetIndices = targetBlock.representative.tabIds.compactMap {
        remainingTabIds.firstIndex(of: $0)
      }
      if let firstTargetIndex = liveTargetIndices.min() {
        index = firstTargetIndex + (after ? liveTargetIndices.count : 0)
      } else if let targetGroupId = targetBlock.representative.groupId,
                let targetGroup = state.tabGroups.first(where: { $0.id == targetGroupId }) {
        if let nativeIndex = targetGroup.nativeOrderIndex {
          index = state.tabs.prefix(max(0, nativeIndex)).filter { !sourceTabIds.contains($0.tabId) }.count
        } else { index = targetGroup.emptyGroupOrderIndex ?? remainingTabIds.count }
      } else {
        index = remainingTabIds.count
      }
    } else if targetPinned {
      let firstNormalIndex = state.tabs.firstIndex(where: { tab in
        !tab.pinned && !state.tabGroups.contains(where: {
          $0.pinned && $0.tabIds.contains(tab.tabId)
        })
      }) ?? state.tabs.count
      index = state.tabs[..<firstNormalIndex].filter { !sourceTabIds.contains($0.tabId) }.count
    } else {
      index = remainingTabIds.count
    }
    return RadiusResolvedGroupDrop(
      targetItem: target,
      index: index,
      targetPinned: targetPinned,
      targetSectionIndex: sectionIndex
    )
  }

  private static func preferredTabId(
    for item: RadiusTabPresentationItem,
    activeTabId: Int?
  ) -> Int? {
    if let activeTabId, item.tabIds.contains(activeTabId) { return activeTabId }
    return item.tabIds.first
  }

  private static func distance(from point: CGPoint, to rect: CGRect, grid: Bool) -> CGFloat {
    if grid { return hypot(rect.midX - point.x, rect.midY - point.y) }
    if point.y < rect.minY { return rect.minY - point.y }
    if point.y > rect.maxY { return point.y - rect.maxY }
    return 0
  }
}

public struct RadiusTabInteractionPolicy: Equatable, Sendable {
  public let normalActivationDistance: CGFloat
  public let pinnedActivationDistance: CGFloat
  public let emptyPinnedActivationInset: CGFloat
  public let reorderAdvanceDistance: CGFloat
  public let reverseHysteresisDistance: CGFloat
  public let collapsedGroupOpenDelayMilliseconds: Double
  public let tearOutDistance: CGFloat
  public let groupBottomExitCenterOffset: CGFloat
  public let groupBottomReentryCenterInset: CGFloat
  public let groupDraggedSlotBoundaryOffset: CGFloat
  public let groupTopEntryCenterInset: CGFloat
  public let groupTopExitCenterInset: CGFloat
  public let groupTopReentryCenterInset: CGFloat
  public let groupBottomEntryCenterInset: CGFloat

  public init(
    normalActivationDistance: CGFloat,
    pinnedActivationDistance: CGFloat,
    reorderAdvanceDistance: CGFloat,
    reverseHysteresisDistance: CGFloat,
    collapsedGroupOpenDelayMilliseconds: Double,
    tearOutDistance: CGFloat = 12,
    groupBottomExitCenterOffset: CGFloat = -12,
    groupBottomReentryCenterInset: CGFloat = 24,
    groupDraggedSlotBoundaryOffset: CGFloat = 10,
    groupTopEntryCenterInset: CGFloat = -18,
    groupTopExitCenterInset: CGFloat = 17,
    groupTopReentryCenterInset: CGFloat = 29,
    groupBottomEntryCenterInset: CGFloat = -14,
    emptyPinnedActivationInset: CGFloat = 24
  ) {
    self.normalActivationDistance = normalActivationDistance
    self.pinnedActivationDistance = pinnedActivationDistance
    self.emptyPinnedActivationInset = emptyPinnedActivationInset
    self.reorderAdvanceDistance = reorderAdvanceDistance
    self.reverseHysteresisDistance = reverseHysteresisDistance
    self.collapsedGroupOpenDelayMilliseconds = collapsedGroupOpenDelayMilliseconds
    self.tearOutDistance = tearOutDistance
    self.groupBottomExitCenterOffset = groupBottomExitCenterOffset
    self.groupBottomReentryCenterInset = groupBottomReentryCenterInset
    self.groupDraggedSlotBoundaryOffset = groupDraggedSlotBoundaryOffset
    self.groupTopEntryCenterInset = groupTopEntryCenterInset
    self.groupTopExitCenterInset = groupTopExitCenterInset
    self.groupTopReentryCenterInset = groupTopReentryCenterInset
    self.groupBottomEntryCenterInset = groupBottomEntryCenterInset
  }

  public static let radius = RadiusTabInteractionPolicy(
    normalActivationDistance: 6,
    pinnedActivationDistance: 3,
    reorderAdvanceDistance: 6,
    reverseHysteresisDistance: 12,
    collapsedGroupOpenDelayMilliseconds: 450,
    tearOutDistance: 12,
    groupBottomExitCenterOffset: -12,
    groupBottomReentryCenterInset: 24,
    groupDraggedSlotBoundaryOffset: 10,
    groupTopEntryCenterInset: -18,
    groupTopExitCenterInset: 17,
    groupTopReentryCenterInset: 29,
    groupBottomEntryCenterInset: -14
  )
}

/// Pure pointer interpretation for tab reordering. It never mutates browser
/// state; the accepted target is committed once by the controller on release.
public struct RadiusTabInteractionMachine: Equatable, Sendable {
  public private(set) var phase: RadiusTabDragPhase = .idle
  public private(set) var draggedItemID: String?
  public private(set) var acceptedTarget: RadiusTabDragTarget?

  private var sourcePoint: CGPoint = .zero
  private var lastAcceptedPoint: CGPoint = .zero
  private var sourceDomain: RadiusTabDragDomain = .normal
  private var lastDirection: CGFloat = 0
  private let policy: RadiusTabInteractionPolicy

  public init(policy: RadiusTabInteractionPolicy = .radius) {
    self.policy = policy
  }

  public mutating func begin(item: RadiusTabPresentationItem, point: CGPoint) {
    phase = .pressed
    draggedItemID = item.id
    acceptedTarget = nil
    sourcePoint = point
    lastAcceptedPoint = point
    sourceDomain = Self.domain(for: item)
    lastDirection = 0
  }

  @discardableResult
  public mutating func update(
    point: CGPoint,
    items: [RadiusTabPresentationItem]
  ) -> RadiusTabDragTarget? {
    guard let draggedItemID,
          items.contains(where: { $0.id == draggedItemID }) else {
      return acceptedTarget
    }

    let activationDistance = sourceDomain == .pinned
      ? policy.pinnedActivationDistance
      : policy.normalActivationDistance
    if phase == .pressed {
      // Normal/grouped tabs can leave the sidebar directly sideways. Header
      // dragging remains a vertical group reorder, not a tab tear-out.
      let isGroupHeader = items.first(where: { $0.id == draggedItemID })?.kind == .groupHeader
      let distance = isGroupHeader ? abs(point.y - sourcePoint.y)
        : hypot(point.x - sourcePoint.x, point.y - sourcePoint.y)
      guard distance >= activationDistance else { return nil }
      phase = .reordering
    }
    guard phase == .reordering else { return acceptedTarget }

    let candidate: (offset: Int, element: RadiusTabPresentationItem)?
    if sourceDomain == .group {
      candidate = Self.groupCandidate(
        draggedItemID: draggedItemID,
        point: point,
        sourcePoint: sourcePoint,
        items: items
      )
    } else {
      candidate = items.enumerated().filter {
        Self.isInteractive($0.element) && Self.domain(for: $0.element) == sourceDomain
      }.min(by: {
        Self.distance(from: point, to: $0.element, domain: sourceDomain) <
          Self.distance(from: point, to: $1.element, domain: sourceDomain)
      }).map { (offset: $0.offset, element: $0.element) }
    }
    guard let candidate else {
      return acceptedTarget
    }
    let target = RadiusTabDragTarget(
      itemID: candidate.element.id,
      index: candidate.offset,
      groupId: candidate.element.groupId,
      domain: sourceDomain
    )
    if acceptedTarget == nil {
      acceptedTarget = target
      lastAcceptedPoint = point
      return target
    }
    guard target != acceptedTarget else { return acceptedTarget }

    let primaryDelta = sourceDomain == .pinned
      ? hypot(point.x - lastAcceptedPoint.x, point.y - lastAcceptedPoint.y)
      : point.y - lastAcceptedPoint.y
    let direction: CGFloat = primaryDelta == 0 ? 0 : primaryDelta > 0 ? 1 : -1
    let reversing = lastDirection != 0 && direction != 0 && direction != lastDirection
    let threshold = reversing
      ? policy.reverseHysteresisDistance
      : policy.reorderAdvanceDistance
    guard abs(primaryDelta) >= threshold else { return acceptedTarget }

    acceptedTarget = target
    lastAcceptedPoint = point
    if direction != 0 { lastDirection = direction }
    return target
  }

  /// Content motion contributes to target hysteresis, not pointer velocity.
  /// Moving the group source anchor by the same delta keeps its dragged block
  /// attached to the original window-space pointer rather than to the document.
  public mutating func scrollContentMoved(by delta: CGPoint, itemIDs: Set<String>) {
    guard phase == .reordering else { return }
    if sourceDomain == .group, let draggedItemID, itemIDs.contains(draggedItemID) {
      sourcePoint.x += delta.x; sourcePoint.y += delta.y
    }
    if let acceptedTarget, itemIDs.contains(acceptedTarget.itemID) {
      lastAcceptedPoint.x += delta.x; lastAcceptedPoint.y += delta.y
    }
  }

  public mutating func end() -> RadiusTabDragTarget? {
    guard phase == .pressed || phase == .reordering else { return nil }
    phase = .settling
    return acceptedTarget
  }

  /// Maps stable item identities to their temporary direct-manipulation
  /// frames. This is a presentation projection only; committed state remains
  /// owned by Electron and is applied by the next snapshot.
  public func projectedFrames(
    items: [RadiusTabPresentationItem]
  ) -> [String: CGRect] {
    guard phase == .reordering || phase == .settling,
          let draggedItemID,
          let acceptedTarget,
          let draggedItem = items.first(where: { $0.id == draggedItemID }),
          let targetItem = items.first(where: { $0.id == acceptedTarget.itemID }) else {
      return [:]
    }

    if draggedItem.kind == .groupHeader {
      return projectedGroupFrames(
        items: items,
        draggedItem: draggedItem,
        targetItem: targetItem
      )
    }

    let candidateIndices = items.indices.filter {
      Self.isInteractive(items[$0]) && Self.domain(for: items[$0]) == sourceDomain
    }
    guard let sourcePosition = candidateIndices.firstIndex(where: {
      items[$0].id == draggedItemID
    }), let targetPosition = candidateIndices.firstIndex(where: {
      items[$0].id == acceptedTarget.itemID
    }) else {
      return [:]
    }

    var projectedItems = candidateIndices.map { items[$0] }
    let moved = projectedItems.remove(at: sourcePosition)
    projectedItems.insert(moved, at: targetPosition)

    var result: [String: CGRect] = [:]
    for (position, item) in projectedItems.enumerated() {
      result[item.id] = items[candidateIndices[position]].frame
    }
    return result
  }

  /// Reorders group rows as indivisible visual blocks. The block keeps every
  /// child row and spacer at its original offset, while the surrounding blocks
  /// compact into the vacated space. Gaps belong to layout positions rather
  /// than groups, so project-section and pinned/normal boundaries remain fixed.
  private func projectedGroupFrames(
    items: [RadiusTabPresentationItem],
    draggedItem: RadiusTabPresentationItem,
    targetItem: RadiusTabPresentationItem
  ) -> [String: CGRect] {
    let blocks = radiusGroupDragBlocks(items: items)
    guard let sourcePosition = blocks.firstIndex(where: { $0.id == draggedItem.id }),
          let targetPosition = blocks.firstIndex(where: { $0.id == targetItem.id }) else {
      return [:]
    }

    let slotGaps = zip(blocks, blocks.dropFirst()).map { current, next in
      max(0, next.frame.minY - current.frame.maxY)
    }
    var projectedBlocks = blocks
    let moved = projectedBlocks.remove(at: sourcePosition)
    projectedBlocks.insert(moved, at: targetPosition)

    guard let firstBlock = blocks.first else { return [:] }
    var cursorY = firstBlock.frame.minY
    var result: [String: CGRect] = [:]
    for (position, block) in projectedBlocks.enumerated() {
      let offsetY = cursorY - block.frame.minY
      for item in block.items {
        result[item.id] = item.frame.offsetBy(dx: 0, dy: offsetY)
      }
      cursorY += block.frame.height
      if position < slotGaps.count { cursorY += slotGaps[position] }
    }
    return result
  }

  private static func groupCandidate(
    draggedItemID: String,
    point: CGPoint,
    sourcePoint: CGPoint,
    items: [RadiusTabPresentationItem]
  ) -> (offset: Int, element: RadiusTabPresentationItem)? {
    let blocks = radiusGroupDragBlocks(items: items)
    guard let sourcePosition = blocks.firstIndex(where: { $0.id == draggedItemID }) else {
      return nil
    }
    let sourceBlock = blocks[sourcePosition]
    let deltaY = point.y - sourcePoint.y
    let draggedFrame = sourceBlock.frame.offsetBy(dx: 0, dy: deltaY)
    var targetPosition = sourcePosition
    if deltaY > 0, sourcePosition + 1 < blocks.count {
      for position in (sourcePosition + 1)..<blocks.count {
        if draggedFrame.maxY > blocks[position].frame.midY {
          targetPosition = position
        } else {
          break
        }
      }
    } else if deltaY < 0, sourcePosition > 0 {
      for position in stride(from: sourcePosition - 1, through: 0, by: -1) {
        if draggedFrame.minY < blocks[position].frame.midY {
          targetPosition = position
        } else {
          break
        }
      }
    }
    let target = blocks[targetPosition].representative
    guard let itemIndex = items.firstIndex(where: { $0.id == target.id }) else { return nil }
    return (offset: itemIndex, element: target)
  }

  public mutating func reset() {
    phase = .idle
    draggedItemID = nil
    acceptedTarget = nil
    sourcePoint = .zero
    lastAcceptedPoint = .zero
    sourceDomain = .normal
    lastDirection = 0
  }

  public mutating func cancel() {
    phase = .cancelled
    acceptedTarget = nil
  }

  private static func domain(for item: RadiusTabPresentationItem) -> RadiusTabDragDomain {
    switch item.kind {
    case .groupEmpty, .groupSpacer:
      return .normal
    case .groupHeader:
      return .group
    case .pinnedTab:
      return .pinned
    case .tab:
      return .normal
    }
  }

  private static func isInteractive(_ item: RadiusTabPresentationItem) -> Bool {
    item.kind != .groupEmpty && item.kind != .groupSpacer
  }

  private static func distance(
    from point: CGPoint,
    to item: RadiusTabPresentationItem,
    domain: RadiusTabDragDomain
  ) -> CGFloat {
    if domain == .pinned {
      return hypot(item.frame.midX - point.x, item.frame.midY - point.y)
    }
    return abs(item.frame.midY - point.y)
  }
}
