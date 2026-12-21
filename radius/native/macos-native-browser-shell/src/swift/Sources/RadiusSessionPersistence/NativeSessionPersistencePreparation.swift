import Foundation
import ElectronBrowser

public enum NativeSessionPersistencePreparation {
  public static func prepare(
    _ capture: NativeBrowserSessionCapture, product: NativeSessionProductSnapshot,
    surfacePolicy: NativeSessionSurfacePolicy,
    acknowledging warnings: NativeBrowserSessionCaptureWarnings = []
  ) async throws -> NativeSessionPersistenceCandidate {
    let worker = Task.detached(priority: .utility) {
      try assemble(capture, product: product, surfacePolicy: surfacePolicy, acknowledging: warnings)
    }
    return try await withTaskCancellationHandler(operation: {
      let result = try await worker.value; try Task.checkCancellation(); return result
    }, onCancel: { worker.cancel() })
  }

  static func assemble(
    _ capture: NativeBrowserSessionCapture, product: NativeSessionProductSnapshot,
    surfacePolicy: NativeSessionSurfacePolicy, acknowledging warnings: NativeBrowserSessionCaptureWarnings
  ) throws -> NativeSessionPersistenceCandidate {
    try Task.checkCancellation()
    guard !capture.isOffTheRecord, !product.offTheRecord else { throw NativeSessionPersistenceError.privateSession }
    let missing = capture.warnings.subtracting(warnings)
    guard missing.isEmpty else { throw NativeSessionPersistenceError.unacknowledgedCaptureWarnings(missing.rawValue) }
    guard capture.snapshot == product.engineSnapshot, product.revision > 0 else {
      throw NativeSessionPersistenceError.staleProductSnapshot
    }
    func validKey(_ key: NativeBrowserSessionKey) -> Bool {
      !key.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
      key.value.utf8.count <= 512 && !key.value.utf8.contains(0)
    }
    func validMetadataIdentity(_ key: NativeBrowserSessionKey) -> Bool {
      // Project paths and saved product IDs are opaque metadata, not native
      // layout keys. Their size is covered by the aggregate metadata budget.
      !key.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !key.value.utf8.contains(0)
    }
    guard validKey(product.profileID), validKey(product.windowID), product.tabs.count <= 5000,
          product.groups.count <= 5000, capture.webContentsIDs.count == capture.session.tabs.count,
          capture.webContentsIDs.count == Int(capture.snapshot.tabCount) else {
      throw NativeSessionPersistenceError.invalidProductMetadata
    }
    _ = try capture.session.encodeForPreparation()
    var tabsByID: [Int32: NativeSessionProductSnapshot.Tab] = [:]
    for tab in product.tabs {
      guard tab.webContentsID > 0, tabsByID.updateValue(tab, forKey: tab.webContentsID) == nil else {
        throw NativeSessionPersistenceError.incompleteProductSnapshot
      }
    }
    guard Set(capture.webContentsIDs) == Set(tabsByID.keys),
          Set(capture.webContentsIDs).count == capture.webContentsIDs.count else {
      throw NativeSessionPersistenceError.incompleteProductSnapshot
    }
    let capturedGroups = capture.session.groups ?? []
    guard Set(capturedGroups.map(\.id)).count == capturedGroups.count,
          Set(capturedGroups.compactMap(\.nativeGroupId)).count == capturedGroups.count else {
      throw NativeSessionPersistenceError.incompleteProductSnapshot
    }
    var metadataBytesRemaining = 4 * 1024 * 1024
    func charge(_ value: String?) throws {
      guard let value else { return }
      for _ in value.utf8 {
        guard metadataBytesRemaining > 0 else { throw NativeSessionPersistenceError.limitExceeded }
        metadataBytesRemaining -= 1
      }
    }
    for tab in product.tabs {
      if let chat = tab.chatPage {
        for value in [chat.conversationId,chat.scopeId,chat.profileId,chat.projectPath,chat.projectLabel,
                      chat.workspaceId,chat.sourceProjectPath,chat.browsingSessionId,chat.persistenceRootPath] { try charge(value) }
      }
    }
    var groupFacts: [Int32: NativeSessionProductSnapshot.Group] = [:]
    var stableGroupIDs = Set<NativeBrowserSessionKey>()
    for group in product.groups {
      for value in [group.id.value,group.savedGroupID?.value,group.name,group.projectID?.value] { try charge(value) }
      guard group.nativeGroupID > 0, validMetadataIdentity(group.id), group.createdAt.isFinite,
            groupFacts.updateValue(group, forKey: group.nativeGroupID) == nil,
            stableGroupIDs.insert(group.id).inserted,
            group.kind != .projectChat || group.projectID.map(validMetadataIdentity) == true,
            group.savedGroupID.map(validMetadataIdentity) != false,
            group.projectID.map(validMetadataIdentity) != false,
            !group.pinned || group.persistentPlacement != nil,
            group.persistentPlacement.map({ $0.sectionRank >= 0 && $0.sectionOrder >= 0 }) != false else {
        throw NativeSessionPersistenceError.invalidProductMetadata
      }
    }
    guard Set(capturedGroups.compactMap(\.nativeGroupId)) == Set(groupFacts.keys),
          capturedGroups.allSatisfy({ $0.nativeGroupId != nil }) else {
      throw NativeSessionPersistenceError.incompleteProductSnapshot
    }
    var mapping: [NativeBrowserSessionKey: NativeBrowserSessionKey] = [:], retainedIDs: [Int32] = []
    for (index, tab) in capture.session.tabs.enumerated() {
      guard tab.id == NativeBrowserSessionKey("tab-\(index)") else { throw NativeSessionPersistenceError.incompleteProductSnapshot }
      let id = capture.webContentsIDs[index]
      if tabsByID[id]!.ownership != .ownedByAgent {
        mapping[tab.id] = .init("tab-\(retainedIDs.count)"); retainedIDs.append(id)
      }
    }
    let sourceToNativeGroup = Dictionary(uniqueKeysWithValues: capturedGroups.map { ($0.id, $0.nativeGroupId!) })
    var session = NativeBrowserRestorationSession(tabs: [])
    session.activeTabId = capture.session.activeTabId.flatMap { mapping[$0] }
    for (index, original) in capture.session.tabs.enumerated() {
      try Task.checkCancellation()
      guard let key = mapping[original.id] else { continue }
      let facts = tabsByID[capture.webContentsIDs[index]]!
      var tab = original; tab.id = key; tab.url = surfacePolicy.portableURL(original.url)
      tab.openerTabId = original.openerTabId.flatMap { mapping[$0] }
      if tab.openerTabId == key { tab.openerTabId = nil }
      if let group = original.groupId {
        guard let nativeID = sourceToNativeGroup[group], let group = groupFacts[nativeID] else {
          throw NativeSessionPersistenceError.incompleteProductSnapshot
        }
        tab.groupId = group.kind == .agent ? nil : original.groupId
      }
      if var history = original.navigationHistory {
        history.entries = history.entries.map {
          .init(url: surfacePolicy.portableURL($0.url), title: $0.title)
        }
        tab.navigationHistory = history
      }
      let routedConversation = surfacePolicy.chatConversationID(original.url)
      guard routedConversation == nil || facts.chatPage != nil else {
        throw NativeSessionPersistenceError.incompleteProductSnapshot
      }
      if let chat = facts.chatPage {
        guard surfacePolicy.isChatPage(original.url),
              !chat.conversationId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              routedConversation.map({
                NativeBrowserSessionKey($0) == NativeBrowserSessionKey(chat.conversationId)
              }) != false else { throw NativeSessionPersistenceError.invalidProductMetadata }
      }
      tab.metadataJSON = try NativeSessionMetadata(original.metadataJSON).applying(radius: [
        "chat": try facts.chatPage.map { try NativeSessionMetadata.json(normalizeChat($0)) },
        "coreSurface": try surfacePolicy.coreSurface(original.url).map { try NativeSessionMetadata.json($0) }
      ])
      session.tabs.append(tab)
    }
    // Duplicate empty project records are product identity cleanup in saved
    // data only; they never create/delete/reorder a live native group.
    let populatedProjects = Set(capturedGroups.compactMap { group -> NativeBrowserSessionKey? in
      let fact = groupFacts[group.nativeGroupId!]!
      return fact.kind == .projectChat && !(group.tabIds ?? []).isEmpty ? fact.projectID : nil
    })
    var retainedEmptyProjects = Set<NativeBrowserSessionKey>()
    var groups: [NativeBrowserRestorationSession.Group] = []
    for original in capturedGroups {
      let facts = groupFacts[original.nativeGroupId!]!
      guard facts.kind != .agent else { continue }
      if (original.tabIds ?? []).isEmpty, facts.kind == .projectChat, let project = facts.projectID {
        if populatedProjects.contains(project) || !retainedEmptyProjects.insert(project).inserted { continue }
      }
      // Keep the capture's bounded relationship key. Durable Radius identity
      // belongs in radius.group.id and may include a long project path.
      var group = original
      group.tabIds = (original.tabIds ?? []).compactMap { mapping[$0] }
      group.preserveWhenEmpty = original.preserveWhenEmpty == true || facts.kind == .projectChat
      guard !(group.tabIds ?? []).isEmpty || group.preserveWhenEmpty == true else { continue }
      if (original.tabIds ?? []).isEmpty { group.nativeGroupId = nil }
      struct Metadata: Encodable {
        let id: NativeBrowserSessionKey
        let savedGroupId: NativeBrowserSessionKey?
        let name: String
        let pinned: Bool
        let kind: NativeSessionProductSnapshot.Group.Kind
        let managed: Bool
        let projectId: NativeBrowserSessionKey?
        let workspaceKind: NativeSessionProductSnapshot.WorkspaceKind?
        let createdAt: Double
        let emptyGroupOrderIndex: Int32?
      }
      let metadata = Metadata(id: facts.id, savedGroupId: facts.savedGroupID, name: facts.name,
        pinned: facts.pinned, kind: facts.kind, managed: facts.managed, projectId: facts.projectID,
        workspaceKind: facts.workspaceKind, createdAt: facts.createdAt,
        emptyGroupOrderIndex: (group.tabIds ?? []).isEmpty ? group.orderIndex : nil)
      group.metadataJSON = try NativeSessionMetadata(original.metadataJSON).applying(
        radius: ["group": try NativeSessionMetadata.json(metadata)],
        rootFields: ["electronPersistentTabGroupPlacement": try facts.persistentPlacement.map { try NativeSessionMetadata.json($0) }])
      groups.append(group)
    }
    session.groups = groups
    session.layout = try filteredLayout(capture.session.layout, mapping: mapping, active: session.activeTabId)
    let encoded = try session.encodeForPreparation()
    try Task.checkCancellation()
    return .init(sourceSnapshot: capture.snapshot, productRevision: product.revision,
      profileID: product.profileID, windowID: product.windowID, retainedWebContentsIDs: retainedIDs,
      session: session, encodedSession: encoded, acknowledgedWarnings: capture.warnings)
  }

