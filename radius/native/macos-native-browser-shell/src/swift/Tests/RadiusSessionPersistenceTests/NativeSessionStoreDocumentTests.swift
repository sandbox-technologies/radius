import CElectronNativeBrowser
import Foundation
import XCTest
@testable import ElectronBrowser
@testable import RadiusSessionPersistence

/// Value-only compatibility and bounds checks. The corpus uses the actual
/// current Radius and Electron source normalizers, not a running browser.
final class NativeSessionStoreDocumentTests: XCTestCase {
  private func candidate(_ session: NativeBrowserRestorationSession, window: String = "window") throws -> NativeSessionPersistenceCandidate {
    let state = NativeBrowserSnapshot(.init(model_revision:1,layout_revision:1,window_session_id:7,
      active_web_contents_id:10,tab_count:UInt32(session.tabs.count),reserved:0),owner:UUID(),presentationRevision:1)
    return .init(sourceSnapshot:state,productRevision:1,profileID:.init("profile"),windowID:.init(window),
      retainedWebContentsIDs:session.tabs.indices.map {Int32($0+10)},session:session,
      encodedSession:try session.encodeForPreparation(),acknowledgedWarnings:[])
  }
  private func saved(_ session: NativeBrowserRestorationSession) throws -> NativeSessionStoreDocument {
    try .init(NativeSessionStoreDocument(nil).upserting(candidate(session),updatedAt:1,windowState:nil,active:true))
  }
  private func tabs(_ count: Int) -> NativeBrowserRestorationSession {
    var session = NativeBrowserRestorationSession(tabs:(0..<count).map { .init(id:.init("t\($0)"),url:"about:blank#\($0)") })
    session.activeTabId = count > 0 ? .init("t0") : nil
    return session
  }

  func testCurrentSourceNormalizerCorpusAndExplicitLegacyEmptyGroupGap() throws {
    struct Corpus: Decodable {
      struct Item: Decodable {
        let name: String, storedJSON: String
        let electronAccepted: Bool
        let windowIDs, startupWindowIDs: [NativeBrowserSessionKey]
        let tabCounts: [Int], groupNames: [[String]], dispositions: [[String]]
      }
      let cases: [Item]
    }
    let url = try XCTUnwrap(Bundle.module.url(forResource:"session-store-v3",withExtension:"json",subdirectory:"Fixtures"))
    let corpus = try JSONDecoder().decode(Corpus.self,from:Data(contentsOf:url))
    XCTAssertEqual(corpus.cases.count,4)
    for item in corpus.cases {
      let document = try NativeSessionStoreDocument(Data(item.storedJSON.utf8)), profile = document.profile
      XCTAssertEqual(profile.windows.map(\.id),item.windowIDs,item.name)
      XCTAssertEqual(profile.startupWindows.map(\.id),item.startupWindowIDs,item.name)
      XCTAssertEqual(profile.windows.map {$0.session.tabs.count},item.tabCounts,item.name)
      XCTAssertEqual(profile.windows.map {($0.session.groups ?? []).map {$0.title ?? ""}},item.groupNames,item.name)
      XCTAssertEqual(profile.windows.map {$0.session.tabs.map {$0.restoreDisposition?.rawValue ?? ""}},item.dispositions,item.name)
      XCTAssertEqual(item.electronAccepted,!item.name.contains("legacy-electron-gap"))
    }
  }

  func testStableBrowserTabIDsSurviveStoreRoundTripWithoutReplacingLayoutKeys() throws {
    var session = tabs(2)
    session.tabs[0].browserTabId = 41; session.tabs[1].browserTabId = 73
    let document = try saved(session)
    let restored = try XCTUnwrap(document.profile.windows.first?.session)
    XCTAssertEqual(restored.tabs.map(\.browserTabId), [41, 73])
    XCTAssertEqual(restored.tabs.map(\.id), session.tabs.map(\.id))
    let rewritten = try saved(restored)
    XCTAssertEqual(rewritten.profile.windows.first?.session.tabs.map(\.browserTabId), [41, 73])
    XCTAssertNil(try saved(tabs(1)).profile.windows.first?.session.tabs.first?.browserTabId)
  }

