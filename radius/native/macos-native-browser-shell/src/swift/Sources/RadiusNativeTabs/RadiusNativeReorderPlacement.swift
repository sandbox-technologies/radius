import Foundation
import ElectronBrowser

/// Translate a shown stable anchor into the fork's post-removal native index.
/// The result is a command argument, never an optimistic committed projection.
enum RadiusNativeReorderPlacement {
  static func make(tabID: Int, ids: [Int], targetID: Int, targetGroup: String?,
                   targetPinned: Bool, position: RadiusNativeDropPosition,
                   shown: NativeBrowserWindowObservation,
                   presentation: RadiusNativeBrowserShellState) throws -> (ids: [Int32], index: Int32) {
    let moving = ids.isEmpty ? [tabID] : ids
    guard moving.contains(tabID), Set(moving).count == moving.count,
          let target = Int32(exactly: targetID) else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    let nativeIDs = try moving.map { id -> Int32 in
      guard let value = Int32(exactly: id), value > 0,
            let tab = shown.catalog.tabs.first(where: { $0.webContentsID == value }) else {
        throw RadiusNativeBrowserBindingError.stalePresentation
      }
      let groups = presentation.tabGroups.filter { $0.tabIds.contains(id) }
      guard groups.count <= 1, groups.first?.id == targetGroup,
            tab.flags.contains(.pinned) == targetPinned else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Pin/group transitions require native integration")
      }
      return value
    }
    let movingSet = Set(nativeIDs)
    let remaining = shown.catalog.tabs.filter { !movingSet.contains($0.webContentsID) }
    guard let anchor = remaining.firstIndex(where: { $0.webContentsID == target }) else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    // A row can contain a native split. before/after is relative to the whole
    // target collection, not whichever pane supplied the row's stable anchor.
    let split = remaining[anchor].split
    let members = split.map { token in remaining.indices.filter { remaining[$0].split == token } } ?? [anchor]
    guard let first = members.first, let last = members.last,
          let index = Int32(exactly: position == .before ? first : last + 1) else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    return (nativeIDs, index)
  }
}
