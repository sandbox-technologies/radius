import Foundation

/// Only view inputs: page/viewport revisions must still be consumed elsewhere,
/// but cannot cause all sidebar views and AX children to be rebuilt on a resize.
struct RadiusNativeSidebarReconciliationKey: Equatable {
  let scene: RadiusSidebarScene
  let tabs: [RadiusNativeTab]
  let groups: [RadiusNativeTabGroup]
  let activeTabId: Int?
  let observedActiveTabId: Int?
  let accent: String
  let dark: Bool
  let stackSplitTabFavicons: Bool
  let style: RadiusNativeTabStyle
  let metrics: RadiusNativeTabMetrics
  let motion: RadiusNativeMotionConfiguration
  let groupOverlayOwnsSelection: Bool
  let draggedItemID: String?
  let dragSourceGroupID: String?
  let previewGroupID: String?
  let suppressGroupBackgrounds: Bool
  let rowMotionDuration: Double?

  init(scene: RadiusSidebarScene, state: RadiusNativeBrowserShellState,
    style: RadiusNativeTabStyle, metrics: RadiusNativeTabMetrics,
    motion: RadiusNativeMotionConfiguration, groupOverlayOwnsSelection: Bool = false,
    draggedItemID: String? = nil,
    dragSourceGroupID: String? = nil, previewGroupID: String? = nil,
    suppressGroupBackgrounds: Bool = false, rowMotionDuration: Double? = nil,
    observedActiveTabId: Int? = nil) {
    self.scene = scene; tabs = state.tabs; groups = state.tabGroups
    activeTabId = state.activeTabId; accent = state.accentColor; dark = state.dark
    stackSplitTabFavicons = state.stackSplitTabFavicons
    self.observedActiveTabId = observedActiveTabId
    self.style = style; self.metrics = metrics; self.motion = motion
    self.groupOverlayOwnsSelection = groupOverlayOwnsSelection
    self.draggedItemID = draggedItemID; self.dragSourceGroupID = dragSourceGroupID
    self.previewGroupID = previewGroupID; self.suppressGroupBackgrounds = suppressGroupBackgrounds
    self.rowMotionDuration = rowMotionDuration
  }
}
