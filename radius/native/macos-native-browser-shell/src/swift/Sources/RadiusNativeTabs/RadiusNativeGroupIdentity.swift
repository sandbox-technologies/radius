import ElectronBrowser

enum RadiusNativeGroupIdentity {
  static func resolve(_ key: String, shown: NativeBrowserWindowObservation,
                      groupIDs: [NativeBrowserToken: String]) throws -> NativeBrowserGroup {
    let matches = shown.catalog.groups.filter {
      (groupIDs[$0.id] ?? "native-group:\($0.id.high):\($0.id.low)") == key
    }
    guard matches.count == 1, let group = matches.first, let id = group.nativeGroupID,
          id > 0, shown.catalog.tabs.contains(where: {$0.group == group.id}) else {
      throw RadiusNativeBrowserBindingError.invalidPresentation("Group requires its shown live native binding")
    }
    return group
  }
}
