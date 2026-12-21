import Foundation
import ElectronBrowser

enum RadiusNativeBrowserViewportProjection {
  static func make(_ geometry: RadiusNativeBrowserGeometry,
                   state: RadiusNativeBrowserShellState,
                   observation: NativeBrowserWindowObservation) throws -> [NativeBrowserViewport] {
    guard geometry.shellId == state.shellId,
      geometry.layoutRevision == state.revision,
      geometry.nativeLayoutRevision == state.nativeLayoutRevision,
      Int(exactly: observation.snapshot.modelRevision) == state.nativeRevision,
      Int(exactly: observation.snapshot.layoutRevision) == state.nativeLayoutRevision,
      geometry.viewportVisibilityAuthoritative else { throw RadiusNativeBrowserBindingError.stalePresentation }
    let active = state.splitLayout.activeSlotId.flatMap { key in state.splitLayout.slots.first { $0.id == key } }
    let expected = active?.root.tabIds ?? []
    let managed = geometry.managedViewportTargetWebContentsIds
    let visible = Set(geometry.visibleViewportTargetWebContentsIds)
    guard managed == expected, Set(managed).count == managed.count,
      visible.count == geometry.visibleViewportTargetWebContentsIds.count,
      visible.isSubset(of: Set(managed)) else {
      throw RadiusNativeBrowserBindingError.invalidPresentation("Viewport membership differs from native layout")
    }
    var rects: [Int: RadiusNativeBrowserGeometryRect] = [:]
    if geometry.enabled {
      guard managed.count == 1, geometry.targetWebContentsId == managed.first else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Single viewport target differs")
      }
      rects[managed[0]] = geometry.viewportRect
    } else {
      let cells = Dictionary(uniqueKeysWithValues: observation.layout.nodes.compactMap { node in
        node.webContentsID.map { (Int($0), RadiusNativeBrowserProjection.viewKey(node.id)) }
      })
      for pane in geometry.splitViewports {
        guard pane.targetWebContentsId == pane.tabId, cells[pane.tabId] == pane.cellId,
          managed.contains(pane.tabId), rects.updateValue(pane.viewportRect, forKey: pane.tabId) == nil else {
          throw RadiusNativeBrowserBindingError.invalidPresentation("Split viewport identity differs")
        }
      }
    }
    func coordinate(_ value: Double) throws -> Int32 {
      guard value.isFinite, let result = Int32(exactly: value.rounded()) else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Invalid viewport coordinate")
      }
      return result
    }
    return try managed.map { id in
      guard let target = Int32(exactly: id) else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Invalid viewport target")
      }
      guard let rect = rects[id] else {
        guard !visible.contains(id) else {
          throw RadiusNativeBrowserBindingError.invalidPresentation("Visible viewport has no geometry")
        }
        return .init(webContentsID: target, x: 0, y: 0, width: 0, height: 0, visible: false)
      }
      guard rect.width >= 0, rect.height >= 0 else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Negative viewport size")
      }
      // Quantize shared edges, not widths independently: adjacent split panes
      // retain the same boundary in the integer-DIP bridge contract.
      let x = try coordinate(rect.x), y = try coordinate(rect.y)
      let right = try coordinate(rect.x + rect.width), bottom = try coordinate(rect.y + rect.height)
      guard let width = Int32(exactly: Int64(right) - Int64(x)),
        let height = Int32(exactly: Int64(bottom) - Int64(y)),
        !visible.contains(id) || (width > 0 && height > 0) else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Empty or overflowing visible viewport")
      }
      return .init(webContentsID: target, x: x, y: y, width: width, height: height,
        visible: visible.contains(id), corners: RadiusNativePageCorners.viewport(
          fullscreen: state.contentFullscreen, split: !geometry.enabled,
          hasToolbar: geometry.toolbarFrame != nil))
    }
  }
}
