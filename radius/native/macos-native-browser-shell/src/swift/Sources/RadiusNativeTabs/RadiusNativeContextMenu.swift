import AppKit
import Foundation

struct RadiusNativeContextMenuPoint: Decodable, Equatable, Sendable {
  let x: Double
  let y: Double
}

enum RadiusNativeContextMenuPresentationTarget: String, Decodable, Equatable, Sendable {
  case tab = "native-shell-tab"
  case group = "native-shell-group"
  case section = "native-shell-section"
}

enum RadiusNativeContextMenuItemKind: String, Decodable, Equatable, Sendable {
  case action
  case separator
  case submenu
}

struct RadiusNativeContextMenuItem: Decodable, Equatable, Sendable {
  let kind: RadiusNativeContextMenuItemKind
  let identifier: String
  let label: String
  let enabled: Bool
  let action: String?
  let accelerator: String?
  let symbolName: String?
  let color: String?
  let targetGroupId: String?
  let targetSavedGroupId: String?
  let targetBookmarkFolderId: String?
  let targetSpaceId: String?
  let items: [RadiusNativeContextMenuItem]

  private enum CodingKeys: String, CodingKey {
    case kind
    case identifier
    case label
    case enabled
    case action
    case accelerator
    case symbolName
    case color
    case targetGroupId
    case targetSavedGroupId
    case targetBookmarkFolderId
    case targetSpaceId
    case items
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    kind = try values.decode(RadiusNativeContextMenuItemKind.self, forKey: .kind)
    identifier = String(
      (try values.decodeIfPresent(String.self, forKey: .identifier) ?? "").prefix(512)
    )
    label = String(
      (try values.decodeIfPresent(String.self, forKey: .label) ?? "").prefix(1_000)
    )
    enabled = try values.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    action = try values.decodeIfPresent(String.self, forKey: .action)
      .map { String($0.prefix(128)) }
    accelerator = try values.decodeIfPresent(String.self, forKey: .accelerator)
      .map { String($0.prefix(128)) }
    symbolName = try values.decodeIfPresent(String.self, forKey: .symbolName)
      .map { String($0.prefix(128)) }
    color = try values.decodeIfPresent(String.self, forKey: .color)
      .map { String($0.prefix(32)) }
    targetSpaceId = try values.decodeIfPresent(String.self, forKey: .targetSpaceId)
    targetGroupId = try values.decodeIfPresent(String.self, forKey: .targetGroupId)
      .map { String($0.prefix(512)) }
    targetSavedGroupId = try values.decodeIfPresent(String.self, forKey: .targetSavedGroupId)
      .map { String($0.prefix(512)) }
    targetBookmarkFolderId = try values.decodeIfPresent(
      String.self,
      forKey: .targetBookmarkFolderId
    ).map { String($0.prefix(512)) }
    items = Array(
      (try values.decodeIfPresent([RadiusNativeContextMenuItem].self, forKey: .items) ?? [])
        .prefix(100)
    )
  }
}

struct RadiusNativeContextMenuRequest: Decodable, Equatable, Sendable {
  let appearance: String
  let groupId: String?
  let sectionId: String?
  let items: [RadiusNativeContextMenuItem]
  let nativeAnchorPoint: RadiusNativeContextMenuPoint?
  let presentationTarget: RadiusNativeContextMenuPresentationTarget
  let tabId: Int?

  private enum CodingKeys: String, CodingKey {
    case appearance
    case groupId
    case sectionId
    case items
    case nativeAnchorPoint
    case presentationTarget
    case tabId
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    appearance = (try values.decodeIfPresent(String.self, forKey: .appearance)) == "dark"
      ? "dark" : "light"
    groupId = try values.decodeIfPresent(String.self, forKey: .groupId)
      .map { String($0.prefix(512)) }
    sectionId = try values.decodeIfPresent(String.self, forKey: .sectionId)
      .map { String($0.prefix(1_000)) }
    items = Array(
      (try values.decodeIfPresent([RadiusNativeContextMenuItem].self, forKey: .items) ?? [])
        .prefix(100)
    )
    nativeAnchorPoint = try values.decodeIfPresent(
      RadiusNativeContextMenuPoint.self,
      forKey: .nativeAnchorPoint
    )
    presentationTarget = try values.decode(
      RadiusNativeContextMenuPresentationTarget.self,
      forKey: .presentationTarget
    )
    tabId = try values.decodeIfPresent(Int.self, forKey: .tabId)
  }
}

