import Foundation
import ElectronBrowser

/// A shown UI-group key is resolved through the explicit native-token mapping,
/// never parsed as a numeric ID or looked up using a newer observation.
enum RadiusNativeGroupPlacement {
  static func make(tabID: Int, ids: [Int], targetID: Int, targetGroup: String?,
                   groupIndex: Int?, targetPinned: Bool, position: RadiusNativeDropPosition,
                   shown: NativeBrowserWindowObservation, presentation: RadiusNativeBrowserShellState,
                   groupIDs: [NativeBrowserToken:String]) throws -> (id: Int32, group: Int32?, index: Int32) {
    guard !targetPinned, let id = Int32(exactly:tabID),
          let source = shown.catalog.tabs.first(where: {$0.webContentsID == id}) else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    let collection = shown.catalog.tabs.filter {
      $0.webContentsID == id || (source.split != nil && $0.split == source.split)
    }
    let moving = ids.isEmpty ? [tabID] : ids
    let members = Set(collection.map {Int($0.webContentsID)})
    guard Set(moving) == members, Set(moving).count == moving.count else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    let remaining = shown.catalog.tabs.filter {!members.contains(Int($0.webContentsID))}
    if let targetGroup {
      let group = try RadiusNativeGroupIdentity.resolve(targetGroup,shown:shown,groupIDs:groupIDs)
      guard let nativeID = group.nativeGroupID,
            nativeID > 0, let displayGroup = presentation.tabGroups.first(where: {$0.id == targetGroup}),
            displayGroup.tabIds == shown.catalog.tabs.filter({$0.group == group.id}).map({Int($0.webContentsID)}),
            let groupIndex, groupIndex >= 0 else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Group requires its shown live native binding")
      }
      let indices = remaining.indices.filter {remaining[$0].group == group.id}
      guard groupIndex <= indices.count else {throw RadiusNativeBrowserBindingError.stalePresentation}
      let offset: Int
      if let first = indices.first {offset = first + groupIndex}
      else {
        // Moving the destination's sole collection is only an idempotent join.
        guard groupIndex == 0, source.group == group.id,
              let first = shown.catalog.tabs.firstIndex(where: {members.contains(Int($0.webContentsID))})
        else {throw RadiusNativeBrowserBindingError.stalePresentation}
        offset = first
      }
      guard let index = Int32(exactly:offset) else {throw RadiusNativeBrowserBindingError.stalePresentation}
      return (id,nativeID,index)
    }
    guard !source.flags.contains(.pinned) else {
      throw RadiusNativeBrowserBindingError.invalidPresentation("Ungrouping a pinned tile requires a pin transition")
    }
    if let anchor = remaining.firstIndex(where: {Int($0.webContentsID) == targetID}) {
      // A normal preview treats a group header and all of its members as one
      // block. The command's anchor may be its first tab even for an after
      // drop; resolve the complete shown group before considering split rows.
      let indices: [Int]
      if let group = remaining[anchor].group {
        indices = remaining.indices.filter {remaining[$0].group == group}
      } else if let split = remaining[anchor].split {
        indices = remaining.indices.filter {remaining[$0].split == split}
      } else { indices = [anchor] }
      guard let first = indices.first, let last = indices.last,
            let index = Int32(exactly:position == .before ? first : last+1)
      else {throw RadiusNativeBrowserBindingError.stalePresentation}
      return (id,nil,index)
    }
    // If there is no remaining normal row, the source is its own placeholder.
    guard members.contains(targetID), remaining.allSatisfy({$0.flags.contains(.pinned)}),
          let index = Int32(exactly:remaining.count)
    else {throw RadiusNativeBrowserBindingError.stalePresentation}
    return (id,nil,index)
  }
}
