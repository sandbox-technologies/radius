import Foundation
import ElectronBrowser

/// Translate only the shown drag target to a native pin command. This contains
/// no committed browser state and cannot invent split membership or repair order.
enum RadiusNativePinPlacement {
  static func make(tabID: Int, ids: [Int], targetID: Int, targetGroup: String?,
                   pinned: Bool, tileIndex: Int?, position: RadiusNativeDropPosition,
                   shown: NativeBrowserWindowObservation) throws -> (id: Int32, index: Int32) {
    guard targetGroup == nil, let id = Int32(exactly: tabID),
      let source = shown.catalog.tabs.first(where: {$0.webContentsID == id}),
      source.flags.contains(.pinned) != pinned else {
      throw RadiusNativeBrowserBindingError.invalidPresentation("Pin transition cannot also enter a group")
    }
    let collection = shown.catalog.tabs.filter { row in
      row.webContentsID == id || (source.split != nil && source.split == row.split)
    }
    let expectedIDs = Set(collection.map { Int($0.webContentsID) })
    let moving = ids.isEmpty ? [tabID] : ids
    guard Set(moving) == expectedIDs, Set(moving).count == moving.count else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    let remaining = shown.catalog.tabs.filter { !expectedIDs.contains(Int($0.webContentsID)) }
    if pinned {
      // AppKit's pinned index counts tiles, while the native index counts leaves.
      // A multi-leaf split occupies one tile and must never be cut by placement.
      var tiles: [[NativeBrowserTab]] = []
      for row in remaining.prefix(while: {$0.flags.contains(.pinned)}) {
        if let split = row.split, tiles.last?.first?.split == split {
          tiles[tiles.count - 1].append(row)
        } else { tiles.append([row]) }
      }
      guard let tileIndex, tileIndex >= 0, tileIndex <= tiles.count,
            let index = Int32(exactly: tiles.prefix(tileIndex).reduce(0) {$0 + $1.count}) else {
        throw RadiusNativeBrowserBindingError.stalePresentation
      }
      return (id,index)
    }
    if let anchor = remaining.firstIndex(where: {Int($0.webContentsID) == targetID}) {
      let token = remaining[anchor].split
      let members = token.map { split in remaining.indices.filter { remaining[$0].split == split } } ?? [anchor]
      guard let first = members.first, let last = members.last,
            let index = Int32(exactly: position == .before ? first : last + 1) else {
        throw RadiusNativeBrowserBindingError.stalePresentation
      }
      return (id,index)
    }
    // Empty normal region uses the source as its visual placeholder, not a
    // borrowed live anchor. All remaining native tabs must genuinely be pinned.
    guard expectedIDs.contains(targetID), remaining.allSatisfy({$0.flags.contains(.pinned)}),
          let index = Int32(exactly: remaining.count) else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    return (id,index)
  }
}
