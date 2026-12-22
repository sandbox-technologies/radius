import Foundation
import ElectronBrowser

/// Lossless container editing around the existing version-3 wire shape.
/// Only the addressed window's browser fields are replaced. Unknown root and
/// window fields and every untouched window retain their original JSON tokens.
struct NativeSessionStoreDocument {
  static let maximumBytes = 64 * 1024 * 1024
  typealias Value = NativeSessionMetadata.Value
  let json: NativeSessionMetadata
  let windows: [(value: Value, decoded: NativeSessionStoredWindow)]
  let profile: NativeSessionStoredProfile

  init(_ data: Data?) throws {
    guard (data?.count ?? 0) <= Self.maximumBytes else { throw NativeSessionStoreError.limitExceeded }
    let raw: String
    if let data {
      guard let decoded = String(data: data, encoding: .utf8) else { throw NativeSessionStoreError.invalidDocument }
      raw = decoded
    } else { raw = #"{"version":3,"windows":[],"lastActiveWindowId":null}"# }
    json = try NativeSessionMetadata(raw, maximumBytes: Self.maximumBytes, maxDepth: 128, maxNodes: 2_000_000)
    guard try Self.decode(Int.self, json: json, value: Self.member("version", in: json.root)) == 3 else {
      throw NativeSessionStoreError.unsupportedVersion
    }
    guard let list = Self.member("windows", in: json.root), case let .array(_, values) = list else {
      throw NativeSessionStoreError.invalidDocument
    }
    guard values.count <= 50 else { throw NativeSessionStoreError.limitExceeded }
    var parsed: [(Value,NativeSessionStoredWindow)] = [], ids = Set<NativeBrowserSessionKey>()
    for value in values {
      let id = try Self.decode(NativeBrowserSessionKey.self,json:json,value:Self.member("id",in:value))
      guard !id.value.isEmpty, !id.value.utf8.contains(0), ids.insert(id).inserted else { throw NativeSessionStoreError.invalidDocument }
      let updated = try Self.decode(Double.self,json:json,value:Self.member("updatedAt",in:value))
      guard updated.isFinite else { throw NativeSessionStoreError.invalidDocument }
      let bridge = try Self.transform(value, json:json, kind:.window, storing:false)
      let session = try JSONDecoder().decode(NativeBrowserRestorationSession.self,from:Data(bridge.utf8))
      try Self.validate(session)
      let state = try Self.optional(NativeSessionStoredWindowState.self,json:json,value:Self.member("window",in:value))
      try state?.validate()
      parsed.append((value,.init(id:id,updatedAt:updated,session:session,windowState:state)))
    }
    let active = try Self.optional(NativeBrowserSessionKey.self,json:json,value:Self.member("lastActiveWindowId",in:json.root))
    guard active == nil || ids.contains(active!) else { throw NativeSessionStoreError.invalidDocument }
    windows = parsed
    profile = .init(windows:parsed.map(\.1),lastActiveWindowID:active)
  }

  func upserting(_ candidate: NativeSessionPersistenceCandidate, updatedAt: Double,
                 windowState: NativeSessionStoredWindowState?, active: Bool) throws -> Data {
    guard updatedAt.isFinite else { throw NativeSessionStoreError.invalidDocument }
    try windowState?.validate(); try Self.validate(candidate.session)
    guard !candidate.session.tabs.isEmpty || !(candidate.session.groups ?? []).isEmpty else { throw NativeSessionStoreError.emptyWindow }
    // The bridge envelope contains metadataJSON strings; it must never be
    // written verbatim as BrowserTabSession.json.
    var saved = candidate.session
    for index in saved.tabs.indices {
      saved.tabs[index].restoreDisposition = saved.tabs[index].id == saved.activeTabId ? .immediate :
        (saved.tabs[index].autoDiscardable == false || saved.tabs[index].restoreDisposition == .eager ? .eager : .onDemand)
    }
    if var groups = saved.groups {
      for index in groups.indices {
        if groups[index].tabIds?.isEmpty != false { groups[index].preserveWhenEmpty = true }
        else {
          groups[index].preserveWhenEmpty = nil; groups[index].emptyGroupOrderIndex = nil
          groups[index].metadataJSON = try Self.withoutLiveEmptyPolicy(groups[index].metadataJSON)
        }
      }
      saved.groups = groups
    }
    let encoded = try saved.encodeForPreparation()
    let bridge = try NativeSessionMetadata(String(decoding:encoded,as:UTF8.self),maximumBytes:Self.maximumBytes,maxDepth:128,maxNodes:2_000_000)
    guard let value = Self.member("window",in:bridge.root) else { throw NativeSessionStoreError.invalidDocument }
    let wire = try Self.transform(value,json:bridge,kind:.window,storing:true)
    let windowJSON = try NativeSessionMetadata(wire,maximumBytes:Self.maximumBytes,maxDepth:128,maxNodes:2_000_000)
    guard case let .object(_, members) = windowJSON.root else { throw NativeSessionStoreError.invalidDocument }
    var changes: [String:String?] = [:]
    for member in members { changes[member.key.value] = .some(windowJSON.raw(member.value.range)) }
    // Clear absent owned fields rather than accidentally carrying prior state.
    for field in ["groups","activeTabId","layout"] where Self.member(field,in:windowJSON.root) == nil { changes[field] = .some(nil) }
    changes["id"] = .some(try NativeSessionMetadata.json(candidate.windowID))
    changes["updatedAt"] = .some(try NativeSessionMetadata.json(updatedAt))
    if let windowState { changes["window"] = .some(try NativeSessionMetadata.json(windowState)) }
    let existing = windows.first { $0.decoded.id == candidate.windowID }
    let current: String
    if let existing { current = try json.replacing(existing.value,fields:changes) }
    else { current = try NativeSessionMetadata(nil,maximumBytes:Self.maximumBytes).replacing(.object(0..<2,[]),fields:changes) }
    var ordered = [(candidate.windowID,updatedAt,current)] + windows.filter { $0.decoded.id != candidate.windowID }.map {
      ($0.decoded.id,$0.decoded.updatedAt,json.raw($0.value.range))
    }
    // Never discard a different window to make a write fit. The native owner
    // must explicitly retire a window; this differs from the old lossy slice.
    guard ordered.count <= 50 else { throw NativeSessionStoreError.limitExceeded }
    ordered = ordered.enumerated().sorted { a,b in a.element.1 != b.element.1 ? a.element.1 > b.element.1 : a.offset < b.offset }.map(\.element)
    let selected = !active && profile.lastActiveWindowID != nil ? profile.lastActiveWindowID! : candidate.windowID
    return try profileBytes(windows:ordered.map(\.2),active:selected)
  }

  func removing(_ id: NativeBrowserSessionKey) throws -> Data? {
    guard windows.contains(where: { $0.decoded.id == id }) else { throw NativeSessionStoreError.missingWindow }
    let kept = windows.filter { $0.decoded.id != id }
    guard !kept.isEmpty else { return nil }
    let selected = profile.lastActiveWindowID != id ? profile.lastActiveWindowID :
      kept.enumerated().max { a,b in a.element.decoded.updatedAt != b.element.decoded.updatedAt ? a.element.decoded.updatedAt < b.element.decoded.updatedAt : a.offset > b.offset }?.element.decoded.id
    return try profileBytes(windows:kept.map {json.raw($0.value.range)},active:selected)
  }

  private func profileBytes(windows: [String], active: NativeBrowserSessionKey?) throws -> Data {
    let output = try json.replacing(json.root,fields:["windows":"["+windows.joined(separator:",")+"]",
      "lastActiveWindowId":try NativeSessionMetadata.json(active)])
    let data = Data((output+"\n").utf8)
    _ = try Self(data) // Readback validation before any file mutation.
    return data
  }

  static func member(_ key: String, in value: Value) -> Value? {
    guard case let .object(_, members) = value else { return nil }
    return members.first { $0.key == NativeBrowserSessionKey(key) }?.value
  }
  static func decode<T: Decodable>(_ type: T.Type, json: NativeSessionMetadata, value: Value?) throws -> T {
    guard let value else { throw NativeSessionStoreError.invalidDocument }
    return try JSONDecoder().decode(T.self,from:Data(json.raw(value.range).utf8))
  }
  static func optional<T: Decodable>(_ type: T.Type, json: NativeSessionMetadata, value: Value?) throws -> T? {
    guard let value else { return nil }
    return try JSONDecoder().decode(T?.self,from:Data(json.raw(value.range).utf8))
  }

  enum Kind { case window, tab, group, layout, slot, node }
  static func transform(_ value: Value, json: NativeSessionMetadata, kind: Kind, storing: Bool) throws -> String {
    guard case .object = value else { throw NativeSessionStoreError.invalidDocument }
    var changes: [String:String?] = [:]
    if [.tab,.group,.slot,.node].contains(kind) {
      let from = storing ? "metadataJSON" : "metadata", to = storing ? "metadata" : "metadataJSON"
      // Disk input cannot introduce the bridge-only field, even when it has
      // no real metadata field alongside it. Unknown disk keys are not IPC.
      if !storing, member(to,in:value) != nil { throw NativeSessionStoreError.invalidDocument }
      if let source = member(from,in:value) {
        let output: String
        if storing {
          output = try decode(String.self,json:json,value:source)
          _ = try NativeSessionMetadata(output) // Bounded, strict opaque JSON.
        } else {
          let raw = json.raw(source.range)
          _ = try NativeSessionMetadata(raw) // Same opaque-value budgets on read.
          output = try NativeSessionMetadata.json(raw)
        }
        guard member(to,in:value) == nil else { throw NativeSessionStoreError.invalidDocument }
        changes[from] = .some(nil); changes[to] = .some(output)
      }
    }
    if kind == .group {
      if storing {
        let title = try optional(String.self,json:json,value:member("title",in:value)) ?? ""
        changes["name"] = .some(try NativeSessionMetadata.json(title)); changes["title"] = .some(nil)
        if let metadata = member("metadataJSON",in:value) {
          let product = try NativeSessionMetadata(decode(String.self,json:json,value:metadata))
          if let radius = member("radius",in:product.root), let group = member("group",in:radius), let created = member("createdAt",in:group) {
            changes["createdAt"] = .some(product.raw(created.range))
          }
        }
      } else {
        let name = try decode(String.self,json:json,value:member("name",in:value))
        changes["title"] = .some(try NativeSessionMetadata.json(name)); changes["name"] = .some(nil)
      }
    }
    func children(_ field: String, _ childKind: Kind, array: Bool) throws {
      guard let child = member(field,in:value) else { return }
      if array {
        guard case let .array(_, nodes) = child else { throw NativeSessionStoreError.invalidDocument }
        changes[field] = .some("["+(try nodes.map {try transform($0,json:json,kind:childKind,storing:storing)}).joined(separator:",")+"]")
      } else { changes[field] = .some(try transform(child,json:json,kind:childKind,storing:storing)) }
    }
    switch kind {
    case .window: try children("tabs",.tab,array:true); try children("groups",.group,array:true); try children("layout",.layout,array:false)
    case .layout: try children("slots",.slot,array:true)
    case .slot: try children("root",.node,array:false)
    case .node: try children("children",.node,array:true)
    case .tab,.group: break
    }
    return try json.replacing(value,fields:changes)
  }

  private static func withoutLiveEmptyPolicy(_ raw: String?) throws -> String? {
    guard let raw else { return nil }
    let json = try NativeSessionMetadata(raw)
    guard let radius = member("radius",in:json.root), case .object = radius,
          let group = member("group",in:radius), case .object = group else { return raw }
    let groupValue = try json.replacing(group,fields:["preserveWhenEmpty":nil,"emptyGroupOrderIndex":nil])
    let namespace = try json.replacing(radius,fields:["group":groupValue])
    return try json.replacing(json.root,fields:["radius":namespace])
  }

  private static func validate(_ session: NativeBrowserRestorationSession) throws {
    guard session.tabs.count <= 500, (session.groups?.count ?? 0) <= 200 else { throw NativeSessionStoreError.limitExceeded }
    _ = try session.encodeForPreparation()
    let tabs = Set(session.tabs.map(\.id)), groups = session.groups ?? []
    guard Set(groups.map(\.id)).count == groups.count,
          session.activeTabId == nil || tabs.contains(session.activeTabId!) else { throw NativeSessionStoreError.invalidDocument }
    var membership: [NativeBrowserSessionKey:NativeBrowserSessionKey] = [:]
    for group in groups {
      for id in group.tabIds ?? [] {
        guard tabs.contains(id), membership.updateValue(group.id,forKey:id) == nil else { throw NativeSessionStoreError.invalidDocument }
      }
    }
    for tab in session.tabs {
      guard tab.groupId == nil || groups.contains(where: { $0.id == tab.groupId }),
            tab.groupId == nil || membership[tab.id] == tab.groupId,
            tab.openerTabId == nil || (tabs.contains(tab.openerTabId!) && tab.openerTabId != tab.id) else { throw NativeSessionStoreError.invalidDocument }
      if let history = tab.navigationHistory {
        guard history.activeIndex >= 0, Int(history.activeIndex) < history.entries.count else { throw NativeSessionStoreError.invalidDocument }
      }
    }
    if let layout = session.layout {
      var pending = layout.slots.map(\.root), leaves = Set<NativeBrowserSessionKey>(), ids = Set<NativeBrowserSessionKey>(), leafIDs = Set<NativeBrowserSessionKey>()
      guard Set(layout.slots.map(\.id)).count == layout.slots.count else { throw NativeSessionStoreError.invalidDocument }
      while let node = pending.popLast() {
        switch node {
        case let .leaf(id,tab,_):
          guard ids.insert(id).inserted, tabs.contains(tab), leaves.insert(tab).inserted else { throw NativeSessionStoreError.invalidDocument }
          leafIDs.insert(id)
        case let .split(id,_,children,_,_):
          guard ids.insert(id).inserted else { throw NativeSessionStoreError.invalidDocument }; pending += children
        }
      }
      guard leaves == tabs, layout.activeSlotId == nil || layout.slots.contains(where: {$0.id == layout.activeSlotId}),
            layout.focusedCellId == nil || leafIDs.contains(layout.focusedCellId!) else { throw NativeSessionStoreError.invalidDocument }
    }
  }
}
