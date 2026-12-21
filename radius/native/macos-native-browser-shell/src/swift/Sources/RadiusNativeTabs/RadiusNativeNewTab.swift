import ElectronBrowser

/// Product content defaults, not browser placement or committed tab state.
public struct RadiusNativeNewTabContent: Equatable, Sendable {
  public var url: String
  public var muted: Bool
  public init(url: String = "about:blank", muted: Bool = false) {
    self.url = url
    self.muted = muted
  }
}

/// The exact destination shown when a native new-tab command was issued.
/// Providers must resolve project/content scope from this context or throw;
/// an unsupported project group must not silently create an unscoped tab.
public enum RadiusNativeNewTabDestination: Equatable, Sendable {
  case ungrouped
  case group(key: String, native: NativeBrowserGroup)
  case after(native: NativeBrowserTab)

  static func resolve(groupKey: String?, shown: NativeBrowserWindowObservation,
                      groupIDs: [NativeBrowserToken: String]) throws -> Self {
    guard let groupKey else { return .ungrouped }
    return .group(key: groupKey,
      native: try RadiusNativeGroupIdentity.resolve(groupKey, shown: shown, groupIDs: groupIDs))
  }

  func creationOptions(content: RadiusNativeNewTabContent) throws -> NativeBrowserCreateOptions {
    let groupID: Int32?
    switch self {
    case .ungrouped, .after: groupID = nil
    case .group(_, let group):
      guard let id = group.nativeGroupID, id > 0 else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("New tab requires a live native group")
      }
      groupID = id
    }
    // Native create chooses the group's end, strip append or relative boundary.
    // No source/opener inheritance, post-create regroup, pin or order repair.
    return .init(url: content.url, nativeGroupID: groupID, active: true,
      pinned: false, muted: content.muted)
  }

  static func resolve(after id: Int32, shown: NativeBrowserWindowObservation) throws -> Self {
    let matches = shown.catalog.tabs.filter { $0.webContentsID == id }
    guard id > 0, matches.count == 1, let tab = matches.first else {
      throw RadiusNativeBrowserBindingError.stalePresentation
    }
    return .after(native: tab)
  }
}