  private static func normalizeChat(_ value: NativeSessionProductSnapshot.ChatPage) -> NativeSessionProductSnapshot.ChatPage {
    var value = value
    func optional(_ text: String?) -> String? {
      guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
      return text
    }
    value.scopeId = optional(value.scopeId); value.profileId = optional(value.profileId)
    value.projectPath = optional(value.projectPath); value.projectLabel = optional(value.projectLabel)
    value.workspaceId = optional(value.workspaceId); value.sourceProjectPath = optional(value.sourceProjectPath)
    value.browsingSessionId = optional(value.browsingSessionId); value.persistenceRootPath = optional(value.persistenceRootPath)
    return value
  }

  private static func filteredLayout(
    _ source: NativeBrowserRestorationSession.Layout?,
    mapping: [NativeBrowserSessionKey: NativeBrowserSessionKey], active: NativeBrowserSessionKey?
  ) throws -> NativeBrowserRestorationSession.Layout? {
    guard let source else { throw NativeSessionPersistenceError.incompleteProductSnapshot }
    typealias Node = NativeBrowserRestorationSession.Node
    var emitted = Set<NativeBrowserSessionKey>()
    func prune(_ node: Node) throws -> Node? {
      try Task.checkCancellation()
      switch node {
      case let .leaf(id, tab, metadata):
        guard let mapped = mapping[tab] else { return nil }
        guard emitted.insert(mapped).inserted else { throw NativeSessionPersistenceError.incompleteProductSnapshot }
        return .leaf(id: id, tabId: mapped, metadataJSON: metadata)
      case let .split(id, axis, children, sizes, metadata):
        let remaining = try children.compactMap { try prune($0) }
        if remaining.isEmpty { return nil }
        if remaining.count == 1 { return remaining[0] }
        // Matches the existing saved-layout exclusion policy: if cardinality
        // changes, no stale weights are reinterpreted for different children.
        return .split(id: id, axis: axis, children: remaining,
          sizes: remaining.count == children.count ? sizes : nil, metadataJSON: metadata)
      }
    }
    var slots: [NativeBrowserRestorationSession.Layout.Slot] = []
    for original in source.slots {
      if let root = try prune(original.root) { var slot = original; slot.root = root; slots.append(slot) }
    }
    guard emitted == Set(mapping.values) else { throw NativeSessionPersistenceError.incompleteProductSnapshot }
    var layout = NativeBrowserRestorationSession.Layout(slots: slots)
    func leaves(_ node: Node) -> [(NativeBrowserSessionKey,NativeBrowserSessionKey)] {
      switch node {
      case let .leaf(id, tab, _): return [(id,tab)]
      case let .split(_, _, children, _, _): return children.flatMap(leaves)
      }
    }
    layout.activeSlotId = slots.first(where: { $0.id == source.activeSlotId })?.id ?? slots.first?.id
    let allLeaves = slots.flatMap { leaves($0.root) }
    if let id = source.focusedCellId, allLeaves.contains(where: { $0.0 == id }) { layout.focusedCellId = id }
    else {
      let activeLeaves = slots.first(where: { $0.id == layout.activeSlotId }).map { leaves($0.root) } ?? []
      layout.focusedCellId = activeLeaves.first(where: { $0.1 == active })?.0 ?? activeLeaves.first?.0 ?? allLeaves.first?.0
    }
    return layout
  }
}