struct RadiusNativeContextMenuResponse: Codable, Equatable, Sendable {
  let action: String?
  let handledInNative: Bool?
  let targetGroupId: String?
  let targetSavedGroupId: String?
  let targetBookmarkFolderId: String?
  var targetSpaceId: String? = nil

  private enum CodingKeys: String, CodingKey {
    case action, handledInNative, targetGroupId, targetSavedGroupId, targetBookmarkFolderId, targetSpaceId
  }

  func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: CodingKeys.self)
    // A missing native response is a presentation failure. Always serialize
    // cancellation explicitly so it cannot be mistaken for that failure.
    try values.encode(action, forKey: .action)
    try values.encodeIfPresent(handledInNative, forKey: .handledInNative)
    try values.encodeIfPresent(targetSpaceId, forKey: .targetSpaceId)
    try values.encodeIfPresent(targetGroupId, forKey: .targetGroupId)
    try values.encodeIfPresent(targetSavedGroupId, forKey: .targetSavedGroupId)
    try values.encodeIfPresent(targetBookmarkFolderId, forKey: .targetBookmarkFolderId)
  }

  static let dismissed = RadiusNativeContextMenuResponse(
    action: nil,
    handledInNative: nil,
    targetGroupId: nil,
    targetSavedGroupId: nil,
    targetBookmarkFolderId: nil
  )

  func markingHandledInNative() -> RadiusNativeContextMenuResponse {
    RadiusNativeContextMenuResponse(
      action: action,
      handledInNative: true,
      targetGroupId: targetGroupId,
      targetSavedGroupId: targetSavedGroupId,
      targetBookmarkFolderId: targetBookmarkFolderId,
      targetSpaceId: targetSpaceId
    )
  }
}

enum RadiusNativeContextMenuPresentation {
  static func keyEquivalent(
    for accelerator: String?
  ) -> (key: String, modifiers: NSEvent.ModifierFlags) {
    guard let accelerator else { return ("", []) }
    let parts = accelerator.split(separator: "+").map(String.init)
    guard let key = parts.last?.lowercased(), key.count == 1 else { return ("", []) }
    var modifiers: NSEvent.ModifierFlags = []
    if parts.dropLast().contains(where: { $0 == "CommandOrControl" || $0 == "Command" }) {
      modifiers.insert(.command)
    }
    if parts.dropLast().contains("Shift") { modifiers.insert(.shift) }
    // Remapped shortcuts arrive in Electron's spelling, which uses Alt.
    if parts.dropLast().contains(where: { $0 == "Option" || $0 == "Alt" }) {
      modifiers.insert(.option)
    }
    if parts.dropLast().contains("Control") { modifiers.insert(.control) }
    return (key, modifiers)
  }

  static func clampedAnchorPoint(_ point: CGPoint?, in sourceView: NSView) -> CGPoint {
    guard let point else {
      return CGPoint(x: sourceView.bounds.midX, y: sourceView.bounds.midY)
    }
    return CGPoint(
      x: min(max(point.x, sourceView.bounds.minX), sourceView.bounds.maxX),
      y: min(max(point.y, sourceView.bounds.minY), sourceView.bounds.maxY)
    )
  }
}

/// Immutable input to one menu tracking session, including the subsequent
/// main-queue hop. NSMenu tracking may process native observation updates.
struct RadiusNativeContextMenuInvocation: Sendable {
  let request: RadiusNativeContextMenuRequest
  let envelope: RadiusNativeShellIntentEnvelope