  func testLiveGroupWireNamesAndEmptyPolicyUseCanonicalMetadataWithoutDualWriting() throws {
    var session = tabs(2), group = NativeBrowserRestorationSession.Group(id:.init("g"))
    group.title = "Project"; group.tabIds = session.tabs.map(\.id); group.preserveWhenEmpty = true; group.emptyGroupOrderIndex = 9
    group.metadataJSON = #"{"radius":{"group":{"id":"durable","createdAt":123,"preserveWhenEmpty":true,"emptyGroupOrderIndex":9,"future":900719925474099312345}},"unknown":[null,{"metadataJSON":"not-a-bridge-field"}]}"#
    session.groups = [group]
    for index in session.tabs.indices { session.tabs[index].groupId = group.id }
    let document = try saved(session), decoded = try XCTUnwrap(document.profile.windows.first?.session.groups?.first)
    XCTAssertEqual(decoded.title,"Project"); XCTAssertNil(decoded.preserveWhenEmpty); XCTAssertNil(decoded.emptyGroupOrderIndex)
    XCTAssertTrue(try XCTUnwrap(decoded.metadataJSON).contains("900719925474099312345"))
    XCTAssertTrue(try XCTUnwrap(decoded.metadataJSON).contains(#""metadataJSON":"not-a-bridge-field""#))
    XCTAssertFalse(try XCTUnwrap(decoded.metadataJSON).contains("preserveWhenEmpty"))
    let window = try XCTUnwrap(document.windows.first?.value)
    let wire = document.json.raw(window.range)
    XCTAssertTrue(wire.contains(#""name":"Project""#)); XCTAssertTrue(wire.contains(#""createdAt":123"#))
    XCTAssertFalse(wire.contains(#""sol""#))
  }

  func testEmptyProjectGroupIsPersistedAndNotMistakenForEmptyAutosave() throws {
    var session = tabs(0), group = NativeBrowserRestorationSession.Group(id:.init("empty"))
    group.title = "Empty"; group.tabIds = []; group.emptyGroupOrderIndex = 2
    group.metadataJSON = #"{"radius":{"group":{"id":"durable-empty","kind":"project-chat","createdAt":1}}}"#
    session.groups = [group]
    let read = try XCTUnwrap(saved(session).profile.windows.first)
    XCTAssertTrue(read.session.tabs.isEmpty); XCTAssertNil(read.session.activeTabId)
    XCTAssertEqual(read.session.groups?.first?.preserveWhenEmpty,true)
    XCTAssertEqual(read.session.groups?.first?.emptyGroupOrderIndex,2)
  }

  func testOpaqueMetadataAtEveryLayoutLevelRetainsRawTokens() throws {
    let metadata = #"{"é":1,"e\u0301":2,"large":900719925474099312345,"metadataJSON":null}"#
    var session = tabs(2)
    let root = NativeBrowserRestorationSession.Node.split(id:.init("split"),axis:.vertical,children:[
      .leaf(id:.init("a"),tabId:.init("t0"),metadataJSON:metadata),
      .leaf(id:.init("b"),tabId:.init("t1"),metadataJSON:metadata)],sizes:[0.3,0.7],metadataJSON:metadata)
    var slot = NativeBrowserRestorationSession.Layout.Slot(id:.init("slot"),root:root); slot.metadataJSON = metadata
    var layout = NativeBrowserRestorationSession.Layout(slots:[slot]); layout.activeSlotId = slot.id; layout.focusedCellId = .init("b")
    session.layout = layout
    let decoded = try XCTUnwrap(saved(session).profile.windows.first?.session.layout)
    XCTAssertEqual(decoded.slots[0].metadataJSON,metadata)
    guard case let .split(_,_,children,sizes,raw) = decoded.slots[0].root else { return XCTFail() }
    XCTAssertEqual(raw,metadata); XCTAssertEqual(sizes,[0.3,0.7])
    for child in children {
      guard case let .leaf(_,_,raw) = child else { return XCTFail() }; XCTAssertEqual(raw,metadata)
    }
  }

  func testDanglingMembershipOpenerHistoryAndLayoutNeverReachDiskEncoding() throws {
    var values: [NativeBrowserRestorationSession] = []
    var value = tabs(2); value.activeTabId = .init("missing"); values.append(value)
    value = tabs(2); value.tabs[0].openerTabId = .init("missing"); values.append(value)
    value = tabs(2); value.tabs[0].groupId = .init("missing"); values.append(value)
    value = tabs(2); value.tabs[0].navigationHistory = .init(entries:[],activeIndex:0); values.append(value)
    value = tabs(2); value.layout = .init(slots:[.init(id:.init("slot"),root:.leaf(id:.init("leaf"),tabId:.init("t0")))]); values.append(value)
    value = tabs(2); value.layout = .init(slots:[.init(id:.init("slot"),root:.split(id:.init("root"),axis:.horizontal,children:[
      .leaf(id:.init("a"),tabId:.init("t0")),.leaf(id:.init("b"),tabId:.init("t1"))]))])
    value.layout?.focusedCellId = .init("root"); values.append(value)
    for session in values { XCTAssertThrowsError(try saved(session)) }
  }

  func testFileLimitsRejectOverflowInsteadOfSilentlyEvictingAnotherWindow() throws {
    XCTAssertThrowsError(try saved(tabs(501))) { XCTAssertEqual($0 as? NativeSessionStoreError,.limitExceeded) }
    var document = try NativeSessionStoreDocument(nil)
    for index in 0..<50 {
      document = try .init(document.upserting(candidate(tabs(1),window:"w\(index)"),updatedAt:Double(index),windowState:nil,active:true))
    }
    XCTAssertEqual(document.profile.windows.count,50)
    XCTAssertThrowsError(try document.upserting(candidate(tabs(1),window:"overflow"),updatedAt:51,windowState:nil,active:true)) {
      XCTAssertEqual($0 as? NativeSessionStoreError,.limitExceeded)
    }
    XCTAssertEqual(document.profile.windows.count,50)
    var groups = tabs(0); groups.groups = (0..<201).map { .init(id:.init("g\($0)")) }
    XCTAssertThrowsError(try saved(groups)) { XCTAssertEqual($0 as? NativeSessionStoreError,.limitExceeded) }
  }

  func testByteDistinctWindowIdentitiesAreNotMergedAndExactDuplicateIsRejected() throws {
    let base = try NativeSessionStoreDocument(nil)
    let first = try NativeSessionStoreDocument(base.upserting(candidate(tabs(1),window:"é"),updatedAt:1,windowState:nil,active:true))
    let second = try NativeSessionStoreDocument(first.upserting(candidate(tabs(1),window:"e\u{301}"),updatedAt:2,windowState:nil,active:true))
    XCTAssertEqual(second.profile.windows.count,2)
    XCTAssertNotEqual(second.profile.windows[0].id,second.profile.windows[1].id)
    let raw = #"{"version":3,"windows":[{"id":"same","updatedAt":1,"tabs":[]},{"id":"same","updatedAt":2,"tabs":[]}]}"#
    XCTAssertThrowsError(try NativeSessionStoreDocument(Data(raw.utf8)))
  }

  func testMetadataBridgeFieldSmugglingAndDuplicateKeysAreRejected() throws {
    for fields in [#""metadataJSON":"{}""#, #""metadata":null,"metadataJSON":"{}""#, #""metadata":{"duplicate":1,"duplicate":2}"#] {
      let raw = #"{"version":3,"windows":[{"id":"w","updatedAt":1,"tabs":[{"id":"t","url":"about:blank","#+fields+#"}]}]}"#
      XCTAssertThrowsError(try NativeSessionStoreDocument(Data(raw.utf8)))
    }
  }

  func testRestorePolicyUsesNativeActiveAndProtectionFacts() throws {
    var session = tabs(4)
    session.tabs[1].autoDiscardable = false
    session.tabs[2].restoreDisposition = .eager
    session.tabs[3].restoreDisposition = .immediate
    XCTAssertEqual(try saved(session).profile.windows[0].session.tabs.map(\.restoreDisposition),[.immediate,.eager,.eager,.onDemand])
  }
}
