import CElectronNativeBrowser
import Foundation

/// Persistent engine-session keys are UTF-8 identities, not Swift's Unicode
/// canonical-equivalence identities. Never fold two saved native tabs together.
public struct NativeBrowserSessionKey: Hashable, Codable, Sendable {
  public let value: String
  private let bytes: Data
  public init(_ value: String) { self.value = value; bytes = Data(value.utf8) }
  public static func == (lhs: Self, rhs: Self) -> Bool { lhs.bytes == rhs.bytes }
  public func hash(into hasher: inout Hasher) { hasher.combine(bytes) }
  public init(from decoder: any Decoder) throws {
    self.init(try decoder.singleValueContainer().decode(String.self))
  }
  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer(); try container.encode(value)
  }
}

/// Saved data only. This is not a mutable model or a renderer command. Context,
/// preload and command identity cannot be supplied here. A previous tab ID is
/// only a restore hint; the engine checks whether it is still available.
public struct NativeBrowserRestorationSession: Codable, Sendable {
  public struct History: Codable, Sendable {
    public struct Entry: Codable, Sendable {
      public var url: String
      public var title: String?
      public var pageState: String?
      public var hasPostData: Bool?
      public var postId: String?
      public init(url: String, title: String? = nil) { self.url = url; self.title = title }
    }
    public var entries: [Entry]
    public var activeIndex: Int32
    public init(entries: [Entry], activeIndex: Int32) { self.entries = entries; self.activeIndex = activeIndex }
  }
  public enum Disposition: String, Codable, Sendable { case immediate, eager, onDemand = "on-demand" }
  public enum Color: String, Codable, Sendable { case grey, blue, red, yellow, green, pink, purple, cyan, orange }
  public enum Axis: String, Codable, Sendable { case horizontal, vertical }
  public struct Tab: Codable, Sendable {
    public var id: NativeBrowserSessionKey
    /// Previous unified Chromium SessionID, separate from the saved layout key.
    public var browserTabId: Int32?
    public var url: String
    public var title: String?
    public var favicons: [String]?
    public var navigationHistory: History?
    public var groupId: NativeBrowserSessionKey?
    public var pinned: Bool?
    public var muted: Bool?
    public var highlighted: Bool?
    public var frozen: Bool?
    public var discarded: Bool?
    public var autoDiscardable: Bool?
    public var restoreDisposition: Disposition?
    public var openerTabId: NativeBrowserSessionKey?
    public var sessionKey: NativeBrowserSessionKey?
    public var openerSessionKey: NativeBrowserSessionKey?
    public var restoreTabIndex: Int32?
    public var restoreToken: NativeBrowserSessionKey?
    /// Opaque JSON preserves byte-distinct object keys and null vs absent.
    /// The native worker parses it; Swift never round-trips it through a map.
    public var metadataJSON: String?
    public init(id: NativeBrowserSessionKey, url: String) { self.id = id; self.url = url }
  }
  public struct Group: Codable, Sendable {
    public var id: NativeBrowserSessionKey
    public var nativeGroupId: Int32?
    public var title: String?
    public var color: Color?
    public var collapsed: Bool?
    public var preserveWhenEmpty: Bool?
    public var orderIndex: Int32?
    public var emptyGroupOrderIndex: Int32?
    public var tabIds: [NativeBrowserSessionKey]?
    public var metadataJSON: String?
    public init(id: NativeBrowserSessionKey) { self.id = id }
  }
  public indirect enum Node: Codable, Sendable {
    case leaf(id: NativeBrowserSessionKey, tabId: NativeBrowserSessionKey, metadataJSON: String? = nil)
    case split(id: NativeBrowserSessionKey, axis: Axis, children: [Node], sizes: [Double]? = nil, metadataJSON: String? = nil)
    private enum CodingKeys: String, CodingKey { case kind, id, tabId, axis, children, sizes, metadataJSON }
    public init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      let id = try c.decode(NativeBrowserSessionKey.self, forKey: .id)
      let metadata = try c.decodeIfPresent(String.self, forKey: .metadataJSON)
      switch try c.decode(String.self, forKey: .kind) {
      case "leaf": self = .leaf(id: id, tabId: try c.decode(NativeBrowserSessionKey.self, forKey: .tabId), metadataJSON: metadata)
      case "split": self = .split(id: id, axis: try c.decode(Axis.self, forKey: .axis), children: try c.decode([Node].self, forKey: .children), sizes: try c.decodeIfPresent([Double].self, forKey: .sizes), metadataJSON: metadata)
      default: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown saved layout node")
      }
    }
    public func encode(to encoder: any Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      switch self {
      case let .leaf(id, tab, metadata):
        try c.encode("leaf", forKey: .kind); try c.encode(id, forKey: .id)
        try c.encode(tab, forKey: .tabId); try c.encodeIfPresent(metadata, forKey: .metadataJSON)
      case let .split(id, axis, children, sizes, metadata):
        try c.encode("split", forKey: .kind); try c.encode(id, forKey: .id)
        try c.encode(axis, forKey: .axis); try c.encode(children, forKey: .children)
        try c.encodeIfPresent(sizes, forKey: .sizes); try c.encodeIfPresent(metadata, forKey: .metadataJSON)
      }
    }
  }
  public struct Layout: Codable, Sendable {
    public struct Slot: Codable, Sendable {
      public var id: NativeBrowserSessionKey
      public var root: Node
      public var metadataJSON: String?
      public init(id: NativeBrowserSessionKey, root: Node) { self.id = id; self.root = root }
    }
    public var slots: [Slot]
    public var activeSlotId: NativeBrowserSessionKey?
    public var focusedCellId: NativeBrowserSessionKey?
    public init(slots: [Slot]) { self.slots = slots }
  }
  public var tabs: [Tab]
  public var groups: [Group]?
  public var activeTabId: NativeBrowserSessionKey?
  public var layout: Layout?
  public init(tabs: [Tab]) { self.tabs = tabs }

  /// Bound work before recursive Foundation encoding. Native preparation is
  /// still the authority for reference/shape validation and Chromium semantics.
  /// Call from a worker; this value operation performs no browser access or IO.
  public func encodeForPreparation() throws -> Data {
    let limit = Int(ELECTRON_NATIVE_BROWSER_MAX_RESTORE_BYTES)
    func invalid() -> NativeBrowserFailure { .init(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT)) }
    func exceeded() -> NativeBrowserFailure { .init(UInt32(ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED)) }
    guard tabs.count <= 5000, (groups?.count ?? 0) <= 5000, (layout?.slots.count ?? 0) <= 5000 else { throw exceeded() }
    var remaining = limit
    func text(_ value: String?) throws {
      guard let value else { return }
      // UTF8 count is linear in at most the remaining budget, not a giant input.
      for _ in value.utf8 { guard remaining > 0 else { throw exceeded() }; remaining -= 1 }
    }
    func key(_ value: NativeBrowserSessionKey?) throws {
      guard let value else { return }
      guard !value.value.isEmpty, value.value.utf8.count <= 512, !value.value.utf8.contains(0) else { throw invalid() }
      try text(value.value)
    }
    try key(activeTabId)
    var keys = Set<NativeBrowserSessionKey>()
    for tab in tabs {
      try Task.checkCancellation()
      guard keys.insert(tab.id).inserted,
            (tab.favicons?.count ?? 0) <= Int(ELECTRON_NATIVE_BROWSER_MAX_SESSION_FAVICONS),
            tab.browserTabId.map({ $0 > 0 }) != false,
            (tab.navigationHistory?.entries.count ?? 0) <= 100 else { throw invalid() }
      try key(tab.id); try text(tab.url); try text(tab.title); try text(tab.metadataJSON)
      try key(tab.groupId); try key(tab.openerTabId); try key(tab.restoreToken)
      try key(tab.sessionKey); try key(tab.openerSessionKey)
      for icon in tab.favicons ?? [] { try text(icon) }
      for entry in tab.navigationHistory?.entries ?? [] {
        try text(entry.url); try text(entry.title); try text(entry.pageState); try text(entry.postId)
      }
    }
    for group in groups ?? [] {
      guard (group.tabIds?.count ?? 0) <= 5000 else { throw exceeded() }
      try key(group.id); try text(group.title); try text(group.metadataJSON)
      for id in group.tabIds ?? [] { try key(id) }
    }
    var pending: [(Node, Int)] = []
    if let layout {
      try key(layout.activeSlotId); try key(layout.focusedCellId)
      for slot in layout.slots {
        try key(slot.id); try text(slot.metadataJSON); pending.append((slot.root, 0))
      }
    }
    var nodes = 0
    while let (node, depth) = pending.popLast() {
      try Task.checkCancellation(); nodes += 1
      guard nodes <= 32768, depth <= 64 else { throw exceeded() }
      switch node {
      case let .leaf(id, tab, metadata): try key(id); try key(tab); try text(metadata)
      case let .split(id, _, children, sizes, metadata):
        guard (2...5000).contains(children.count), sizes == nil || (sizes!.count == children.count && sizes!.allSatisfy { $0.isFinite && $0 > 0 }) else { throw invalid() }
        try key(id); try text(metadata)
        guard nodes + pending.count + children.count <= 32768 else { throw exceeded() }
        pending.append(contentsOf: children.map { ($0, depth + 1) })
      }
    }
    struct Envelope: Encodable { let schemaVersion = 1; let window: NativeBrowserRestorationSession }
    let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    let data = try encoder.encode(Envelope(window: self))
    guard data.count <= limit else { throw exceeded() }
    try Task.checkCancellation()
    return data
  }
}