  func command(for response: RadiusNativeContextMenuResponse)
    -> (intent: RadiusNativeShellIntent, envelope: RadiusNativeShellIntentEnvelope)? {
    guard let intent = RadiusNativeContextMenuCommandRouting.intent(for: response, request: request)
    else { return nil }
    return (intent, envelope)
  }
}

enum RadiusNativeContextMenuCommandRouting {
  static func intent(
    for response: RadiusNativeContextMenuResponse,
    request: RadiusNativeContextMenuRequest
  ) -> RadiusNativeShellIntent? {
    guard let action = response.action else { return nil }
    switch request.presentationTarget {
    case .tab:
      guard let tabId = request.tabId else { return nil }
      let command: RadiusNativeTabCommand?
      switch action {
      case "new-tab-to-right": command = .newTabRight
      case "duplicate-tab": command = .duplicate
      case "new-group-with-tab": command = .newGroup
      case "pin-tab": command = .pin
      case "unpin-tab": command = .unpin
      case "mute-tab": command = .mute
      case "unmute-tab": command = .unmute
      case "separate-tab-from-split": command = .separateSplit
      case "move-tab-left": command = .moveLeft
      case "move-tab-right": command = .moveRight
      case "close-other-tabs": command = .closeOthers
      case "close-tabs-to-right": command = .closeToRight
      case "close-tab": command = .close
      default: command = nil
      }
      return command.map { .tabCommand(tabId: tabId, command: $0) }
    case .group:
      guard let groupId = request.groupId else { return nil }
      let command: RadiusNativeGroupCommand?
      switch action {
      case "new-tab-in-group": command = .newTabInGroup
      case "toggle-group-collapsed": command = .toggleCollapsed
      case "pin-group": command = .pinGroup
      case "unpin-group": command = .unpinGroup
      case "ungroup-group": command = .ungroup
      case "close-group", "delete-group": command = .closeGroup
      default: command = nil
      }
      return command.map { .groupCommand(groupId: groupId, command: $0) }
    case .section:
      guard let sectionId = request.sectionId, action == "create-worktree" else { return nil }
      return .newWorktreeInSection(sectionId: sectionId)
    }
  }
}

@MainActor
private final class RadiusNativeContextMenuPayload: NSObject {
  let response: RadiusNativeContextMenuResponse

  init(item: RadiusNativeContextMenuItem) {
    response = RadiusNativeContextMenuResponse(
      action: item.action,
      handledInNative: nil,
      targetGroupId: item.targetGroupId,
      targetSavedGroupId: item.targetSavedGroupId,
      targetBookmarkFolderId: item.targetBookmarkFolderId,
      targetSpaceId: item.targetSpaceId
    )
  }
}

@MainActor
final class RadiusNativeContextMenuSession: NSObject {
  private let request: RadiusNativeContextMenuRequest
  private let sourceView: NSView
  private let anchorPoint: CGPoint?
  private var menu: NSMenu?
  private var selectedResponse: RadiusNativeContextMenuResponse?

  init(
    request: RadiusNativeContextMenuRequest,
    sourceView: NSView,
    anchorPoint: CGPoint?
  ) {
    self.request = request
    self.sourceView = sourceView
    self.anchorPoint = anchorPoint
  }

  func present() -> RadiusNativeContextMenuResponse? {
    guard sourceView.window != nil, !sourceView.isHidden, !sourceView.bounds.isEmpty else {
      return nil
    }
    let menu = buildMenu(title: request.presentationTarget == .section ? "Project" :
      request.presentationTarget == .group ? "Tab Group" : "Tab")
    guard !menu.items.isEmpty else { return nil }
    self.menu = menu
    menu.popUp(
      positioning: nil,
      at: RadiusNativeContextMenuPresentation.clampedAnchorPoint(
        anchorPoint,
        in: sourceView
      ),
      in: sourceView
    )
    self.menu = nil
    return selectedResponse ?? .dismissed
  }

  @objc private func activateItem(_ sender: NSMenuItem) {
    guard sender.isEnabled,
      let payload = sender.representedObject as? RadiusNativeContextMenuPayload
    else { return }
    selectedResponse = payload.response
    menu?.cancelTrackingWithoutAnimation()
  }

  func buildMenu(title: String) -> NSMenu {
    let menu = NSMenu(title: title)
    menu.autoenablesItems = false
    menu.allowsContextMenuPlugIns = false
    menu.appearance = NSAppearance(named: request.appearance == "dark" ? .darkAqua : .aqua)
    if #available(macOS 14.0, *) { menu.presentationStyle = .regular }
    append(request.items, to: menu)
    return menu
  }

  private func append(_ items: [RadiusNativeContextMenuItem], to menu: NSMenu) {
    for item in items {
      switch item.kind {
      case .separator:
        if !menu.items.isEmpty, !menu.items.last!.isSeparatorItem {
          menu.addItem(.separator())
        }
      case .action:
        guard item.action != nil, !item.label.isEmpty else { continue }
        let shortcut = RadiusNativeContextMenuPresentation.keyEquivalent(
          for: item.accelerator
        )
        let menuItem = NSMenuItem(
          title: item.label,
          action: #selector(activateItem(_:)),
          keyEquivalent: shortcut.key
        )
        menuItem.target = self
        menuItem.isEnabled = item.enabled
        menuItem.keyEquivalentModifierMask = shortcut.modifiers
        menuItem.identifier = NSUserInterfaceItemIdentifier(item.identifier)
        menuItem.representedObject = RadiusNativeContextMenuPayload(item: item)
        if let color = item.color {
          menuItem.image = groupDotImage(color: color)
        } else {
          menuItem.image = tabMenuImage(for: item)
        }
        menu.addItem(menuItem)
      case .submenu:
        guard !item.label.isEmpty else { continue }
        let menuItem = NSMenuItem(title: item.label, action: nil, keyEquivalent: "")
        menuItem.isEnabled = item.enabled
        menuItem.identifier = NSUserInterfaceItemIdentifier(item.identifier)
        menuItem.image = tabMenuImage(for: item)
        let submenu = NSMenu(title: item.label)
        submenu.autoenablesItems = false
        submenu.appearance = menu.appearance
        append(item.items, to: submenu)
        menuItem.submenu = submenu
        menu.addItem(menuItem)
      }
    }
    while menu.items.last?.isSeparatorItem == true {
      menu.removeItem(at: menu.items.count - 1)
    }
  }

  private func tabMenuImage(for item: RadiusNativeContextMenuItem) -> NSImage? {
    guard let symbol = item.symbolName else { return nil }
    guard let symbolImage = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 13, weight: .regular))
    else { return nil }
    // Keep menu images in a fixed gutter and materialize the symbol as a
    // template image, matching the bitmap images used by Electron menus.
    let image = NSImage(size: CGSize(width: 14, height: 14), flipped: false) { bounds in
      let scale = min(bounds.width / symbolImage.size.width, bounds.height / symbolImage.size.height)
      let size = CGSize(width: symbolImage.size.width * scale, height: symbolImage.size.height * scale)
      symbolImage.draw(in: CGRect(x: bounds.midX - size.width / 2,
        y: bounds.midY - size.height / 2, width: size.width, height: size.height))
      return true
    }
    guard let data = image.tiffRepresentation, let rasterImage = NSImage(data: data) else { return nil }
    rasterImage.size = image.size
    rasterImage.isTemplate = true
    return rasterImage
  }

  private func groupDotImage(color value: String) -> NSImage {
    let namedColors = [
      "blue": "#3478f6",
      "cyan": "#32ade6",
      "gray": "#8e8e93",
      "green": "#30d158",
      "orange": "#ff9f0a",
      "pink": "#ff375f",
      "purple": "#bf5af2",
      "red": "#ff453a",
      "yellow": "#ffd60a",
    ]
    let color = NSColor.radiusHex(
      namedColors[value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()] ?? value,
      fallback: .labelColor
    )
    let image = NSImage(size: CGSize(width: 12, height: 12), flipped: false) { rect in
      color.setFill()
      NSBezierPath(ovalIn: rect).fill()
      return true
    }
    image.isTemplate = false
    return image
  }
}
